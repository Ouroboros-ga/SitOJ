#!/usr/bin/env bash
# SitOJ / HydroOJ 生产级日常备份脚本（MongoDB + 文件/测试数据目录）
#
# 特性：
#   - umask 077 权限保护与 flock 排他锁（防止定时任务与手动备份并发冲突）
#   - 自动从 HYDRO_CONFIG_PATH 读取 MongoDB URI（全程不打印 URI 或密码）
#   - 备份前磁盘可用空间预检（避免写满单机磁盘拖垮 MongoDB）
#   - .tmp 临时文件原子写入 + gzip -t / tar -tzf 完整性校验 + SHA-256 校验清单
#   - 清理策略保留最新 MIN_KEEP_COUNT 份作为安全底线，再清理超过 KEEP_DAYS 天的旧归档
#
# 用法：
#   scripts/backup-hydro.sh [--dry-run] [--label <tag>] [--help]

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
BACKUP_DIR="${BACKUP_DIR:-/var/backups/sitoj}"
KEEP_DAYS="${KEEP_DAYS:-7}"
MIN_KEEP_COUNT="${MIN_KEEP_COUNT:-3}"
MIN_BACKUP_FREE_PCT="${MIN_BACKUP_FREE_PCT:-15}"
MONGO_URI="${MONGO_URI:-}"

DRY_RUN=0
LABEL=""

usage() {
    cat <<'EOF'
SitOJ / HydroOJ 日常备份脚本

用法:
  scripts/backup-hydro.sh [选项]

选项:
  --dry-run        仅校验配置、磁盘与将要执行的步骤，不写入归档或清理旧文件
  --label <tag>    为归档文件名附加标签（仅允许字母、数字、点、下划线、连字符）
  --help, -h       显示帮助信息

常用环境变量:
  MONGO_URI            显式指定 MongoDB URI（默认自动读取 HYDRO_CONFIG_PATH）
  HYDRO_CONFIG_PATH    Hydro 配置文件路径（默认 /root/.hydro/config.json）
  HYDRO_FILE_DIR       Hydro 文件与测试数据目录（默认 /data/file）
  BACKUP_DIR           备份归档目录（默认 /var/backups/sitoj）
  KEEP_DAYS            旧备份保留天数（默认 7）
  MIN_KEEP_COUNT       最少保留最新备份份数（默认 3）
  MIN_BACKUP_FREE_PCT  备份分区最低可用空间百分比（默认 15）
EOF
}

log() {
    echo "[$(date -Iseconds)] $*"
}

err() {
    echo "[$(date -Iseconds)] 错误：$*" >&2
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        --label)
            if [[ $# -lt 2 || -z "$2" ]]; then
                err "--label 需要提供非空标签"
                exit 1
            fi
            LABEL="$2"
            if [[ ! "${LABEL}" =~ ^[A-Za-z0-9._-]+$ ]]; then
                err "--label 仅允许 [A-Za-z0-9._-]: ${LABEL}"
                exit 1
            fi
            shift 2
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

check_disk_space() {
    local check_path="${BACKUP_DIR}"
    if [[ ! -d "${check_path}" ]]; then
        check_path="$(dirname "${BACKUP_DIR}")"
    fi
    while [[ ! -d "${check_path}" && "${check_path}" != "/" ]]; do
        check_path="$(dirname "${check_path}")"
    done
    local used_pct
    used_pct="$(df -P "${check_path}" | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')"
    if [[ -z "${used_pct}" ]]; then
        err "无法获取 ${check_path} 的磁盘使用率"
        return 1
    fi
    local free_pct=$((100 - used_pct))
    log "备份分区 (${check_path}) 当前可用空间: ${free_pct}%（最低要求 ${MIN_BACKUP_FREE_PCT}%）"
    if (( free_pct < MIN_BACKUP_FREE_PCT )); then
        err "磁盘可用空间不足（${free_pct}% < ${MIN_BACKUP_FREE_PCT}%），中止备份以保护主站与数据库"
        return 1
    fi
}

cleanup_old_pattern() {
    local pattern="$1"
    local -a files=()
    mapfile -t files < <(find "${BACKUP_DIR}" -maxdepth 1 -type f -name "${pattern}" | sort -r)
    local total="${#files[@]}"
    if (( total <= MIN_KEEP_COUNT )); then
        return 0
    fi
    local i
    for (( i = MIN_KEEP_COUNT; i < total; i++ )); do
        local f="${files[$i]}"
        if [[ -n "$(find "${f}" -maxdepth 0 -mtime "+${KEEP_DAYS}" -print)" ]]; then
            log "清理过期备份: $(basename "${f}")"
            rm -f "${f}"
        fi
    done
}

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
SUFFIX=""
if [[ -n "${LABEL}" ]]; then
    SUFFIX="-${LABEL}"
fi

MONGO_ARCHIVE="${BACKUP_DIR}/mongo-${TIMESTAMP}${SUFFIX}.archive.gz"
FILE_ARCHIVE="${BACKUP_DIR}/files-${TIMESTAMP}${SUFFIX}.tar.gz"
CHECKSUM_FILE="${BACKUP_DIR}/SHA256SUMS-${TIMESTAMP}${SUFFIX}.txt"

MONGO_TMP="${MONGO_ARCHIVE}.tmp"
FILE_TMP="${FILE_ARCHIVE}.tmp"
CHECKSUM_TMP="${CHECKSUM_FILE}.tmp"

cleanup_tmp() {
    rm -f "${MONGO_TMP}" "${FILE_TMP}" "${CHECKSUM_TMP}"
}
trap cleanup_tmp EXIT

resolve_mongo_uri

if [[ "${DRY_RUN}" -eq 1 ]]; then
    log "[DRY-RUN] 将要执行以下备份动作："
    log "  - 备份目录: ${BACKUP_DIR}"
    log "  - MongoDB 归档: ${MONGO_ARCHIVE}（URI 来源: $( [[ -f "${HYDRO_CONFIG_PATH}" ]] && echo "${HYDRO_CONFIG_PATH}" || echo "默认/环境变量" )，已脱敏）"
    log "  - 文件目录: ${HYDRO_FILE_DIR} -> ${FILE_ARCHIVE}"
    log "  - 校验清单: ${CHECKSUM_FILE}"
    log "  - 保留策略: 超过 ${KEEP_DAYS} 天清理，且至少保留最新 ${MIN_KEEP_COUNT} 份"
    check_disk_space
    exit 0
fi

mkdir -p "${BACKUP_DIR}"
chmod 700 "${BACKUP_DIR}"

LOCK_FILE="${BACKUP_DIR}/.backup.lock"
if command -v flock >/dev/null 2>&1; then
    exec 9>"${LOCK_FILE}"
    if ! flock -n 9; then
        err "已有另一个备份任务正在运行（锁文件: ${LOCK_FILE}），本次退出"
        exit 1
    fi
fi

check_disk_space

if ! command -v mongodump >/dev/null 2>&1; then
    err "未找到 mongodump 命令，请确认已安装 MongoDB Database Tools"
    exit 1
fi

log "开始备份 MongoDB -> $(basename "${MONGO_ARCHIVE}")"
mongodump --uri "${MONGO_URI}" --archive="${MONGO_TMP}" --gzip

if [[ ! -s "${MONGO_TMP}" ]]; then
    err "MongoDB 备份文件为空"
    exit 1
fi
gzip -t "${MONGO_TMP}"
mv "${MONGO_TMP}" "${MONGO_ARCHIVE}"
chmod 600 "${MONGO_ARCHIVE}"

CREATED_FILES=("$(basename "${MONGO_ARCHIVE}")")

if [[ -d "${HYDRO_FILE_DIR}" ]]; then
    log "开始备份文件目录 (${HYDRO_FILE_DIR}) -> $(basename "${FILE_ARCHIVE}")"
    tar -czf "${FILE_TMP}" -C "$(dirname "${HYDRO_FILE_DIR}")" "$(basename "${HYDRO_FILE_DIR}")"
    if [[ ! -s "${FILE_TMP}" ]]; then
        err "文件目录备份为空"
        exit 1
    fi
    tar -tzf "${FILE_TMP}" >/dev/null
    mv "${FILE_TMP}" "${FILE_ARCHIVE}"
    chmod 600 "${FILE_ARCHIVE}"
    CREATED_FILES+=("$(basename "${FILE_ARCHIVE}")")
else
    log "警告：文件目录 ${HYDRO_FILE_DIR} 不存在，跳过文件打包" >&2
fi

if command -v sha256sum >/dev/null 2>&1; then
    (
        cd "${BACKUP_DIR}"
        sha256sum "${CREATED_FILES[@]}"
    ) > "${CHECKSUM_TMP}"
    mv "${CHECKSUM_TMP}" "${CHECKSUM_FILE}"
    chmod 600 "${CHECKSUM_FILE}"
    log "已生成 SHA-256 校验清单: $(basename "${CHECKSUM_FILE}")"
else
    log "警告：未找到 sha256sum，跳过校验清单生成" >&2
fi

log "按保留策略清理旧备份（超过 ${KEEP_DAYS} 天，最少保留最新 ${MIN_KEEP_COUNT} 份）..."
cleanup_old_pattern "mongo-*.archive.gz"
cleanup_old_pattern "files-*.tar.gz"
cleanup_old_pattern "SHA256SUMS-*.txt"

log "备份完成：${CREATED_FILES[*]}"

# ----------------------------------------------------------------------
# crontab 示例（每日凌晨 03:30 自动备份并记录日志）：
#   30 3 * * * /opt/sitoj/scripts/backup-hydro.sh >> /var/log/sitoj-backup.log 2>&1
#
# 无损恢复演练：
#   /opt/sitoj/scripts/restore-hydro.sh --drill
# ----------------------------------------------------------------------
