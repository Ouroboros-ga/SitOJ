# SitOJ

SitOJ 是基于 **HydroOJ** 的校内在线评测平台。学生在同一处练习、完成作业、参加比赛，教师按团队组织题目、题单、作业和成绩。

## 项目定位

- **单平台架构**：主平台采用成熟开源方案 **HydroOJ**（不自研判题核心，不 fork 上游源码，不引入 DOMjudge），覆盖日常训练、一课一域课程作业及线下 ICPC 现场赛（封榜、气球、网页打印、队长号组队）。
- **单机部署形态**：面向单台校内 NAT 服务器（Ubuntu 裸机部署），通过 `systemd` 限制判题进程资源保障主站稳定，一期采用 Nginx 校内 HTTP 直连并预留 HTTPS / 内网穿透入口。
- [校园前端](./src/sitoj-theme/README.md)提供个人练习记录、做题工作区、排行榜、教学工作台与团队代码共享。全校公开练习的历史文本代码也按共享规则判定，团队默认关闭互看。
- [教务插件](./src/sitoj-tools/README.md)提供创建团队、花名册同步、成绩分析与题单转换。

## 当前环境入口

- **校内访问入口（路由内网映射）**：`http://10.12.0.194:23333/`
- **开发 / 运维管理地址（Tailscale）**：`100.113.127.11`
- 详细网络拓扑、非标准端口反向代理注意事项与本地联调排障指南见 [05 - SitOJ 开发文档与本地联调指南](./docs/05-dev-guide.md)。

## 文档导航

- [SitOJ V1.1 页面、统计与代码共享](./src/sitoj-theme/README.md)
- [09 - 全站用语规范](./docs/09-sitoj-language.md)
- [10 - V1.1 本地联调与验收记录](./docs/10-sitoj-local-qa.md)

- [00 - SitOJ v1 产品与技术规格说明书（Spec）](./docs/00-spec.md)
- [01 - 现有 OJ 系统调研与选型分析](./docs/01-oj-survey.md)
- [02 - 校内训练与校内赛落地方案](./docs/02-solution.md)
- [03 - 校内赛运维执行清单（Runbook）](./docs/03-contest-runbook.md)
- [04 - 统一身份认证（CAS / OAuth2 / OIDC）预留接入契约](./docs/04-auth-cas-contract.md)
- [05 - SitOJ 开发文档与本地联调指南](./docs/05-dev-guide.md)
- [06 - SitOJ 正式上线可用开发工作内容计划](./docs/06-launch-plan.md)
- [07 - 前端早期方案，现行页面以 V1.1 校园前端为准](./docs/07-sitoj-ui-refactor-plan.md)
- [08 - SitOJ 服务正式发布、监控与回滚运维规范](./docs/08-release-process.md)

## 后台插件与前端主题

- 校徽品牌与主题插件：[src/sitoj-theme/](./src/sitoj-theme/README.md)（绍兴理工学院校徽图标与 `#3A4998` 主色调主题覆盖）
- 后台教务插件：[src/sitoj-tools/](./src/sitoj-tools/README.md)（路由：`/domain/roster-sync`、`/domain/grade-export`、`/team/create`、`/domain/training-to-contest`）
- 统一发布前质量门禁与全量单元测试（需 Node.js >= 22，无第三方依赖）：

```bash
node scripts/verify-release.mjs
```

## 目录约定

| 目录 | 说明 |
| --- | --- |
| `docs/` | 产品规格（Spec）、调研报告、落地方案、赛事运维手册与 CAS 契约 |
| `deploy/` | Nginx 反向代理与 `systemd` 判题资源限额部署配置模板 |
| `src/` | Hydro 原生插件（`sitoj-theme` 校徽与主题、`sitoj-tools` 教务工具、未来 CAS 认证插件） |
| `tests/` | 自动化测试 |
| `scripts/` | 发布门禁、自动化发布/回滚、探活、备份恢复与内容初始化脚本 |

## 开发约定

- 提交信息使用约定式提交（`feat:` / `fix:` / `docs:` / `chore:` 等）。
- 不提交任何密钥、令牌与本地环境文件，参考 `.gitignore`。

## 许可证

待定。
