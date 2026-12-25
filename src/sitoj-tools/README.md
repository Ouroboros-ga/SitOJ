# sitoj-tools（HydroOJ 原生后台教务插件）

本插件挂载于 HydroOJ 团队管理侧边栏（`DomainManage` → `SitOJ Tools`），提供四项无需本地环境、纯网页操作且零额外依赖的教务功能：

1. **花名册同步（`/domain/roster-sync`）**
   - 支持拖拽上传 UTF-8 CSV 文件或直接粘贴 CSV / Excel 制表符内容。
   - 强制 **Dry-run 预览**后再确认入库，区分「新建账号并加域」「已有账号直接加域」「权限不足拦截」「格式错误」。
   - 支持一次新建账号后在浏览器下载初始密码回执 CSV。
   - **权限要求**：仅把已有用户加入当前域、分配用户组或设置域内显示名需要 `PERM_EDIT_DOMAIN`；涉及全站新建用户时额外要求系统管理员权限（`PRIV_EDIT_SYSTEM`）。
2. **课程总成绩汇总（`/domain/grade-export`）**
   - 列出当前域全部作业与比赛，支持多选场次、自定义权重系数与按用户组过滤。
   - 按赛制自动提取成绩（作业取 `penaltyScore` 优先，XCPC 取过题数 `accept`，OI/IOI/乐多取 `score`）。
   - 直接下载附带 UTF-8 BOM 的 `.csv` 成绩单，Windows Excel 双击打开不乱码。
3. **团队创建向导（`/team/create`）**
   - 提供课程团队、集训/校赛私有团队与公开团队预设，自动配置权限角色、邀请码与跨团队题目共享策略。
   - **权限要求**：`PRIV_CREATE_DOMAIN`。
4. **题单转比赛 / 作业（`/domain/training-to-contest`）**
   - 从当前团队题单按章节勾选题目，自动处理同团队复用或跨团队引用（预校验源团队 `share` 策略），一键生成比赛或作业。
   - **权限要求**：源团队 `PERM_EDIT_DOMAIN`，目标团队 `PERM_CREATE_CONTEST` 或 `PERM_CREATE_HOMEWORK`（跨团队引入需 `PERM_CREATE_PROBLEM`）。

---

## CSV 格式参考

支持中英文表头（可省略表头按默认 5 列顺序）：

```csv
studentId,name,group,displayName,password
20260001,张三,class1,,
20260002,李四,class1,A12-图灵打字机,init1234
```

- **必填**：`studentId`（学号，1~32 位字母/数字/`_`/`-`/`.`）、`name`（姓名）。
- **可选**：`group`（域内用户组，如 `class1`）、`displayName`（域内显示名，留空取 `name`）、`password`（至少 6 位，留空则采用页面默认密码或自动生成 10 位随机密码）。

---

## 服务器安装与启用（HydroOJ）

具体 addon 管理指令与 `~/.hydro/addon.json` 路径以服务器实际安装的 HydroOJ 版本与官方文档（<https://docs.hydro.ac>）为准。常见接入流程：

1. 将本仓库部署或同步至服务器（如 `/opt/sitoj`）。
2. 通过 Hydro CLI 注册本插件目录绝对路径（例如 `/opt/sitoj/src/sitoj-tools`），或将其写入 `~/.hydro/addon.json` 的插件列表。
3. 重启 `hydrooj` 主服务后，进入任意域 → 左侧或右侧域管理菜单即可看到 **教务工具（SitOJ Tools）** 下的「花名册同步」与「课程总成绩汇总」。

---

## 本地单元测试

在仓库根目录执行（需 Node.js >= 22，无需安装额外 npm 依赖）：

```bash
node --import ./tests/ts-resolve-hook.mjs --test tests/sitoj-tools/*.test.ts
```
