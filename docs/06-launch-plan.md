# SitOJ 正式上线可用开发工作内容计划

> 本文档基于 [00 - SitOJ v1 规格说明书（00-spec.md）](./00-spec.md) 与当前系统现状制定，梳理从「基础可访问原型」迈向「校内正式上线可用（Production Ready）」所需完成的全部开发、联调、工程化与运营准备工作。

---

## 1. 当前基线与上线差距评估

### 1.1 已完成基线

- **网络与基础运行环境初通**：HydroOJ 已在单机部署启动，可通过 Tailscale（`100.113.127.11`）进行远程运维，并通过校内路由器内网端口映射入口 `http://10.12.0.194:23333/` 访问。
- **关键代理问题修复**：已完成 Nginx 模板 `Host $http_host` / `X-Forwarded-Host $http_host` 修复（[sitoj.conf.example](../deploy/nginx/sitoj.conf.example)），解决 `:23333` 非标准端口引发的 Hydro `CsrfTokenError`。
- **校徽与前端主题插件就绪**：[src/sitoj-theme/](../src/sitoj-theme/README.md) 已完成绍兴理工学院校徽多尺寸透明图标裁切与 `#3A4998` 主题样式插件开发。
- **教务插件代码与单元测试完成**：[src/sitoj-tools/](../src/sitoj-tools/README.md) 已完成核心逻辑、Hydro 路由适配、HTML 模板与中英文语言包，`tests/sitoj-tools/` 与 `tests/sitoj-theme/` 单元测试全部通过。
- **规范与运行模板就绪**：v1 规格说明书、落地方案、赛事运维手册（Runbook）、CAS 预留契约、`systemd` 限额模板与备份脚本均已归档。

### 1.2 距离正式上线仍缺的核心环节

1. **非标准端口与 NAT 链路未全功能实测**：需系统验证登录态、表单 POST、重定向、WebSocket 实时判题、大题包上传及路由 NAT 下的真实客户端 IP 透传情况。
2. **单机判题资源隔离未压测闭环**：需确认 `systemd` 硬限额已在生产主机真实生效，并通过高并发/恶意死循环压测。
3. **`sitoj-tools` 尚未在生产 Hydro 实例完成实机联调**：当前仅在本地通过 Mock 跑通单元测试，尚未在 `100.113.127.11` 实机挂载验证 Hydro 5.x Model API 兼容性、表单 CSRF 行为与真实 CSV/Excel 导入导出闭环。
4. **发布、备份恢复与监控尚未工程化闭环**：缺少一键发布/校验脚本，且每日备份与异地冷备恢复演练尚未落地验证。
5. **生产域结构、首批题库与模拟现场赛未完成冷启动**：需完成总题库域、课程域、冷启动题库验题与按 Runbook 走通一次完整模拟赛。

---

## 2. 分阶段开发与上线工作计划（M1 ~ M5）

### 阶段 M1（P0，第 1 周前半）：基础环境加固与内网映射全链路验证

| 编号 | 工作内容 | 具体任务与开发/工程动作 | 交付物 / 完成标准（DoD） |
| --- | --- | --- | --- |
| **M1-1** | `:23333` 全链路路由核验 | 经 `http://10.12.0.194:23333/` 实测登录/登出、修改个人资料、提交代码、创建题目与 256MB 题包上传，检查所有跳转 URL 是否保留 `:23333`，WebSocket 实时状态推送是否正常，核对 Hydro 后台 `server.url` 配置。 | 浏览器无 `CsrfTokenError`、无端口丢失跳转、无 WebSocket 断开报错。 |
| **M1-2** | 校内路由 NAT 行为确认 | 从不同校内终端访问 `http://10.12.0.194:23333/`，在服务器核查 Nginx `access.log` 中的 `$remote_addr` 是客户端真实内网 IP 还是路由器 SNAT 网关 IP；据此确定赛时防作弊策略（机房断外网为主，是否叠加 Nginx IP 白名单）。 | 形成明确记录：若存在 SNAT，明确禁用误伤性全局 `deny all` 并修订赛时网络控制方案。 |
| **M1-3** | `systemd` 判题限额与压测 | 通过 `systemctl list-units` 核实本机判题服务名，落地 [hydrojudge-limit.conf.example](../deploy/systemd/hydrojudge-limit.conf.example) 并 `daemon-reload`；用 `systemctl show` 核验参数后，连续提交死循环与高内存程序压测。 | 判题限额生效，压测期间 Web 页面与 MongoDB 响应正常，无整机 OOM 或卡死。 |
| **M1-4** | 站点安全与基础配置收口 | 后台关闭注册邮箱验证（保留自由注册）；核验 MongoDB、判题端与超管账号已使用强凭据；确认 `8888` 与 `27017` 仅监听 `127.0.0.1`、SSH 仅限管理网段/Tailscale；后台配置站名 `SitOJ`、首页公告与页脚，并验证校徽主题插件 `sitoj-theme` 挂载生效。 | 安全核查项全通过，未暴露多余端口；顶栏校徽、Favicon 与 `#3A4998` 主题色生效。 |
| **M1-5** | 6 语言与题型冒烟测试 | 新建 `A + B Problem`，逐一实测 **C / C++17 / C++20 / Java / Python 3 / PyPy 3** 编译评测及 **AC / WA / TLE / MLE / RE / CE** 状态；至少实测 1 道 `testlib.h` SPJ 题与 1 道交互题。 | 6 语言与 6 类状态全部准确，SPJ 与交互题可正常判定。 |

---

### 阶段 M2（P0，第 1 周后半 ~ 第 2 周）：`sitoj-tools` 实机联调、缺陷修复与体验打磨（核心开发工作）

| 编号 | 工作内容 | 具体任务与开发/工程动作 | 交付物 / 完成标准（DoD） |
| --- | --- | --- | --- |
| **M2-1** | 实机挂载与菜单路由验证 | 通过 Tailscale（`100.113.127.11`）SSH 同步仓库并注册 `src/sitoj-theme/`（位于 `@hydrooj/ui-default` 之后）与 `src/sitoj-tools/` 后重启服务；核查启动日志、顶栏校徽与 `#3A4998` 主题打包生效、`/domain/roster-sync` 与 `/domain/grade-export` 路由及 `DomainManage` 侧边栏显示。 | 主题与教务插件均无报错加载，校内打开页面视觉统一且菜单显示正常。 |
| **M2-2** | 表单 POST 与 CSRF 实机兼容修复 | 在 `http://10.12.0.194:23333/` 实测 [sitoj_roster_sync.html](../src/sitoj-tools/templates/sitoj_roster_sync.html) 与 [sitoj_grade_export.html](../src/sitoj-tools/templates/sitoj_grade_export.html) 的 POST 提交流程；若 Hydro 5.x 原生要求隐藏 CSRF 字段或特定请求头，及时修改模板与 Handler 并提交修复。 | 预览、执行同步与导出成绩 POST 均顺利通过安全校验。 |
| **M2-3** | HydroOJ 5.x Model API 运行时兼容联调 | 逐一实测 [index.ts](../src/sitoj-tools/index.ts) 中 `UserModel.getMulti({ studentId })`、`UserModel.getByUname`、`UserModel.create`、`UserModel.setById`、`DomainModel.setUserInDomain`、`UserModel.listGroup`、`UserModel.updateGroup`、`ContestModel.getMulti`、`ContestModel.getMultiStatus`、`UserModel.getList` 及 `this.binary` 在实机版本下的返回结构与字段一致性。 | 修复所有字段缺失、类型不匹配或异步分页限制问题，保证真实入库与导出稳定。 |
| **M2-4** | 权限分级与端到端业务闭环测试 | 1）使用仅含 `PERM_EDIT_DOMAIN` 的教师账号测试：老号加域/改名成功，含新学号时被正确拦截。<br>2）使用含 `PRIV_EDIT_SYSTEM` 的超管账号测试：批量导入 100~300 人，验证 Dry-run 预览分类、新建账号以学号+初始密码登录、初始密码 CSV 在 Windows Excel 无乱码。<br>3）验证比赛域设置 `座位号-队名` 不影响队长在其他课程域的真实姓名。<br>4）在含作业与比赛的域勾选多场设置权重，验证总分与按组过滤结果在 Excel 中完全准确。 | 所有端到端业务用例在实机浏览器通过，无数据错乱或乱码。 |
| **M2-5** | 易用性迭代与边界测试补充 | 结合实机测试反馈，评估补充以下小迭代：页面提供「下载标准花名册 CSV 示例」按钮、表单提交时增加防重复提交状态提示；将实机联调暴露出的边界问题（如超长字段、特殊字符组名、重名、空成绩）补充至 `tests/sitoj-tools/` 单元测试。 | 本地单元测试持续全绿且覆盖实机发现的边界用例。 |

---

### 阶段 M3（P1，第 2 周）：工程化部署、备份容灾与基础监控

| 编号 | 工作内容 | 具体任务与开发/工程动作 | 交付物 / 完成标准（DoD） |
| --- | --- | --- | --- |
| **M3-1** | 标准化发布同步脚本开发 | **脚本与文档已就绪**（待实机首跑）：已落地 [verify-release.mjs](../scripts/verify-release.mjs)、[deploy-sitoj.sh](../scripts/deploy-sitoj.sh)、[rollback-sitoj.sh](../scripts/rollback-sitoj.sh)、[health-check.sh](../scripts/health-check.sh)、[ci.yml](../.github/workflows/ci.yml) 与 [08-release-process.md](./08-release-process.md)。 | 形成可重复执行的标准发布与自动回滚流程，并在 `100.113.127.11` 完成首轮实机演练。 |
| **M3-2** | 自动备份生产化配置 | 核准生产服务器实际 `MONGO_URI`（支持自动读取 `config.json`）与 `HYDRO_FILE_DIR`，部署加固后的 [scripts/backup-hydro.sh](../scripts/backup-hydro.sh)，配置每日凌晨 `03:30` `crontab` 自动运行并保留 7 天（至少 3 份）归档及 SHA-256 校验清单。 | 连续观察备份日志正常生成 `mongo-*.archive.gz`、`files-*.tar.gz` 与 `SHA256SUMS-*.txt`。 |
| **M3-3** | 异地冷备拉取与恢复演练 | 从本机经 `100.113.127.11` 拉取最新备份到本地电脑/移动硬盘；在服务器或隔离环境执行 `scripts/restore-hydro.sh --drill`（[restore-hydro.sh](../scripts/restore-hydro.sh)）完成无损恢复演练，确认数据与测试点可用。 | 确认备份包校验通过且可真实还原，形成恢复耗时记录。 |
| **M3-4** | 轻量监控与磁盘预警 | 结合 [scripts/health-check.sh](../scripts/health-check.sh) 部署站点存活探活、服务进程检查、回环端口安全检查、`systemd` 限额检查及磁盘使用率巡检（确保可用空间 ≥ 30%）。 | 服务异常或磁盘告警可及时通知运维人员。 |

---

### 阶段 M4（P1，第 3 周）：组织域初始化、题库冷启动与全流程演练

| 编号 | 工作内容 | 具体任务与开发/工程动作 | 交付物 / 完成标准（DoD） |
| --- | --- | --- | --- |
| **M4-1** | 初始化标准三层域结构 | 创建公共总题库域 `bank`（仅管理员/教练可见）、首批课程/集训域（如 `c-2026`、`acm-train`）及 1 个演练比赛域；验证课程域通过 `reference` 引用 `bank` 题目后修改总题库同步生效，且各域榜单隔离。 | 域权限与题目引用体系正常运行。 |
| **M4-2** | 首批冷启动题库导入与验题 | 导入基础语法题、经典算法训练题及 SPJ/交互模板题至 `bank`，逐题使用 `std` 验证 `AC`、使用错解验证数据强度。 | 首批训练题包准备就绪，无已知错题或漏数据。 |
| **M4-3** | 旁听生自助链路实测 | 实测「无邮件验证自主注册 → 通过域邀请码自助加入指定课程域并自动归入旁听组」全流程。 | 旁听与低年级学生可自助注册与进域。 |
| **M4-4** | 模拟 ICPC 现场赛全流程演练 | 严格按 [03 - 校内赛运维执行清单](./03-contest-runbook.md) 组织一次小规模模拟赛：花名册同步设置队长 `座位号-队名`、封榜、触发并派发气球、网页提交打印并与物理打印机联调标记“已打印”、赛后导出成绩。 | 赛前/赛中/赛后清单全部演练打通并完成复盘。 |
| **M4-5** | 编写师生一页纸使用手册 | 在 `docs/` 下补充极简《SitOJ 师生使用指引》，覆盖学生注册/加域/提交常见状态解释，以及教师使用花名册同步和成绩导出的操作步骤。 | 师生按文档即可自主上手，无需反复人工答疑。 |

---

### 阶段 M5（P0 门禁，第 3 ~ 4 周）：正式上线评审（Go-Live）与二期演进

#### Go-Live 上线门禁检查表（对照 [00-spec.md](./00-spec.md) 第 9 节）

正式对外宣布开放使用前，须全部满足以下 7 项门禁：

- [ ] **单机部署与资源隔离**：Ubuntu 裸机 Hydro 稳定运行；`systemd` 限额下连续提交死循环/高内存程序时 Web 与 MongoDB 响应正常，未发生整机 OOM。
- [ ] **语言与题型冒烟**：`A + B Problem` 通过 6 种语言及 `AC/WA/TLE/MLE/RE/CE` 全部验证，完成至少 1 道 `testlib` SPJ 题与 1 道交互题验证。
- [ ] **一课一域与引用隔离**：总题库修改可同步至引用课程域，不同课程域作业与榜单完全隔离。
- [ ] **网页端花名册同步**：实机浏览器完成含新/老学生的 CSV Dry-run 预览与提交，新号可登录、老号直接入域分组、比赛域 `座位号-队名` 生效且不污染日常姓名。
- [ ] **网页端成绩汇总导出**：实机多选作业/比赛并设置权重导出 CSV，Windows Excel 直接打开无中文乱码，分数计算与学号匹配准确。
- [ ] **旁听与现场赛演练**：验证免邮件注册+邀请码进域；完整走通 1 次模拟 XCPC 赛（队长号、封榜、气球、网页人工打印）。
- [ ] **备份与冷备演练**：自动每日备份与 7 天清理正常生效，并完成至少 1 次经 Tailscale 拉取冷备与恢复验证。

#### 上线后二期演进路线（不阻塞一期正式上线）

1. **校内正式域名与 HTTPS**：向学校信息中心申请固定校内域名与统一反向代理/HTTPS 证书，替换 `:23333` 临时端口映射并按 [sitoj.conf.example](../deploy/nginx/sitoj.conf.example) 启用 TLS/透传配置。
2. **统一身份认证对接**：校方认证协议与固定回调域名就绪后，依据 [04 - 统一身份认证预留接入契约](./04-auth-cas-contract.md) 在 `src/` 开发 `sitoj-auth-cas` 插件。
3. **持续体验优化**：根据首批课程与校赛师生的实际反馈，持续扩展 `sitoj-tools` 教务辅助功能与题库资产。

---

## 3. 关键风险与缓解预案

| 风险项 | 影响 | 缓解与应急措施 |
| --- | --- | --- |
| **校内路由器 `:23333` 端口映射变动或断连** | 校内用户无法访问 `http://10.12.0.194:23333/` | 通过 Tailscale `100.113.127.11` 保留不依赖校内路由映射的管理员直连排障通道；协调网络负责人固定服务器内网 DHCP 静态保留 IP 与映射端口。 |
| **路由器端口映射引起客户端源 IP SNAT** | 赛时开启 Nginx IP 白名单会误封全部校内终端 | M1-2 阶段实测确认 `$remote_addr`；若存在 SNAT，不启用 Nginx IP 白名单，改由机房物理断外网/考场路由器 ACL 控制访问范围。 |
| **HydroOJ 5.x 版本更新导致插件 Model API 变更** | `sitoj-tools` 同步或成绩汇总报错 | M2-3 实机锁定验证运行版本；升级 Hydro 前先跑备份并在非赛前窗口验证插件兼容性，赛前 48 小时冻结升级。 |
| **100 人同时交题导致单机 CPU/内存飙升** | 主站响应卡顿甚至 MongoDB 被 OOM Killer 终止 | M1-3 强制启用 `systemd` `CPUQuota`、`MemoryMax`、`TasksMax` 与 `Nice=5`，宁可判题短时排队也优先保活 Web 与数据库。 |
| **单台服务器硬盘故障** | 题目数据、提交记录与用户账密丢失 | 每日自动本机备份 + 每周与每次正式比赛前（T-1 天）通过 `100.113.127.11` 手动拉取异地冷备至管理员本机/移动硬盘。 |
