# SitOJ

基于单平台 **HydroOJ** 的校内训练与校内赛 Online Judge（OJ）方案及后台教务插件仓库。

## 项目定位

- **单平台架构**：主平台采用成熟开源方案 **HydroOJ**（不自研判题核心，不 fork 上游源码，不引入 DOMjudge），覆盖日常训练、一课一域课程作业及线下 ICPC 现场赛（封榜、气球、网页打印、队长号组队）。
- **单机部署形态**：面向单台校内 NAT 服务器（Ubuntu 裸机部署），通过 `systemd` 限制判题进程资源保障主站稳定，一期采用 Nginx 校内 HTTP 直连并预留 HTTPS / 内网穿透入口。
- **服务器端网页教务插件**：将花名册同步与课程总成绩汇总内嵌为 Hydro 原生后台插件（[src/sitoj-tools/](./src/sitoj-tools/README.md)），管理员在任意电脑浏览器登录即可拖拽 CSV 完成操作，零本地环境依赖。

## 当前环境入口

- **校内访问入口（路由内网映射）**：`http://10.12.0.194:23333/`
- **开发 / 运维管理地址（Tailscale）**：`100.113.127.11`
- 详细网络拓扑、非标准端口反向代理注意事项与本地联调排障指南见 [05 - SitOJ 开发文档与本地联调指南](./docs/05-dev-guide.md)。

## 文档导航

- [00 - SitOJ v1 产品与技术规格说明书（Spec）](./docs/00-spec.md)
- [01 - 现有 OJ 系统调研与选型分析](./docs/01-oj-survey.md)
- [02 - 校内训练与校内赛落地方案](./docs/02-solution.md)
- [03 - 校内赛运维执行清单（Runbook）](./docs/03-contest-runbook.md)
- [04 - 统一身份认证（CAS / OAuth2 / OIDC）预留接入契约](./docs/04-auth-cas-contract.md)
- [05 - SitOJ 开发文档与本地联调指南](./docs/05-dev-guide.md)
- [06 - SitOJ 正式上线可用开发工作内容计划](./docs/06-launch-plan.md)
- [07 - SitOJ 前端渐进式重构架构方案（Arco Design + 洛谷风）](./docs/07-sitoj-ui-refactor-plan.md)

## 后台插件与前端主题

- 校徽品牌与主题插件：[src/sitoj-theme/](./src/sitoj-theme/README.md)（绍兴理工学院校徽图标与 `#3A4998` 主色调主题覆盖）
- 后台教务插件：[src/sitoj-tools/](./src/sitoj-tools/README.md)（路由：`/domain/roster-sync`、`/domain/grade-export`）
- 本地单元测试（需 Node.js >= 22，无第三方依赖）：

```bash
node --import ./tests/ts-resolve-hook.mjs --test tests/sitoj-tools/csv.test.ts tests/sitoj-tools/roster.test.ts tests/sitoj-tools/grade.test.ts tests/sitoj-theme/theme.test.ts tests/sitoj-theme/form-guard.test.ts
```

## 目录约定

| 目录 | 说明 |
| --- | --- |
| `docs/` | 产品规格（Spec）、调研报告、落地方案、赛事运维手册与 CAS 契约 |
| `deploy/` | Nginx 反向代理与 `systemd` 判题资源限额部署配置模板 |
| `src/` | Hydro 原生插件（`sitoj-theme` 校徽与主题、`sitoj-tools` 教务工具、未来 CAS 认证插件） |
| `tests/` | 自动化测试 |
| `scripts/` | 构建、部署与运维脚本（含备份脚本） |

## 开发约定

- 提交信息使用约定式提交（`feat:` / `fix:` / `docs:` / `chore:` 等）。
- 不提交任何密钥、令牌与本地环境文件，参考 `.gitignore`。

## 许可证

待定。
