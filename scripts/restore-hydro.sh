#!/usr/bin/env bash
# SitOJ / HydroOJ 备份校验、无损恢复演练与生产恢复脚本
#
# 模式：
#   --drill（默认）                  无损演练：恢复到独立临时库并解压到临时目录，校验核心集合文档数后自动清理
#   --production --confirm-restore   正式生产恢复：要求先停服、二次确认，执行 --drop 覆盖恢复

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${SITOJ_ENV_FILE:-${REPO_ROOT}/deploy/sitoj-release.env}"
if [[ -f "${ENV_FILE}" ]]; then
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
fi

HYDRO_CONFIG_PATH="${HYDRO_CONFIG_PATH:-/root/.hydro/config.json}"
HYDRO_FILE_DIR="${HYDRO_FILE_DIR:-/data/file}"
HYDRO_WEB_SERVICE="${HYDRO_WEB_SERVICE:-hydrooj}"
HYDRO_JUDGE_SERVICE="${HYDRO_JUDGE_SERVICE:-hydrojudge}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/sitoj}"
MONGO_URI="${MONGO_URI:-}"

MODE="drill"
CONFIRM_RESTORE=0
KEEP_DRILL=0
MONGO_ARCHIVE=""
FILES_ARCHIVE=""
CHECKSUM_FILE=""
DRILL_DB="sitoj_restore_drill_$(date +%Y%m%d_%H%M%S)"
TEMP_EXTRACT_DIR=""

usage() {
    cat <<'EOF'
SitOJ / HydroOJ 备份恢复与无损演练脚本

用法:
  scripts/restore-hydro.sh --drill [选项]
  scripts/restore-hydro.sh --production --confirm-restore --mongo-archive <path> [选项]

选项:
  --drill                    无损恢复演练模式（默认，恢复到临时库后校验并清理）
  --production               正式生产恢复模式（高危，必须同时传入 --confirm-restore）
  --confirm-restore          确认执行生产覆盖恢复
  --mongo-archive <path>     指定 MongoDB 归档路径（演练模式下默认取 BACKUP_DIR 最新一份）
  --files-archive <path>     指定文件目录归档路径（可选，默认尝试匹配同时间戳文件包）
  --checksum-file <path>     指定 SHA256SUMS 校验文件（可选，默认尝试匹配同时间戳清单）
  --drill-db <name>          指定演练临时数据库名
  --keep-drill               演练结束后保留临时库与解压目录（便于人工排查）
  --help, -h                 显示帮助信息
EOF
}

log() {
    echo "[$(date -Iseconds)] $*"
}

err() {
    echo "[$(date -Iseconds)] 错误：$*" >&2
}

cleanup_drill() {
    if [[ "${KEEP_DRILL}" -eq 1 ]]; then
        return 0
    fi
    if [[ -n "${TEMP_EXTRACT_DIR}" && -d "${TEMP_EXTRACT_DIR}" ]]; then
        rm -rf "${TEMP_EXTRACT_DIR}"
    fi
}
trap cleanup_drill EXIT

while [[ $# -gt 0 ]]; do
    case "$1" in
        --drill)
            MODE="drill"
            shift
            ;;
        --production)
            MODE="production"
            shift
            ;;
        --confirm-restore)
            CONFIRM_RESTORE=1
            shift
            ;;
        --mongo-archive)
            MONGO_ARCHIVE="${2:-}"
            shift 2
            ;;
        --files-archive)
            FILES_ARCHIVE="${2:-}"
            shift 2
            ;;
        --checksum-file)
            CHECKSUM_FILE="${2:-}"
            shift 2
            ;;
        --drill-db)
            DRILL_DB="${2:-}"
            shift 2
            ;;
        --keep-drill)
            KEEP_DRILL=1
            shift
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            err "未知参数: $1"
            usage
            exit 1
            ;;
    esac
done

resolve_mongo_uri() {
    if [[ -n "${MONGO_URI}" ]]; then
        return 0
    fi
    if [[ -f "${HYDRO_CONFIG_PATH}" ]] && command -v node >/dev/null 2>&1; then
        local parsed=""
        parsed="$(node -e 'const fs=require("fs"); const cfg=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(cfg.uri) process.stdout.write(String(cfg.uri));' "${HYDRO_CONFIG_PATH}" 2>/dev/null || true)"
        if [[ -n "${parsed}" ]]; then
            MONGO_URI="${parsed}"
            return 0
        fi
    fi
    MONGO_URI="mongodb://127.0.0.1:27017/hydro"
}

extract_db_name() {
    local uri="$1"
    local no_query="${uri%%\?*}"
    local db="${no_query##*/}"
    if [[ -z "${db}" || "${db}" == *":"* ]]; then
        echo "hydro"
    else
        echo "${db}"
    fi
}

build_db_uri() {
    local base_uri="$1"
    local target_db="$2"
    local query=""
    local prefix="${base_uri}"
    if [[ "${base_uri}" == *"?"* ]]; then
        prefix="${base_uri%%\?*}"
        query="?${base_uri#*\?}"
    fi
    local host_part="${prefix%/*}"
    echo "${host_part}/${target_db}${query}"
}

verify_checksum() {
    local file_path="$1"
    local sum_file="$2"
    if [[ -z "${sum_file}" || ! -f "${sum_file}" ]]; then
        log "提示：未找到 SHA-256 校验清单，跳过哈希比对"
        return 0
    fi
    if ! command -v sha256sum >/dev/null 2>&1; then
        log "提示：未安装 sha256sum，跳过哈希比对"
        return 0
    fi
    local base_name
    base_name="$(basename "${file_path}")"
    local expected_line
    expected_line="$(grep -E "  ${base_name}\$" "${sum_file}" || true)"
    if [[ -z "${expected_line}" ]]; then
        log "提示：校验清单中未包含 ${base_name}，跳过该文件哈希比对"
        return 0
    fi
    local sum_dir
    sum_dir="$(cd "$(dirname "${sum_file}")" && pwd)"
    (
        cd "${sum_dir}"
        printf '%s\n' "${expected_line}" | sha256sum -c -
    )
    log "SHA-256 校验通过: ${base_name}"
}

assert_services_stopped() {
    local running=0
    if command -v systemctl >/dev/null 2>&1; then
        for svc in "${HYDRO_WEB_SERVICE}" "${HYDRO_JUDGE_SERVICE}"; do
            if systemctl is-active --quiet "${svc}" 2>/dev/null; then
                err "检测到服务仍在运行: ${svc}。生产恢复前请先停止 Hydro Web 与判题服务！"
                running=1
            fi
        done
    fi
    if command -v pm2 >/dev/null 2>&1; then
        if pm2 pid "${HYDRO_WEB_SERVICE}" 2>/dev/null | grep -Eq '^[1-9][0-9]*$'; then
            err "检测到 PM2 进程仍在运行: ${HYDRO_WEB_SERVICE}。生产恢复前请先 pm2 stop ${HYDRO_WEB_SERVICE}！"
            running=1
        fi
    fi
    if [[ "${running}" -ne 0 ]]; then
        exit 1
    fi
}

count_drill_collections() {
    local drill_uri="$1"
    if command -v mongosh >/dev/null 2>&1; then
        mongosh "${drill_uri}" --quiet --eval '
            const cols = ["domain", "user", "document"];
            const out = cols.map(c => `${c}=${db.getCollection(c).countDocuments()}`);
            print(out.join(" "));
        '
        return 0
    fi
    if command -v node >/dev/null 2>&1; then
        node -e '
            const { MongoClient } = require("mongodb");
            (async () => {
                const client = await MongoClient.connect(process.argv[1]);
                try {
                    const db = client.db();
                    const cols = ["domain", "user", "document"];
                    const out = [];
                    for (const c of cols) {
                        out.push(`${c}=${await db.collection(c).countDocuments()}`);
                    }
                    console.log(out.join(" "));
                } finally {
                    await client.close();
                }
            })().catch(e => { console.error(e.message); process.exit(1); });
        ' "${drill_uri}"
        return 0
    fi
    echo "skip=no_mongosh_or_node"
}

drop_drill_db() {
    local drill_uri="$1"
    if command -v mongosh >/dev/null 2>&1; then
        mongosh "${drill_uri}" --quiet --eval 'db.dropDatabase();' >/dev/null
        return 0
    fi
    if command -v node >/dev/null 2>&1; then
        node -e '
            const { MongoClient } = require("mongodb");
            (async () => {
                const client = await MongoClient.connect(process.argv[1]);
                try {
                    await client.db().dropDatabase();
                } finally {
                    await client.close();
                }
            })().catch(e => { console.error(e.message); process.exit(1); });
        ' "${drill_uri}" 2>/dev/null || true
    fi
}

if [[ "${MODE}" == "production" && "${CONFIRM_RESTORE}" -ne 1 ]]; then
    err "正式生产恢复属于高危覆盖操作，必须显式传入 --confirm-restore"
    exit 1
fi

if [[ -z "${MONGO_ARCHIVE}" ]]; then
    if [[ "${MODE}" == "production" ]]; then
        err "正式生产恢复必须显式指定 --mongo-archive <path>"
        exit 1
    fi
    MONGO_ARCHIVE="$(find "${BACKUP_DIR}" -maxdepth 1 -type f -name 'mongo-*.archive.gz' | sort -r | head -n 1 || true)"
fi

if [[ -z "${MONGO_ARCHIVE}" || ! -f "${MONGO_ARCHIVE}" ]]; then
    err "未找到 MongoDB 归档文件: ${MONGO_ARCHIVE:-<empty>}"
    exit 1
fi

ARCHIVE_DIR="$(cd "$(dirname "${MONGO_ARCHIVE}")" && pwd)"
ARCHIVE_BASE="$(basename "${MONGO_ARCHIVE}")"
STAMP_TAG="${ARCHIVE_BASE#mongo-}"
STAMP_TAG="${STAMP_TAG%.archive.gz}"

if [[ -z "${FILES_ARCHIVE}" && -f "${ARCHIVE_DIR}/files-${STAMP_TAG}.tar.gz" ]]; then
    FILES_ARCHIVE="${ARCHIVE_DIR}/files-${STAMP_TAG}.tar.gz"
fi
if [[ -z "${CHECKSUM_FILE}" && -f "${ARCHIVE_DIR}/SHA256SUMS-${STAMP_TAG}.txt" ]]; then
    CHECKSUM_FILE="${ARCHIVE_DIR}/SHA256SUMS-${STAMP_TAG}.txt"
fi

if ! command -v mongorestore >/dev/null 2>&1; then
    err "未找到 mongorestore 命令，请确认已安装 MongoDB Database Tools"
    exit 1
fi

resolve_mongo_uri
SRC_DB="$(extract_db_name "${MONGO_URI}")"
START_EPOCH="$(date +%s)"

log "开始校验归档完整性..."
verify_checksum "${MONGO_ARCHIVE}" "${CHECKSUM_FILE}"
gzip -t "${MONGO_ARCHIVE}"

if [[ -n "${FILES_ARCHIVE}" ]]; then
    if [[ ! -f "${FILES_ARCHIVE}" ]]; then
        err "指定的文件归档不存在: ${FILES_ARCHIVE}"
        exit 1
    fi
    verify_checksum "${FILES_ARCHIVE}" "${CHECKSUM_FILE}"
    tar -tzf "${FILES_ARCHIVE}" >/dev/null
fi

if [[ "${MODE}" == "drill" ]]; then
    log "=== 开始无损恢复演练 (目标临时库: ${DRILL_DB}) ==="
    DRILL_URI="$(build_db_uri "${MONGO_URI}" "${DRILL_DB}")"

    mongorestore --uri "${MONGO_URI}" \
        --archive="${MONGO_ARCHIVE}" --gzip \
        --nsFrom="${SRC_DB}.*" --nsTo="${DRILL_DB}.*" \
        --drop

    counts="$(count_drill_collections "${DRILL_URI}" || true)"
    log "临时库核心集合文档数: ${counts:-无法统计}"

    file_count="N/A"
    if [[ -n "${FILES_ARCHIVE}" ]]; then
        TEMP_EXTRACT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sitoj-restore-drill.XXXXXX")"
        tar -xzf "${FILES_ARCHIVE}" -C "${TEMP_EXTRACT_DIR}"
        file_count="$(find "${TEMP_EXTRACT_DIR}" -type f | wc -l | tr -d ' ')"
        log "文件包临时解压成功，共包含文件数: ${file_count}"
    fi

    if [[ "${KEEP_DRILL}" -eq 0 ]]; then
        log "清理临时演练库: ${DRILL_DB}"
        drop_drill_db "${DRILL_URI}"
    else
        log "已按 --keep-drill 保留临时库 (${DRILL_DB}) 与临时目录 (${TEMP_EXTRACT_DIR:-无})"
    fi

    END_EPOCH="$(date +%s)"
    log "=== 无损恢复演练完成，总耗时 $((END_EPOCH - START_EPOCH)) 秒 ==="
    exit 0
fi

# 正式生产恢复
log "=== 开始正式生产恢复 ==="
assert_services_stopped

mongorestore --uri "${MONGO_URI}" --archive="${MONGO_ARCHIVE}" --gzip --drop

if [[ -n "${FILES_ARCHIVE}" ]]; then
    mkdir -p "$(dirname "${HYDRO_FILE_DIR}")"
    tar -xzf "${FILES_ARCHIVE}" -C "$(dirname "${HYDRO_FILE_DIR}")"
    log "文件目录已恢复至: ${HYDRO_FILE_DIR}"
fi

END_EPOCH="$(date +%s)"
log "=== 正式生产恢复完成，总耗时 $((END_EPOCH - START_EPOCH)) 秒。请立即重启 Hydro 服务并运行 scripts/health-check.sh ==="
