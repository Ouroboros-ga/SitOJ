#!/usr/bin/env bash
# SitOJ 标准化正式发布、赛前变更冻结与失败自动回滚脚本
#
# 子命令模式：
#   --local-apply              在生产服务器本机执行完整发布闭环（锁 -> 冻结检查 -> 备份 -> 更新 -> 校验 -> 重启 -> 探活 -> 失败自动回滚）
#   --remote                   在开发机执行（本地门禁 -> 校验已推送 -> SSH 触发远端 --local-apply）
#   --status                   查看当前部署版本、最近 5 次发布记录及变更冻结状态
#   --freeze "<reason>"        启用赛前变更冻结锁
#   --unfreeze                 解除变更冻结锁

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${SITOJ_ENV_FILE:-${REPO_ROOT}/deploy/sitoj-release.env}"
if [[ -f "${ENV_FILE}" ]]; then
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
fi

SITOJ_SSH_HOST="${SITOJ_SSH_HOST:-100.113.127.11}"
SITOJ_SSH_USER="${SITOJ_SSH_USER:-root}"
SITOJ_SSH_PORT="${SITOJ_SSH_PORT:-22}"
SITOJ_REMOTE_DIR="${SITOJ_REMOTE_DIR:-/opt/sitoj}"
SITOJ_GIT_BRANCH="${SITOJ_GIT_BRANCH:-main}"

HYDRO_ADDON_FILE="${HYDRO_ADDON_FILE:-/root/.hydro/addon.json}"
HYDRO_SERVICE_MANAGER="${HYDRO_SERVICE_MANAGER:-auto}"
HYDRO_WEB_SERVICE="${HYDRO_WEB_SERVICE:-hydrooj}"
RELEASE_STATE_DIR="${RELEASE_STATE_DIR:-/var/lib/sitoj}"
FREEZE_FILE="${FREEZE_FILE:-/etc/sitoj/release.freeze}"

MODE=""
TARGET_REF="${SITOJ_GIT_BRANCH}"
FREEZE_REASON=""
DRY_RUN=0
SKIP_BACKUP=0
NO_AUTO_ROLLBACK=0
FORCE_DURING_FREEZE=0
CHECK_NGINX=0

usage() {
    cat <<'EOF'
SitOJ 标准化正式发布脚本

用法:
  scripts/deploy-sitoj.sh --local-apply [选项]
  scripts/deploy-sitoj.sh --remote [选项]
  scripts/deploy-sitoj.sh --status
  scripts/deploy-sitoj.sh --freeze "<原因>"
  scripts/deploy-sitoj.sh --unfreeze

模式:
  --local-apply             在服务器本机执行发布闭环
  --remote                  从开发机先跑门禁再通过 SSH 触发远端发布
  --status                  查看当前版本、最近发布历史与冻结状态
  --freeze "<原因>"         开启赛前变更冻结锁（阻止常规发布）
  --unfreeze                解除变更冻结锁

选项:
  --ref <branch-or-tag>     目标分支、标签或提交 SHA（默认 main）
  --dry-run                 演练模式，仅校验并打印步骤，不切换代码或重启服务
  --skip-backup             跳过发布前自动备份（不推荐，仅限应急）
  --no-auto-rollback        探活失败时不自动回滚
  --force-during-freeze     冻结期内强制执行（须经审批）
  --check-nginx             发布时执行 nginx -t 配置语法校验
  --help, -h                显示帮助信息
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
        --local-apply)
            MODE="local-apply"
            shift
            ;;
        --remote)
            MODE="remote"
            shift
            ;;
        --status)
            MODE="status"
            shift
            ;;
        --freeze)
            MODE="freeze"
            FREEZE_REASON="${2:-}"
            if [[ -z "${FREEZE_REASON}" ]]; then
                err "--freeze 需要提供冻结原因"
                exit 1
            fi
            shift 2
            ;;
        --unfreeze)
            MODE="unfreeze"
            shift
            ;;
        --ref)
            TARGET_REF="${2:-}"
            if [[ -z "${TARGET_REF}" ]]; then
                err "--ref 需要提供目标分支/标签/SHA"
                exit 1
            fi
            shift 2
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        --skip-backup)
            SKIP_BACKUP=1
            shift
            ;;
        --no-auto-rollback)
            NO_AUTO_ROLLBACK=1
            shift
            ;;
        --force-during-freeze)
            FORCE_DURING_FREEZE=1
            shift
            ;;
        --check-nginx)
            CHECK_NGINX=1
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

if [[ -z "${MODE}" ]]; then
    err "请指定运行模式（--local-apply / --remote / --status / --freeze / --unfreeze）"
    usage
    exit 1
fi

acquire_deploy_lock() {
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

record_history() {
    local status="$1"
    local prev_sha="$2"
    local target_sha="$3"
    local note="${4:-}"
    mkdir -p "${RELEASE_STATE_DIR}"
    local ts
    ts="$(date -Iseconds)"
    echo "${ts} | ${status} | ref=${TARGET_REF} | prev=${prev_sha} | current=${target_sha} | user=${USER:-unknown}${note:+ | note=${note}}" \
        >> "${RELEASE_STATE_DIR}/release-history.log"
}

switch_to_ref() {
    local ref="$1"
    if git show-ref --verify --quiet "refs/remotes/origin/${ref}"; then
        git checkout "${ref}"
        git merge --ff-only "origin/${ref}"
    elif git show-ref --verify --quiet "refs/tags/${ref}"; then
        git checkout --detach "refs/tags/${ref}"
    elif git cat-file -e "${ref}^{commit}" 2>/dev/null; then
        git checkout --detach "${ref}"
    else
        err "目标 ref 不存在: ${ref}"
        return 1
    fi
}

cmd_status() {
    echo "=== SitOJ 发布状态 ==="
    if git -C "${REPO_ROOT}" rev-parse --git-dir >/dev/null 2>&1; then
        echo "当前分支/HEAD: $(git -C "${REPO_ROOT}" rev-parse --abbrev-ref HEAD) ($(git -C "${REPO_ROOT}" rev-parse --short HEAD))"
        echo "最近提交: $(git -C "${REPO_ROOT}" log -n 1 --oneline)"
    fi
    if [[ -f "${FREEZE_FILE}" ]]; then
        echo "变更冻结状态: [已冻结]"
        cat "${FREEZE_FILE}"
    else
        echo "变更冻结状态: [未冻结]"
    fi
    if [[ -f "${RELEASE_STATE_DIR}/last-release.env" ]]; then
        echo "--- 最近一次发布记录 ---"
        cat "${RELEASE_STATE_DIR}/last-release.env"
    fi
    if [[ -f "${RELEASE_STATE_DIR}/release-history.log" ]]; then
        echo "--- 最近 5 条发布历史 ---"
        tail -n 5 "${RELEASE_STATE_DIR}/release-history.log"
    fi
}

cmd_freeze() {
    mkdir -p "$(dirname "${FREEZE_FILE}")"
    cat > "${FREEZE_FILE}" <<EOF
frozen_at=$(date -Iseconds)
frozen_by=${USER:-unknown}
reason=${FREEZE_REASON}
EOF
    log "已启用赛前变更冻结锁: ${FREEZE_FILE}"
    cat "${FREEZE_FILE}"
}

cmd_unfreeze() {
    if [[ -f "${FREEZE_FILE}" ]]; then
        rm -f "${FREEZE_FILE}"
        log "已解除变更冻结锁: ${FREEZE_FILE}"
    else
        log "当前未处于冻结状态（${FREEZE_FILE} 不存在）"
    fi
}

cmd_remote() {
    log "=== 步骤 1/3：本地运行发布前质量门禁 ==="
    node "${REPO_ROOT}/scripts/verify-release.mjs" --strict-git

    log "=== 步骤 2/3：确认本地提交已推送至远端 ==="
    if git -C "${REPO_ROOT}" show-ref --verify --quiet "refs/remotes/origin/${TARGET_REF}"; then
        local local_sha remote_sha
        local_sha="$(git -C "${REPO_ROOT}" rev-parse HEAD)"
        remote_sha="$(git -C "${REPO_ROOT}" rev-parse "origin/${TARGET_REF}")"
        if [[ "${TARGET_REF}" == "${SITOJ_GIT_BRANCH}" && "${local_sha}" != "${remote_sha}" ]]; then
            err "本地 HEAD (${local_sha:0:7}) 与 origin/${TARGET_REF} (${remote_sha:0:7}) 不一致，请先 git push！"
            exit 1
        fi
    fi

    local -a remote_args=("--local-apply" "--ref" "${TARGET_REF}")
    [[ "${DRY_RUN}" -eq 1 ]] && remote_args+=("--dry-run")
    [[ "${SKIP_BACKUP}" -eq 1 ]] && remote_args+=("--skip-backup")
    [[ "${NO_AUTO_ROLLBACK}" -eq 1 ]] && remote_args+=("--no-auto-rollback")
    [[ "${FORCE_DURING_FREEZE}" -eq 1 ]] && remote_args+=("--force-during-freeze")
    [[ "${CHECK_NGINX}" -eq 1 ]] && remote_args+=("--check-nginx")

    log "=== 步骤 3/3：通过 SSH 触发远端发布 (${SITOJ_SSH_USER}@${SITOJ_SSH_HOST}:${SITOJ_REMOTE_DIR}) ==="
    ssh -p "${SITOJ_SSH_PORT}" "${SITOJ_SSH_USER}@${SITOJ_SSH_HOST}" \
        "cd '${SITOJ_REMOTE_DIR}' && bash scripts/deploy-sitoj.sh ${remote_args[*]}"
}

cmd_local_apply() {
    acquire_deploy_lock

    if [[ -f "${FREEZE_FILE}" && "${FORCE_DURING_FREEZE}" -ne 1 ]]; then
        err "当前处于赛前变更冻结期，已阻止发布（${FREEZE_FILE}）："
        cat "${FREEZE_FILE}" >&2
        err "如确需应急变更，请传入 --force-during-freeze"
        exit 1
    fi

    cd "${REPO_ROOT}"

    if [[ -n "$(git status --porcelain)" ]]; then
        err "服务器仓库工作区存在未提交改动，拒绝覆盖发布！"
        git status -sb >&2
        exit 1
    fi

    local prev_sha prev_branch addon_backup=""
    prev_sha="$(git rev-parse HEAD)"
    prev_branch="$(git rev-parse --abbrev-ref HEAD)"
    log "发布前基线: ${prev_branch} @ ${prev_sha:0:7} -> 目标: ${TARGET_REF}"

    if [[ "${DRY_RUN}" -eq 1 ]]; then
        log "[DRY-RUN] 演练模式开始："
        if [[ "${SKIP_BACKUP}" -eq 0 ]]; then
            bash "${SCRIPT_DIR}/backup-hydro.sh" --label pre-release --dry-run
        fi
        log "[DRY-RUN] 将执行 git fetch --tags origin 并切换至 ${TARGET_REF}"
        if command -v node >/dev/null 2>&1; then
            node "${SCRIPT_DIR}/verify-release.mjs" --skip-tests
            if [[ -f "${HYDRO_ADDON_FILE}" ]]; then
                node "${SCRIPT_DIR}/verify-release.mjs" --check-addon "${HYDRO_ADDON_FILE}"
            fi
        fi
        [[ "${CHECK_NGINX}" -eq 1 ]] && log "[DRY-RUN] 将执行 nginx -t"
        log "[DRY-RUN] 将重启 Hydro Web (${HYDRO_WEB_SERVICE}) 并运行 health-check.sh"
        return 0
    fi

    mkdir -p "${RELEASE_STATE_DIR}"

    if [[ -f "${HYDRO_ADDON_FILE}" ]]; then
        addon_backup="${RELEASE_STATE_DIR}/addon-$(date +%Y%m%d-%H%M%S).json"
        cp "${HYDRO_ADDON_FILE}" "${addon_backup}"
        log "已备份 addon.json -> ${addon_backup}"
    fi

    if [[ "${SKIP_BACKUP}" -eq 0 ]]; then
        log "执行发布前全量备份..."
        bash "${SCRIPT_DIR}/backup-hydro.sh" --label pre-release
    else
        log "警告：已跳过发布前备份 (--skip-backup)"
    fi

    log "拉取远端更新..."
    git fetch --tags origin
    switch_to_ref "${TARGET_REF}"
    local new_sha
    new_sha="$(git rev-parse HEAD)"
    log "代码已切换至: ${new_sha:0:7}"

    if command -v node >/dev/null 2>&1; then
        local node_major
        node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
        if (( node_major >= 22 )); then
            node "${SCRIPT_DIR}/verify-release.mjs" --skip-tests
            if [[ -f "${HYDRO_ADDON_FILE}" ]]; then
                node "${SCRIPT_DIR}/verify-release.mjs" --check-addon "${HYDRO_ADDON_FILE}"
            fi
        else
            log "警告：服务器 Node 版本 < 22（$(node -v)），跳过 verify-release.mjs"
        fi
    fi

    if [[ "${CHECK_NGINX}" -eq 1 ]]; then
        log "校验 Nginx 配置语法..."
        nginx -t
    fi

    restart_hydro_web

    if bash "${SCRIPT_DIR}/health-check.sh" --retries 15 --interval 2; then
        cat > "${RELEASE_STATE_DIR}/last-release.env" <<EOF
PREV_SHA=${prev_sha}
PREV_BRANCH=${prev_branch}
CURRENT_SHA=${new_sha}
RELEASE_REF=${TARGET_REF}
DEPLOYED_AT=$(date -Iseconds)
ADDON_BACKUP=${addon_backup}
EOF
        record_history "SUCCESS" "${prev_sha:0:7}" "${new_sha:0:7}"
        log "=== 发布成功：${prev_sha:0:7} -> ${new_sha:0:7} ==="
        return 0
    fi

    err "发布后健康探活失败！"
    if [[ "${NO_AUTO_ROLLBACK}" -eq 1 ]]; then
        record_history "FAILED_NO_ROLLBACK" "${prev_sha:0:7}" "${new_sha:0:7}"
        exit 1
    fi

    log "触发自动回滚至 ${prev_sha:0:7}..."
    if [[ "${prev_branch}" != "HEAD" ]]; then
        git checkout "${prev_branch}"
        git reset --hard "${prev_sha}"
    else
        git checkout --detach "${prev_sha}"
    fi
    restart_hydro_web
    if bash "${SCRIPT_DIR}/health-check.sh" --retries 15 --interval 2; then
        record_history "AUTO_ROLLBACK_OK" "${prev_sha:0:7}" "${new_sha:0:7}" "reverted_to_${prev_sha:0:7}"
        err "已自动回滚并恢复服务至 ${prev_sha:0:7}，请排查新版本故障原因。"
    else
        record_history "AUTO_ROLLBACK_FAIL" "${prev_sha:0:7}" "${new_sha:0:7}" "manual_intervention_required"
        err "自动回滚后探活仍失败！请立即人工登录排障并查看 journalctl / pm2 logs。"
    fi
    exit 1
}

case "${MODE}" in
    status) cmd_status ;;
    freeze) cmd_freeze ;;
    unfreeze) cmd_unfreeze ;;
    remote) cmd_remote ;;
    local-apply) cmd_local_apply ;;
esac
