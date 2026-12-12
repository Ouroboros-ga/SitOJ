#!/usr/bin/env bash
# SitOJ / HydroOJ 日常备份脚本（MongoDB + 文件/测试数据目录）
# 注意：实际数据库 URI 与文件存储路径请以生产环境 ~/.hydro 下的配置文件为准。

set -euo pipefail

MONGO_URI="${MONGO_URI:-mongodb://127.0.0.1:27017/hydro}"
HYDRO_FILE_DIR="${HYDRO_FILE_DIR:-/data/file}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/sitoj}"
KEEP_DAYS="${KEEP_DAYS:-7}"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
MONGO_ARCHIVE="${BACKUP_DIR}/mongo-${TIMESTAMP}.archive.gz"
FILE_ARCHIVE="${BACKUP_DIR}/files-${TIMESTAMP}.tar.gz"

mkdir -p "${BACKUP_DIR}"

echo "[$(date -Iseconds)] 开始备份 MongoDB -> ${MONGO_ARCHIVE}"
mongodump --uri "${MONGO_URI}" --archive="${MONGO_ARCHIVE}" --gzip

if [[ -d "${HYDRO_FILE_DIR}" ]]; then
    echo "[$(date -Iseconds)] 开始备份文件目录 (${HYDRO_FILE_DIR}) -> ${FILE_ARCHIVE}"
    tar -czf "${FILE_ARCHIVE}" -C "$(dirname "${HYDRO_FILE_DIR}")" "$(basename "${HYDRO_FILE_DIR}")"
else
    echo "[$(date -Iseconds)] 警告：文件目录 ${HYDRO_FILE_DIR} 不存在，跳过文件打包" >&2
fi

echo "[$(date -Iseconds)] 清理超过 ${KEEP_DAYS} 天的旧备份..."
find "${BACKUP_DIR}" -maxdepth 1 -type f \( -name "mongo-*.archive.gz" -o -name "files-*.tar.gz" \) -mtime "+${KEEP_DAYS}" -delete

echo "[$(date -Iseconds)] 备份完成"

# ----------------------------------------------------------------------
# 异机同步示例（建议配置免密 SSH 后执行，配合周备份留存 4 份）：
#   rsync -avz --delete /var/backups/sitoj/ backup@backup-server:/data/backups/sitoj/
#
# crontab 示例（每日凌晨 03:30 自动备份并记录日志）：
#   30 3 * * * /opt/sitoj/scripts/backup-hydro.sh >> /var/log/sitoj-backup.log 2>&1
#
# 恢复命令示例（请在确认目标环境停服或隔离后执行）：
#   mongorestore --uri "${MONGO_URI}" --archive="/var/backups/sitoj/mongo-YYYYMMDD-HHMMSS.archive.gz" --gzip --drop
#   tar -xzf "/var/backups/sitoj/files-YYYYMMDD-HHMMSS.tar.gz" -C "$(dirname "${HYDRO_FILE_DIR}")"
# ----------------------------------------------------------------------
