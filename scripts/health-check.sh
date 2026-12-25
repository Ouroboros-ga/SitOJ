#!/usr/bin/env bash
# SitOJ 服务上线后自动化健康探活脚本
#
# 检查项：
#   1. 核心进程/服务存活（nginx、mongod、Hydro Web、Hydro Judge）
#   2. HTTP 就绪探活（带重试退避）与校徽静态资源校验
#   3. 本机 Nginx 反向代理 Host 头透传校验（防止丢失 :23333 端口）
#   4. 内部端口回环监听安全检查（8888 / 27017 不得暴露至 0.0.0.0 / [::]）
#   5. systemd 判题服务资源硬限额核验（CPUQuota / MemoryMax / TasksMax）
#   6. 磁盘可用空间检查（>= MIN_FREE_DISK_PCT）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

ENV_FILE="${SITOJ_ENV_FILE:-${REPO_ROOT}/deploy/sitoj-release.env}"
if [[ -f "${ENV_FILE}" ]]; then
    # shellcheck source=/dev/null
    source "${ENV_FILE}"
fi

HYDRO_SERVICE_MANAGER="${HYDRO_SERVICE_MANAGER:-auto}"
HYDRO_WEB_SERVICE="${HYDRO_WEB_SERVICE:-hydrooj}"
HYDRO_JUDGE_SERVICE="${HYDRO_JUDGE_SERVICE:-hydrojudge}"
SITOJ_LOCAL_URL="${SITOJ_LOCAL_URL:-http://127.0.0.1:8888}"
SITOJ_PUBLIC_URL="${SITOJ_PUBLIC_URL:-http://10.12.0.194:23333}"
SITOJ_PUBLIC_HOST="${SITOJ_PUBLIC_HOST:-10.12.0.194:23333}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/sitoj}"
MIN_FREE_DISK_PCT="${MIN_FREE_DISK_PCT:-30}"

RETRIES=15
INTERVAL=2
SKIP_PUBLIC=0
SKIP_SYSTEMD=0
SKIP_PORT_CHECK=0

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

usage() {
    cat <<'EOF'
SitOJ 自动化健康探活脚本

用法:
  scripts/health-check.sh [选项]

选项:
  --retries <N>        HTTP 就绪探活最大重试次数（默认 15）
  --interval <S>       每次重试间隔秒数（默认 2）
  --local-url <url>    Hydro Web 本机探活地址（默认 http://127.0.0.1:8888）
  --public-url <url>   校内访问地址（默认 http://10.12.0.194:23333）
  --public-host <host> 反代校验 Host 头（默认 10.12.0.194:23333）
  --skip-public        跳过 Nginx 反代 Host 头校验
  --skip-systemd       跳过 systemd 判题资源限额核验
  --skip-port-check    跳过 8888/27017 回环监听安全检查
  --help, -h           显示帮助信息
EOF
}

pass() {
    PASS_COUNT=$((PASS_COUNT + 1))
    echo "[PASS] $*"
}

warn() {
    WARN_COUNT=$((WARN_COUNT + 1))
    echo "[WARN] $*" >&2
}

fail() {
    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "[FAIL] $*" >&2
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --retries)
            RETRIES="${2:-15}"
            shift 2
            ;;
        --interval)
            INTERVAL="${2:-2}"
            shift 2
            ;;
        --local-url)
            SITOJ_LOCAL_URL="${2:-}"
            shift 2
            ;;
        --public-url)
            SITOJ_PUBLIC_URL="${2:-}"
            shift 2
            ;;
        --public-host)
            SITOJ_PUBLIC_HOST="${2:-}"
            shift 2
            ;;
        --skip-public)
            SKIP_PUBLIC=1
            shift
            ;;
        --skip-systemd)
            SKIP_SYSTEMD=1
            shift
            ;;
        --skip-port-check)
            SKIP_PORT_CHECK=1
            shift
            ;;
        --help|-h)
            usage
            exit 0
            ;;
        *)
            echo "未知参数: $1" >&2
            usage
            exit 1
            ;;
    esac
done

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

check_services() {
    local web_mgr
    web_mgr="$(detect_web_manager)"

    if [[ "${web_mgr}" == "pm2" ]]; then
        if pm2 pid "${HYDRO_WEB_SERVICE}" 2>/dev/null | grep -Eq '^[1-9][0-9]*$'; then
            pass "Hydro Web (pm2:${HYDRO_WEB_SERVICE}) 运行中"
        else
            fail "Hydro Web (pm2:${HYDRO_WEB_SERVICE}) 未运行"
        fi
    elif [[ "${web_mgr}" == "systemd" ]]; then
        if systemctl is-active --quiet "${HYDRO_WEB_SERVICE}" 2>/dev/null; then
            pass "Hydro Web (systemd:${HYDRO_WEB_SERVICE}) 运行中"
        else
            fail "Hydro Web (systemd:${HYDRO_WEB_SERVICE}) 未运行"
        fi
    else
        warn "未识别 Hydro Web 进程管理器（pm2/systemd），依赖 HTTP 探活确认"
    fi

    if command -v systemctl >/dev/null 2>&1; then
        for svc in nginx mongod; do
            if systemctl is-active --quiet "${svc}" 2>/dev/null; then
                pass "基础服务 ${svc} 运行中"
            else
                warn "基础服务 ${svc} 未通过 systemd 检测到 active（请按实际服务名确认）"
            fi
        done

        if systemctl is-active --quiet "${HYDRO_JUDGE_SERVICE}" 2>/dev/null; then
            pass "判题服务 ${HYDRO_JUDGE_SERVICE} 运行中"
        elif command -v pm2 >/dev/null 2>&1 && pm2 pid "${HYDRO_JUDGE_SERVICE}" 2>/dev/null | grep -Eq '^[1-9][0-9]*$'; then
            pass "判题服务 (pm2:${HYDRO_JUDGE_SERVICE}) 运行中"
        else
            warn "未检测到判题服务 ${HYDRO_JUDGE_SERVICE} 运行状态（请以本机实际服务名为准）"
        fi
    else
        warn "当前环境无 systemctl，跳过基础服务状态检查"
    fi
}

check_http_readiness() {
    if ! command -v curl >/dev/null 2>&1; then
        fail "未找到 curl 命令，无法执行 HTTP 探活"
        return 0
    fi

    local base="${SITOJ_LOCAL_URL%/}"
    local ok=0
    local body=""
    local attempt
    for (( attempt = 1; attempt <= RETRIES; attempt++ )); do
        if body="$(curl -fsS --max-time 5 "${base}/" 2>/dev/null)"; then
            if [[ "${body}" == *"SitOJ"* ]]; then
                ok=1
                break
            fi
        fi
        sleep "${INTERVAL}"
    done

    if [[ "${ok}" -eq 1 ]]; then
        pass "本机首页探活成功 (${base}/, 第 ${attempt} 次尝试, 包含 SitOJ)"
    else
        fail "本机首页探活失败 (${base}/, 重试 ${RETRIES} 次后仍不可用或未包含 SitOJ)"
    fi

    local headers
    if headers="$(curl -fsSI --max-time 5 "${base}/sitoj-logo.png" 2>/dev/null)"; then
        if echo "${headers}" | grep -iqE '^content-type:.*image/png'; then
            pass "校徽静态资源探活成功 (${base}/sitoj-logo.png)"
        else
            fail "校徽静态资源 Content-Type 异常 (${base}/sitoj-logo.png)"
        fi
    else
        fail "校徽静态资源探活失败 (${base}/sitoj-logo.png)"
    fi
}

check_proxy_host_preservation() {
    if [[ "${SKIP_PUBLIC}" -eq 1 ]]; then
        return 0
    fi
    if ! command -v curl >/dev/null 2>&1; then
        warn "未找到 curl，跳过 Nginx 反代 Host 校验"
        return 0
    fi

    local raw_headers status location
    raw_headers="$(curl -sS -D - -o /dev/null --max-time 5 -H "Host: ${SITOJ_PUBLIC_HOST}" "http://127.0.0.1:80/" 2>/dev/null || true)"
    if [[ -z "${raw_headers}" ]]; then
        warn "无法连接本机 Nginx 127.0.0.1:80（公共入口参考: ${SITOJ_PUBLIC_URL}）"
        return 0
    fi

    status="$(printf '%s\n' "${raw_headers}" | awk 'NR==1 { print $2 }')"
    location="$(printf '%s\n' "${raw_headers}" | awk 'BEGIN{IGNORECASE=1} /^location:/ { sub(/^location:[[:space:]]*/, ""); sub(/\r$/, ""); print; exit }')"

    if [[ "${status}" == "200" ]]; then
        pass "Nginx 反代 Host 头校验通过 (Host: ${SITOJ_PUBLIC_HOST} -> HTTP 200)"
    elif [[ -n "${location}" && "${location}" == http://* && "${location}" != *"${SITOJ_PUBLIC_HOST}"* ]]; then
        fail "Nginx 反代可能丢失端口号 (HTTP ${status}, Location: ${location})"
    else
        warn "Nginx 反代返回非 200 状态 (HTTP ${status:-unknown}${location:+, Location: ${location}})"
    fi
}

check_loopback_ports() {
    if [[ "${SKIP_PORT_CHECK}" -eq 1 ]]; then
        return 0
    fi
    if ! command -v ss >/dev/null 2>&1; then
        warn "未找到 ss 命令，跳过回环端口安全检查"
        return 0
    fi

    local listeners
    listeners="$(ss -ltnH 2>/dev/null || true)"
    local port
    for port in 8888 27017; do
        if printf '%s\n' "${listeners}" | awk '{print $4}' | grep -Eq "(0\.0\.0\.0|\[::\]|\*):${port}\$"; then
            fail "安全风险：端口 ${port} 正在监听非回环地址（应仅绑定 127.0.0.1）"
        else
            pass "端口 ${port} 未暴露至 0.0.0.0 / [::]"
        fi
    done
}

check_systemd_limits() {
    if [[ "${SKIP_SYSTEMD}" -eq 1 ]]; then
        return 0
    fi
    if ! command -v systemctl >/dev/null 2>&1; then
        return 0
    fi
    if ! systemctl list-unit-files "${HYDRO_JUDGE_SERVICE}.service" >/dev/null 2>&1; then
        return 0
    fi
    if ! systemctl is-active --quiet "${HYDRO_JUDGE_SERVICE}" 2>/dev/null; then
        return 0
    fi

    local cpu_quota mem_max tasks_max
    cpu_quota="$(systemctl show -p CPUQuotaPerSecUSec --value "${HYDRO_JUDGE_SERVICE}" 2>/dev/null || true)"
    mem_max="$(systemctl show -p MemoryMax --value "${HYDRO_JUDGE_SERVICE}" 2>/dev/null || true)"
    tasks_max="$(systemctl show -p TasksMax --value "${HYDRO_JUDGE_SERVICE}" 2>/dev/null || true)"

    if [[ -n "${cpu_quota}" && "${cpu_quota}" != "infinity" ]] \
        && [[ -n "${mem_max}" && "${mem_max}" != "infinity" ]] \
        && [[ -n "${tasks_max}" && "${tasks_max}" != "infinity" ]]; then
        pass "判题服务 systemd 资源限额已生效 (CPUQuota=${cpu_quota}, MemoryMax=${mem_max}, TasksMax=${tasks_max})"
    else
        warn "判题服务 systemd 资源限额未完整生效 (CPUQuota=${cpu_quota:-空}, MemoryMax=${mem_max:-空}, TasksMax=${tasks_max:-空})"
    fi
}

check_disk_usage() {
    local check_targets=("/")
    local backup_mount="${BACKUP_DIR}"
    while [[ ! -d "${backup_mount}" && "${backup_mount}" != "/" ]]; do
        backup_mount="$(dirname "${backup_mount}")"
    done
    if [[ "${backup_mount}" != "/" ]]; then
        check_targets+=("${backup_mount}")
    fi

    local target used_pct free_pct
    for target in "${check_targets[@]}"; do
        used_pct="$(df -P "${target}" | awk 'NR==2 { gsub(/%/, "", $5); print $5 }')"
        if [[ -z "${used_pct}" ]]; then
            warn "无法获取 ${target} 的磁盘使用率"
            continue
        fi
        free_pct=$((100 - used_pct))
        if (( free_pct >= MIN_FREE_DISK_PCT )); then
            pass "磁盘空间充足: ${target} 可用 ${free_pct}%（最低要求 ${MIN_FREE_DISK_PCT}%）"
        else
            warn "磁盘空间偏低: ${target} 可用 ${free_pct}%（建议 >= ${MIN_FREE_DISK_PCT}%）"
        fi
    done
}

echo "=== SitOJ 健康探活开始 ==="
check_services
check_http_readiness
check_proxy_host_preservation
check_loopback_ports
check_systemd_limits
check_disk_usage

echo "=== SitOJ 健康探活汇总: PASS=${PASS_COUNT} WARN=${WARN_COUNT} FAIL=${FAIL_COUNT} ==="
if (( FAIL_COUNT > 0 )); then
    exit 1
fi
