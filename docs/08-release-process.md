# SitOJ 服务正式发布、监控与回滚运维规范

> 本文档定义 SitOJ 从开发机提交到单台校内 NAT 生产服务器（`100.113.127.11` / `http://10.12.0.194:23333/`）的标准化正式发布流程、变更冻结机制、上线后验收、应急回滚与备份恢复演练规范。

---

## 1. 发布类型分级矩阵

| 发布类型 | 典型场景 | 允许窗口 | 备份要求 | 变更审批 / 约束 |
| --- | --- | --- | --- | --- |
| **常规功能发布** | `sitoj-theme` / `sitoj-tools` 新功能、文案优化、非紧急修复 | 避开课程测验与晚间训练高峰 | 自动触发 `pre-release` 备份 | CI 全绿 + 本地 `verify-release.mjs --strict-git` 通过 |
| **紧急 Hotfix** | 线上功能阻断、`CsrfTokenError`、成绩导出异常 | 可随时执行 | 自动触发 `pre-release` 备份 | 最小改动范围，上线后补齐回归单测与复盘记录 |
| **HydroOJ 上游升级** | `hydrooj` 或 `@hydrooj/ui-default` 版本升级 | 低峰期独立维护窗口 | 必须全量备份并拉取异地冷备 | 严禁赛前 7 天内升级；升级前确认 `sitoj-tools` 兼容性 |
| **赛前冻结期应急变更** | 正式校赛开赛前 **48 小时** 内严重故障修复 | 仅限 P0 故障 | 先备份再处理 | 须使用 `--force-during-freeze` 并留存人工记录 |

---

## 2. 版本、分支与仓库卫生策略

- **分支模型**：以 `main` 作为唯一正式发布线；每次里程碑或正式发布建议打 SemVer 标签（如 `v0.2.0`）。
- **换行符规范（Windows → Ubuntu 关键防呆）**：仓库根目录已通过 [`.gitattributes`](../.gitattributes) 强制所有 `.sh`、`.mjs`、`.ts`、`.json`、`deploy/*` 与 `.yml` 使用纯 **LF（`\n`）** 换行，防止 Windows `core.autocrlf=true` 导致 Linux 脚本执行报 `$'\r': command not found`。
- **敏感信息零入库**：`.env`、`deploy/sitoj-release.env`、`*.pem`、`*.key`、`*.archive.gz`、`*.tar.gz` 与真实学生花名册均禁止提交到 Git。
- **插件清单约束**：严禁向 `src/sitoj-theme/package.json` 或 `src/sitoj-tools/package.json` 添加 `"type": "module"`，以免影响 HydroOJ 5.x 插件加载器。

---

## 3. 标准正式发布全流程

```mermaid
flowchart LR
    A["开发机：修改与提交"] --> B["本地门禁<br/>node scripts/verify-release.mjs --strict-git"]
    B --> C["Git Push & CI<br/>(.github/workflows/ci.yml)"]
    C --> D["发布脚本触发<br/>scripts/deploy-sitoj.sh --remote"]
    D --> E["服务器：加锁 + 冻结检查<br/>+ 工作区干净检查"]
    E --> F["发布前备份<br/>backup-hydro.sh --label pre-release"]
    F --> G["拉取代码 + 静态门禁<br/>+ addon.json 顺序校验"]
    G --> H["重启 Hydro Web<br/>(pm2 / systemd 自动识别)"]
    H --> I{"健康探活<br/>health-check.sh"}
    I -->|"PASS"| J["记录发布状态与历史<br/>完成核心业务冒烟"]
    I -->|"FAIL"| K["自动回滚至 PREV_SHA<br/>重启并二次探活"]
```

### 3.1 环境配置初始化（仅首次）

在服务器（或开发机）按需复制模板并填写本机实际路径（文件已 `.gitignore`，不入库）：

```bash
cp deploy/sitoj-release.env.example deploy/sitoj-release.env
```

### 3.2 方式 A：从开发机一键远程发布（推荐）

确保本地工作区干净且已 `git push origin main` 后执行：

```bash
# 先做演练（不写库、不切换代码、不重启）
bash scripts/deploy-sitoj.sh --remote --dry-run

# 确认无误后正式发布
bash scripts/deploy-sitoj.sh --remote

# 如同时变更了 Nginx 配置，可附加语法校验参数
bash scripts/deploy-sitoj.sh --remote --check-nginx

# 发布指定标签版本
bash scripts/deploy-sitoj.sh --remote --ref v0.2.0
```

### 3.3 方式 B：登录服务器本机执行发布

```bash
ssh root@100.113.127.11
cd /opt/sitoj
bash scripts/deploy-sitoj.sh --local-apply --ref main
```

### 3.4 查看发布状态与历史

```bash
bash scripts/deploy-sitoj.sh --status
```

---

## 4. 赛前 48 小时变更冻结机制

重要校内赛或集中上机考核前 48 小时，必须在服务器启用冻结锁：

```bash
# 启用冻结锁（默认路径 /etc/sitoj/release.freeze）
bash scripts/deploy-sitoj.sh --freeze "2026 校内程序设计竞赛赛前 48h 冻结"

# 查看冻结状态
bash scripts/deploy-sitoj.sh --status

# 赛后解除冻结锁
bash scripts/deploy-sitoj.sh --unfreeze
```

冻结期间，常规 `deploy-sitoj.sh --local-apply` 会被直接拦截；仅在 P0 严重故障并经负责人确认后，才允许使用 `--force-during-freeze` 放行。

---

## 5. 上线后核心业务冒烟核对表

`health-check.sh` 自动化通过后，发布人员须在浏览器访问 `http://10.12.0.194:23333/` 完成快速人工冒烟：

- [ ] **非标准端口与鉴权**：登录/登出与任意表单 POST 正常，URL 保留 `:23333`，无 `CsrfTokenError`、无 WebSocket 断开报错。
- [ ] **主题与品牌（`sitoj-theme`）**：顶栏校徽与 Favicon 正常展示，主色调 `#3A4998` 生效，首页校训正常显示；表单留空提交能触发红框抖动与行内提示。
- [ ] **花名册同步（`/domain/roster-sync`）**：页面加载正常，能执行 Dry-run 预览且无服务端报错。
- [ ] **成绩汇总导出（`/domain/grade-export`）**：能列出当前团队作业与比赛，导出 CSV 带 UTF-8 BOM（Excel 打开无乱码）。
- [ ] **团队创建向导（`/team/create`）**：页面入口与表单渲染正常。
- [ ] **题单转比赛/作业（`/domain/training-to-contest`）**：页面入口、题单列表与表单渲染正常。
- [ ] **判题链路**：必要时（尤其涉及判题或升级时）提交 1 次 `A + B Problem` 确认正常返回 `AC`。

---

## 6. 失败自动回滚与人工紧急回滚

### 6.1 回滚触发阈值

出现以下任一情况且短时间无法定位时，立即回滚：
- 发布后 `health-check.sh` 连续失败（默认自动回滚至 `PREV_SHA`）。
- 出现影响全站登录、提交、判题或 `CsrfTokenError` 的阻断性异常。
- `sitoj-tools` 任意核心路由出现 500 报错或数据写入异常。

### 6.2 目标指标

- **RTO（恢复时间目标）**：代码与插件回滚 ≤ **3 分钟**（基于 Git 切换 + 重启 + 探活）。
- **RPO（数据恢复点目标）**：发布前均强制执行 `pre-release` 全量备份；日常自动备份每日一次（RPO ≤ 24h）。

### 6.3 人工一键回滚命令

```bash
# 回滚至上一次成功发布前记录的 PREV_SHA
bash scripts/rollback-sitoj.sh

# 先演练查看回滚目标
bash scripts/rollback-sitoj.sh --dry-run

# 回滚至指定标签或提交 SHA
bash scripts/rollback-sitoj.sh --to v0.1.0

# 若同时需要恢复发布前备份的 addon.json
bash scripts/rollback-sitoj.sh --restore-addon
```

回滚完成后，须核对 `health-check.sh` 全部 PASS，并在团队记录中补齐故障原因、影响时长与改进措施。

---

## 7. 备份与定期无损恢复演练

- **日常备份**：通过 `cron` 每日凌晨 `03:30` 运行 [scripts/backup-hydro.sh](../scripts/backup-hydro.sh)，自动执行 `flock` 加锁、磁盘空间预检、`.tmp` 原子写入、`gzip -t`/`tar -tzf` 校验、SHA-256 清单生成与「超过 7 天且最少保留 3 份」清理。
- **赛前与发布前备份**：
  ```bash
  bash scripts/backup-hydro.sh --label pre-contest
  ```
- **月度与赛前无损恢复演练（不覆盖生产库）**：
  ```bash
  bash scripts/restore-hydro.sh --drill
  ```
  该命令会自动校验 SHA-256 与归档完整性，恢复至独立临时库 `sitoj_restore_drill_*` 统计 `domain`/`user`/`document` 集合文档数，并将文件包解压到临时目录核验文件数量，结束后自动清理。
- **异地冷备**：每周及重要比赛 T-1 天通过 Tailscale（`100.113.127.11`）使用 `scp` / `rsync` 将最新备份归档与 `SHA256SUMS-*.txt` 拉取到管理员本地电脑或移动硬盘。
- **高危生产覆盖恢复**（必须先停服并二次确认）：
  ```bash
  bash scripts/restore-hydro.sh --production --confirm-restore \
    --mongo-archive /var/backups/sitoj/mongo-YYYYMMDD-HHMMSS.archive.gz
  ```

---

## 8. 自动化质量门禁说明

每次推送 `main` 或发起 Pull Request 时，GitHub Actions（[`.github/workflows/ci.yml`](../.github/workflows/ci.yml)）会自动执行：
1. `node scripts/verify-release.mjs`（Node 版本、LF 换行检查、`node --check`、`bash -n`、插件清单规范、校徽资源缓存版本号一致性、Nginx/Systemd 模板关键项防回归、Git 安全卫生、全量单元测试）。
2. `shellcheck -S warning scripts/*.sh`（Shell 静态安全与常见陷阱检查）。

也可在服务器单独校验 `addon.json` 加载顺序（`@hydrooj/ui-default` 必须位于 `sitoj-theme` 之前）：

```bash
node scripts/verify-release.mjs --check-addon /root/.hydro/addon.json
```
