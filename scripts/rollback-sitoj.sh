#!/usr/bin/env bash
# SitOJ 一键紧急回滚脚本
#
# 用法：
#   scripts/rollback-sitoj.sh [--to <sha-or-tag>] [--restore-addon] [--dry-run] [--help]
#   省略 --to 时默认回滚至 ${RELEASE_STATE_DIR}/last-release.env 记录的 PREV_SHA。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${SITOJ_ENV_FILE:-${REPO_ROOT}/deploy/sitoj-release.env}"
if [[ -f "${ENV_FILE}" ]]; then
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
fi

HYDRO_ADDON_FILE="${HYDRO_ADDON_FILE:-/root/.hydro/addon.json}"
HYDRO_SERVICE_MANAGER="${HYDRO_SERVICE_MANAGER:-auto}"
HYDRO_WEB_SERVICE="${HYDRO_WEB_SERVICE:-hydrooj}"
RELEASE_STATE_DIR="${RELEASE_STATE_DIR:-/var/lib/sitoj}"

TARGET_SHA=""
RESTORE_ADDON=0
DRY_RUN=0

usage() {
    cat <<'EOF'
SitOJ 一键紧急回滚脚本

用法:
  scripts/rollback-sitoj.sh [选项]

选项:
  --to <sha-or-tag>   指定回滚目标提交 SHA 或标签（默认读取 last-release.env 中的 PREV_SHA）
  --restore-addon     同时恢复最近一次发布前备份的 addon.json 并校验顺序
  --dry-run           仅校验目标并打印回滚步骤，不实际切换代码或重启服务
  --help, -h          显示帮助信息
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
        --to)
            TARGET_SHA="${2:-}"
            if [[ -z "${TARGET_SHA}" ]]; then
                err "--to 需要提供目标 SHA 或标签"
                exit 1
            fi
            shift 2
            ;;
        --restore-addon)
            RESTORE_ADDON=1
            shift
            ;;
        --dry-run)
            DRY_RUN=1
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

acquire_lock() {
    local lock_file="/var/lock/sitoj-deploy.lock"
    if [[ ! -d "/var/lock" || ! -w "/var/lock" ]]; then
        lock_file="${TMPDIR:-/tmp}/sitoj-deploy.lock"
    fi
    if command -v flock >/dev/null 2>&1; then
        exec 8>"${lock_file}"
        if ! flock -n 8; then
            err "已有另一个发布或回滚任务正在执行（锁文件: ${lock_file}）"
            exit 1
        fi
    fi
}

detect_web_manager() {
    if [[ "${HYDRO_SERVICE_MANAGER}" != "auto" ]]; then
        echo "${HYDRO_SERVICE_MANAGER}"
        return 0
    fi
    if command -v pm2 >/dev/null 2>&1 && pm2 describe "${HYDRO_WEB_SERVICE}" >/dev/null 2>&1; then
        echo "pm2"
        return 0
    fi
    if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files "${HYDRO_WEB_SERVICE}.service" >/dev/null 2>&1; then
        echo "systemd"
        return 0
    fi
    echo "unknown"
}

restart_hydro_web() {
    local mgr
    mgr="$(detect_web_manager)"
    case "${mgr}" in
        pm2)
            log "通过 pm2 重启 ${HYDRO_WEB_SERVICE}..."
            pm2 restart "${HYDRO_WEB_SERVICE}"
            ;;
        systemd)
            log "通过 systemd 重启 ${HYDRO_WEB_SERVICE}..."
            systemctl restart "${HYDRO_WEB_SERVICE}"
            ;;
        *)
            err "无法识别 Hydro Web 服务管理器（请配置 HYDRO_SERVICE_MANAGER=pm2 或 systemd）"
            return 1
            ;;
    esac
}

PREV_SHA=""
ADDON_BACKUP=""
if [[ -f "${RELEASE_STATE_DIR}/last-release.env" ]]; then
    # shellcheck source=/dev/null
    source "${RELEASE_STATE_DIR}/last-release.env"
fi

if [[ -z "${TARGET_SHA}" ]]; then
    TARGET_SHA="${PREV_SHA}"
fi

if [[ -z "${TARGET_SHA}" ]]; then
    err "未指定 --to 且未在 ${RELEASE_STATE_DIR}/last-release.env 中找到 PREV_SHA"
    exit 1
fi

acquire_lock
cd "${REPO_ROOT}"

if ! git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null; then
    err "本地 Git 仓库中不存在目标提交/标签: ${TARGET_SHA}"
    exit 1
fi

CURRENT_SHA="$(git rev-parse HEAD)"
RESOLVED_TARGET="$(git rev-parse "${TARGET_SHA}^{commit}")"
log "准备回滚: ${CURRENT_SHA:0:7} -> ${RESOLVED_TARGET:0:7} (${TARGET_SHA})"

if [[ "${DRY_RUN}" -eq 1 ]]; then
    log "[DRY-RUN] 将切换至 ${RESOLVED_TARGET:0:7}"
    if [[ "${RESTORE_ADDON}" -eq 1 ]]; then
        log "[DRY-RUN] 将恢复 addon.json 备份: ${ADDON_BACKUP:-<未找到>}"
    fi
    log "[DRY-RUN] 将重启 ${HYDRO_WEB_SERVICE} 并运行 health-check.sh"
    exit 0
fi

git checkout --detach "${RESOLVED_TARGET}"

if [[ "${RESTORE_ADDON}" -eq 1 ]]; then
    if [[ -n "${ADDON_BACKUP}" && -f "${ADDON_BACKUP}" ]]; then
        cp "${ADDON_BACKUP}" "${HYDRO_ADDON_FILE}"
        log "已恢复 addon.json: ${ADDON_BACKUP} -> ${HYDRO_ADDON_FILE}"
        if command -v node >/dev/null 2>&1; then
            node "${SCRIPT_DIR}/verify-release.mjs" --check-addon "${HYDRO_ADDON_FILE}" || true
        fi
    else
        log "警告：未找到可恢复的 ADDON_BACKUP，跳过 addon.json 恢复" >&2
    fi
fi

restart_hydro_web
bash "${SCRIPT_DIR}/health-check.sh" --retries 15 --interval 2

mkdir -p "${RELEASE_STATE_DIR}"
echo "$(date -Iseconds) | MANUAL_ROLLBACK | ref=${TARGET_SHA} | prev=${CURRENT_SHA:0:7} | current=${RESOLVED_TARGET:0:7} | user=${USER:-unknown}" \
    >> "${RELEASE_STATE_DIR}/release-history.log"

log "=== 回滚完成：当前运行版本 ${RESOLVED_TARGET:0:7} ==="
