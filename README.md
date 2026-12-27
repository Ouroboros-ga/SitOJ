<p align="center">
  <img src="./src/sitoj-theme/public/sitoj-logo.png" width="88" height="88" alt="绍兴理工学院校徽">
</p>

# SitOJ

SitOJ 是基于 [HydroOJ](https://github.com/hydro-dev/Hydro) 的校内在线评测平台，面向绍兴理工学院的程序设计课程、算法训练和校内竞赛。学生可以在同一页面读题、试运行和提交代码。教师可以从题单选题布置作业，按班级核对提交情况并导出成绩单。

[快速开始](#快速开始) · [校园前端](./src/sitoj-theme/README.md) · [教务工具](./src/sitoj-tools/README.md) · [校内赛手册](./docs/03-contest-runbook.md) · [发布与回滚](./docs/08-release-process.md)

## 仓库提供什么

HydroOJ 负责题库、提交和评测。SitOJ 通过两个插件扩展学生端和教师端，每个课程班或集训组可以使用独立的团队管理成员和题目。

| 组件 | 主要功能 |
| --- | --- |
| [校园前端 `sitoj-theme`](./src/sitoj-theme/) | 个人练习记录、做题工作区、排行榜、教学工作台和团队代码共享 |
| [教务工具 `sitoj-tools`](./src/sitoj-tools/) | 创建团队、同步花名册、将题单转为作业或比赛、按权重汇总成绩 |
| [部署配置](./deploy/) 和[运维脚本](./scripts/) | Ubuntu 单机部署示例、Nginx 反向代理、判题资源限额、发布检查、备份和回滚 |

> [!IMPORTANT]
> **启用校园前端前，请先核对历史代码的可见范围。** 全校公开题库（`system`）的普通练习中，具备相应权限的登录用户可以查看历史提交的文本代码，包括未通过的提交。其他团队默认关闭代码互看。详见[代码共享规则](./src/sitoj-theme/README.md#代码共享规则)。

## 快速开始

### 下载并验证

准备 Git 和 Node.js。仓库的 [CI](./.github/workflows/ci.yml) 使用 Node.js 22，本地也可使用 Node.js 24。以下检查无需启动 HydroOJ 或安装 npm 依赖。

```bash
git clone https://github.com/Ouroboros-ga/SitOJ.git
cd SitOJ
node scripts/verify-release.mjs
```

检查脚本会校验插件清单、脚本和部署配置，并运行 [tests](./tests/) 下的全部单元测试。只做本地开发时可从这里开始。

### 在已有 HydroOJ 实例上启用插件

两个插件均声明依赖 `hydrooj >= 5.0.0`。V1.1 校园前端的开发对照版本为 HydroOJ 5.1.5 和 `@hydrooj/ui-default` 4.59.2。首次搭建主站请参考 [HydroOJ 文档](https://docs.hydro.ac/)。

1. 将仓库放在测试服务器上，确保 HydroOJ 服务账号可以读取。以下假设仓库根目录为 `/opt/sitoj`。
2. 编辑服务账号的插件列表（通常是 `~/.hydro/addon.json`）。保留其他插件，按实际路径合并下面的条目。`@hydrooj/ui-default` 应排在 `sitoj-theme` 前面。

   ```json
   [
     "@hydrooj/ui-default",
     "/opt/sitoj/src/sitoj-theme",
     "/opt/sitoj/src/sitoj-tools"
   ]
   ```

3. 以服务账号在仓库根目录检查插件列表。若配置文件位于其他目录，请替换路径。

   ```bash
   node scripts/verify-release.mjs --check-addon ~/.hydro/addon.json
   ```

4. 重启 HydroOJ 主站并检查启动日志。用有团队管理权限的账号登录，打开教学工作台（`/teaching`），检查成员和成绩入口。

### 试用花名册预览

在测试团队中打开「教务工具 → 花名册」，粘贴以下虚构数据，点击「预览花名册」。

```csv
studentId,name,group,displayName,password
demo001,示例甲,class1,,
demo002,示例乙,class1,A12-示例队,
```

检查页面能否区分新账号、已有账号和权限不足的行。只想验证安装时，停在预览页即可。点击「确认同步」才会写入数据。

## 文档

- **开发与验收** · [联调指南](./docs/05-dev-guide.md) · [全站用语规范](./docs/09-sitoj-language.md) · [V1.1 验收记录](./docs/10-sitoj-local-qa.md)
- **部署与办赛** · [Nginx 示例](./deploy/nginx/sitoj.conf.example) · [判题资源限额](./deploy/systemd/hydrojudge-limit.conf.example) · [发布、监控与回滚](./docs/08-release-process.md) · [校内赛执行清单](./docs/03-contest-runbook.md)
- **设计与规划** · [产品规格](./docs/00-spec.md) · [OJ 选型](./docs/01-oj-survey.md) · [校内训练与竞赛方案](./docs/02-solution.md) · [统一身份认证设计](./docs/04-auth-cas-contract.md) · [上线计划](./docs/06-launch-plan.md)

## 参与贡献

在 [Issues](https://github.com/Ouroboros-ga/SitOJ/issues) 报告问题时，请写明 HydroOJ 版本、账号角色、复现步骤和预期结果。提交 Pull Request 前请运行 `node scripts/verify-release.mjs`。提交时，请说明改动范围和测试结果，提交信息沿用 `feat:`、`fix:`、`docs:` 或 `test:` 等前缀。

请用虚构数据复现问题。不要在代码、日志或截图中上传真实花名册、成绩、密码回执、密钥或数据库备份。

## 许可证

本仓库尚未指定开源许可证。两个插件的 `package.json` 均标注为 `UNLICENSED`。
