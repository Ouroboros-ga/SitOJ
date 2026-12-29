# SitOJ 开发文档与本地联调指南

> 本文档面向 SitOJ 的开发者、插件维护者与部署运维人员，记录项目架构约定、当前网络拓扑（Tailscale + 校内路由内网端口映射）、本地开发测试流程及服务器联调排障方法。  
> 产品与工程基线请参阅：[00 - SitOJ v1 规格说明书](./00-spec.md) 与 [02 - 校内训练与校内赛落地方案](./02-solution.md)。

---

## 1. 文档定位与项目原则

- **单平台不分叉**：SitOJ 以成熟开源系统 **HydroOJ** 为技术底座，**不 fork 上游源码**、**不自研判题沙箱**、**不引入 DOMjudge**。
- **仓库职责边界**：本仓库仅管理架构与运维文档（`docs/`）、部署模板（`deploy/`）、自动化运维脚本（`scripts/`）以及 HydroOJ 原生后台插件（`src/`）与测试（`tests/`）。
- **向后兼容原则**：所有用户与教务数据约定需满足 [04 - 统一身份认证预留接入契约](./04-auth-cas-contract.md)（以 `studentId` 作为学号主关联键）。

---

## 2. 当前网络拓扑与环境入口

当前 SitOJ 运行在单台校内 NAT 服务器上，通过 **校内路由器端口映射** 向校内提供访问，同时通过 **Tailscale** 为开发和运维提供稳定的带外管理通道：

| 通道用途 | 访问地址 | 流量路径 | 适用人员 |
| --- | --- | --- | --- |
| **校内用户 / 考场访问入口** | `http://10.12.0.194:23333/` | 校内用户 → 校内路由 NAT 端口映射（`:23333`）→ 服务器 Nginx `:80` → `127.0.0.1:8888`（HydroOJ Web） | 学生、教师、参赛队伍、现场志愿者 |
| **开发 / 运维管理入口** | `100.113.127.11` | 本机 Tailscale → 服务器 `100.113.127.11`（仅用于 SSH / SCP / SFTP / 排障；链路上行较慢，避免走该通道做重型网页浏览） | 开发者、系统管理员 |
| **内部回环服务** | `127.0.0.1:8888` / `127.0.0.1:27017` | 仅本机回环监听，不直接暴露给校内局域网或 Tailscale | 本机 Nginx / HydroOJ / MongoDB |

```mermaid
flowchart LR
    U["校内师生 / 考场选手"] -->|"HTTP http://10.12.0.194:23333/"| R["校内路由器内网端口映射"]
    R -->|"转发至服务器 :80"| N["Nginx 反向代理"]
    D["开发与运维本机"] -->|"Tailscale 100.113.127.11 (SSH / SCP)"| S["SitOJ 校内 Ubuntu 服务器"]
    N -->|"HTTP / WebSocket (Host: $http_host)"| W["HydroOJ Web + sitoj-tools (:8888)"]
    W -->|"本机回环 (:27017)"| DB[("MongoDB")]
    W <-->|"任务队列 / 结果回传"| J["hydrojudge + go-judge (systemd 限额)"]
```

### 非标准端口与 NAT 映射开发注意事项

1. **必须透传含端口的 `Host` 头（防 `CsrfTokenError`）**：
   - 由于校内映射入口使用了非标准端口 `:23333`，若 Nginx 使用默认 `$host`（会剥离端口号），会导致 HydroOJ 校验来源与请求 Host 不一致从而抛出 `CsrfTokenError`，或登录重定向丢失 `:23333`。
   - 当前模板 [deploy/nginx/sitoj.conf.example](../deploy/nginx/sitoj.conf.example) 已修复为：
     ```nginx
     proxy_set_header Host              $http_host;
     proxy_set_header X-Forwarded-Host  $http_host;
     ```
   - 任何后续修改 Nginx 配置或接入新代理层时，都必须确保保留原始 `Host` 中的 `:23333` 端口。
2. **必须保留 WebSocket 与大文件上传配置**：
   - 保持 `proxy_http_version 1.1`、`Upgrade $http_upgrade` 与 `Connection $connection_upgrade`，否则提交代码后的实时评测进度无法推送。
   - 保持 `client_max_body_size 256m`（与 `proxy_read_timeout 300s`），保障测试数据包与 Polygon 题包顺利上传。
3. **赛时 IP 白名单的 SNAT 核验**：
   - 若计划在现场赛开启 [sitoj.conf.example](../deploy/nginx/sitoj.conf.example) 中的 `allow / deny` 机房网段白名单，务必先查看服务器 Nginx 访问日志中的 `$remote_addr`：确认经 `10.12.0.194:23333` 转发后看到的是机房客户端真实 IP 还是校内路由器网关 IP，避免误拦截全部校内请求。

---

## 3. 代码仓库结构与插件架构

### 3.1 目录职责

| 路径 | 职责说明 |
| --- | --- |
| [docs/](../docs/) | 产品规格、调研报告、落地方案、比赛运维清单、CAS 契约、开发文档、上线计划与发布规范 |
| [deploy/sitoj-release.env.example](../deploy/sitoj-release.env.example) | 发布、探活与备份脚本的环境变量配置模板 |
| [deploy/nginx/sitoj.conf.example](../deploy/nginx/sitoj.conf.example) | Nginx HTTP/HTTPS 反向代理配置模板（含 `:23333` 端口保留、安全响应头与机房白名单注释） |
| [deploy/systemd/hydrojudge-limit.conf.example](../deploy/systemd/hydrojudge-limit.conf.example) | 同机部署下判题服务的 `systemd` CPU / 内存 / 进程数 / IO 硬限额 drop-in 模板 |
| [scripts/verify-release.mjs](../scripts/verify-release.mjs) | 统一发布前质量门禁（LF 换行、语法校验、插件清单、资源版本、模板防回归、全量单测） |
| [scripts/deploy-sitoj.sh](../scripts/deploy-sitoj.sh) | 标准化发布、赛前变更冻结锁与失败自动回滚脚本 |
| [scripts/rollback-sitoj.sh](../scripts/rollback-sitoj.sh) | 一键紧急回滚脚本 |
| [scripts/health-check.sh](../scripts/health-check.sh) | 上线后自动化健康探活与基础安全检查脚本 |
| [scripts/backup-hydro.sh](../scripts/backup-hydro.sh) | MongoDB 与 Hydro 文件目录每日备份（带原子写入、校验和与安全保留策略） |
| [scripts/restore-hydro.sh](../scripts/restore-hydro.sh) | 备份无损恢复演练与正式恢复脚本 |
| [src/sitoj-theme/](../src/sitoj-theme/README.md) | 服务器端 HydroOJ 校徽品牌与主题样式插件（`public/` 静态资源覆盖 + `frontend/` 全站 `#3A4998` 主题注入） |
| [src/sitoj-tools/](../src/sitoj-tools/README.md) | 服务器端 HydroOJ 原生后台教务插件（花名册同步 + 课程总成绩汇总） |
| [tests/](../tests/) | 基于 Node.js 原生测试运行器的单元测试与 TS 路径解析钩子 |

### 3.2 `src/sitoj-theme/` 品牌与主题机制

- **静态资源覆盖（`public/`）**：提供透明底多尺寸绍兴理工学院校徽（`sitoj-logo.png`、默认顶栏覆盖路径 `components/navigation/nav-logo-small_dark.png`）及全套 `favicon-*.png` / `favicon.ico` / `apple-touch-icon-180x180.png` / `android-chrome-192x192.png`。在 `addon.json` 中置于 `@hydrooj/ui-default` 之后即可零配置接管顶栏 Logo 与标签页图标。
- **前端样式与品牌注入（`frontend/`）**：[stylesheet.ts](../src/sitoj-theme/lib/stylesheet.ts) 在启动时按顺序合并主题样式，在完整页面的 `<head>` 中引入带内容版本号的样式表，确保首次绘制前生效。新增样式表请更新该文件的列表，避免在页面脚本中重复导入。[sitoj-theme.css](../src/sitoj-theme/frontend/sitoj-theme.css) 定义校徽主题蓝 `#3A4998`、暗色模式和强制颜色模式适配。[sitoj-theme.page.ts](../src/sitoj-theme/frontend/sitoj-theme.page.ts) 负责品牌名称、`theme-color` 和页面交互。

### 3.3 `src/sitoj-tools/` 分层设计

`sitoj-tools`（`version: 0.1.0`，`peerDependencies: hydrooj >= 5.0.0`）采用「纯业务逻辑层 + Hydro 接入层 + 视图文案层」分离设计：

- **业务纯逻辑层（无 `hydrooj` 运行时依赖，可本地独立单测）**
  - [csv.ts](../src/sitoj-tools/lib/csv.ts)：RFC-4180 CSV 解析（自动去除 UTF-8 BOM、兼容 CRLF/LF、自动识别无逗号的 Excel 制表符粘贴）与带 `\uFEFF` BOM 的 CSV 序列化。
  - [roster.ts](../src/sitoj-tools/lib/roster.ts)：花名册解析（`parseRosterCsv`）、Dry-run 执行规划（`planRosterSync`）与写库执行（`executeRosterSync`），通过 `RosterStore` 接口与数据库实现解耦。
  - [grade.ts](../src/sitoj-tools/lib/grade.ts)：按赛制提取单场成绩（`homework` 取 `penaltyScore` 优先，`acm` 取 `accept`，`oi`/`ioi`/`strictioi`/`ledo` 取 `score`）并完成加权汇总与按学号排序（`aggregateCourseGrades`）。
- **Hydro 接入层**
  - [index.ts](../src/sitoj-tools/index.ts)：实现 `createHydroRosterStore()` 桥接 `UserModel` / `DomainModel`，定义 `RosterSyncHandler`（`/domain/roster-sync`）、`GradeExportHandler`（`/domain/grade-export`）、`TeamWizardHandler`（`/team/create`）与 `TrainingBridgeHandler`（`/domain/training-to-contest`），通过 `ctx.injectUI('DomainManage', ...)` 挂载到团队管理侧边栏 `SitOJ Tools`。
- **视图与多语言层**
  - 模板：[sitoj_roster_sync.html](../src/sitoj-tools/templates/sitoj_roster_sync.html)、[sitoj_grade_export.html](../src/sitoj-tools/templates/sitoj_grade_export.html)（继承 `domain_base.html`）。
  - 语言包：[zh.yaml](../src/sitoj-tools/locales/zh.yaml)、[en.yaml](../src/sitoj-tools/locales/en.yaml)。

---

## 4. 本地开发与单元测试

### 4.1 前置环境

- **Node.js >= 22**（利用原生 TypeScript 类型剥离运行 `.ts` 测试，无需安装 `node_modules` 或构建工具）。
- **Git**（使用约定式提交规范）。

### 4.2 运行单元测试与发布前门禁

在仓库根目录执行（Windows PowerShell 与 Linux/macOS Bash 通用）：

```bash
node scripts/verify-release.mjs
```

该命令会自动发现并运行 `tests/` 下的全部 `*.test.ts` 测试文件，同时校验脚本 LF 换行、语法、插件清单、静态资源缓存版本号与 Nginx/Systemd 模板防回归。若只需运行单测，也可直接执行：

```bash
node --import ./tests/ts-resolve-hook.mjs --test tests/sitoj-tools/*.test.ts tests/sitoj-theme/*.test.ts tests/release/*.test.ts
```

- **关于 `tests/ts-resolve-hook.mjs`**：[ts-resolve-hook.mjs](../tests/ts-resolve-hook.mjs) 为测试注入了 ESM 路径解析钩子，使 `lib/*.ts` 中的无扩展名相对导入（如 `import { parseCsv } from './csv'`）能在 Node.js 22 中直接解析。
- **关于 `MODULE_TYPELESS_PACKAGE_JSON` 警告**：运行测试时 Node.js 会输出关于未显式指定 `"type": "module"` 的性能提示，属于正常现象。**请勿在未经过实机 HydroOJ 加载验证前擅自向 `src/sitoj-tools/package.json` 添加 `"type": "module"`**，以免影响 HydroOJ 运行时插件加载器的模块格式兼容性。

### 4.3 插件开发规范

1. **纯逻辑下沉**：所有新算法、数据清洗、格式化与汇总规则均先写入 `src/sitoj-tools/lib/` 并补充对应 `tests/sitoj-tools/*.test.ts` 单元测试，`index.ts` 仅保留 Hydro `Handler`、路由与 Model 粘合代码。
2. **严格权限分级**：
   - 仅把已有用户加入当前域、修改域内 `displayName` 或分组：校验 `PERM.PERM_EDIT_DOMAIN`。
   - 涉及全站新建用户账号：在预览与执行阶段必须强制校验 `PRIV.PRIV_EDIT_SYSTEM`，未具备该权限时必须明确拦截。
3. **Excel 兼容**：所有面向教师/管理员下载的 CSV（含成绩单与初始密码回执）均须调用 `serializeCsv` 自动附带 UTF-8 BOM（`\uFEFF`）。

---

## 5. 服务器联调、发布与排障速查

### 5.1 标准化发布与联调

完整正式发布、变更冻结与回滚规范见 [08 - SitOJ 服务正式发布、监控与回滚运维规范](./08-release-process.md)。常用命令如下：

1. **本地门禁校验**：`node scripts/verify-release.mjs --strict-git`
2. **远程发布（推荐，开发机经 Tailscale `100.113.127.11` 触发）**：
   ```bash
   bash scripts/deploy-sitoj.sh --remote --dry-run
   bash scripts/deploy-sitoj.sh --remote
   ```
3. **检查服务与插件配置**：
   - 脚本自动通过 `node scripts/verify-release.mjs --check-addon /root/.hydro/addon.json` 校验 `/opt/sitoj/src/sitoj-theme` 位于 `@hydrooj/ui-default` 之后，且已注册 `/opt/sitoj/src/sitoj-tools`。
   - 脚本自动识别 `pm2` 或 `systemd`（也可在 `deploy/sitoj-release.env` 中显式配置 `HYDRO_SERVICE_MANAGER`）完成重启并执行 [scripts/health-check.sh](../scripts/health-check.sh) 探活；探活失败默认自动回滚。
4. **浏览器冒烟验证**：访问 `http://10.12.0.194:23333/`，登录管理员账号核验校徽主题、表单校验与「SitOJ Tools」全部 4 个路由。

### 5.2 Nginx 配置变更流程

修改校内反代配置后（参考 [sitoj.conf.example](../deploy/nginx/sitoj.conf.example)），务必按顺序执行：

```bash
sudo nginx -t
sudo nginx -s reload
```

### 5.3 常见问题排障速查

| 现象 | 常见原因 | 排查与处理方式 |
| --- | --- | --- |
| 登录或提交表单报 `CsrfTokenError` | 经 `:23333` 访问时 Nginx 未保留端口号，或站点配置域名/Origin 不匹配 | 检查 Nginx 中 `Host` 与 `X-Forwarded-Host` 是否均为 `$http_host`；核查表单在当前 Hydro 版本的 CSRF 校验要求 |
| 域管理侧边栏未出现「SitOJ Tools」 | 插件未写入 `addon.json`、未重启 Hydro 服务或当前账号无 `PERM_EDIT_DOMAIN` | 检查 `~/.hydro/addon.json` 路径及 Hydro 启动日志；使用域管理员或超管账号重试 |
| 判题状态一直停在 `Waiting` / 不自动刷新 | Nginx 未配置 WebSocket 升级头，或 `hydrojudge` 服务异常 | 核对 Nginx `Upgrade`/`Connection` 头；登录 `100.113.127.11` 检查判题服务状态与日志 |
| 上传大题包返回 `413 Request Entity Too Large` | Nginx 未生效 `client_max_body_size 256m` | 检查生效中的站点配置文件是否包含 `client_max_body_size 256m;` 并 reload |
| Windows Excel 打开导出的 CSV 中文乱码 | 未使用 `serializeCsv` 或文件缺失 UTF-8 BOM | 确认导出路径统一使用 `lib/csv.ts` 的 `serializeCsv`（头部包含 `\uFEFF`） |
| 高并发评测导致页面卡顿或 MongoDB 掉线 | `systemd` 判题资源限额未生效 | 按 [hydrojudge-limit.conf.example](../deploy/systemd/hydrojudge-limit.conf.example) 配置 drop-in 并用 `systemctl show` 核验生效 |

---

## 6. Git 协作与变更安全守则

- **提交规范**：遵循约定式提交（`feat:`、`fix:`、`docs:`、`test:`、`chore:`、`refactor:`）。
- **敏感信息零入库**：严禁提交真实学生学号/姓名花名册、初始密码回执、数据库密码、SSH 私钥、Tailscale 密钥及 `.tar.gz`/`.archive.gz` 备份包。
- **变更保护期**：每次升级 HydroOJ 或修改生产 Nginx/插件前，先在服务器运行 [scripts/backup-hydro.sh](../scripts/backup-hydro.sh)；正式校内赛开赛前 **48 小时** 冻结所有代码与系统配置变更。
