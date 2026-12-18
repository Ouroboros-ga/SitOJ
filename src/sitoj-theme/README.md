# sitoj-theme（SitOJ 校徽品牌与主题样式插件）

本插件是面向 HydroOJ 原生前端 `@hydrooj/ui-default` 的无侵入外观与品牌改造插件，提供**绍兴理工学院校徽**全套静态图标，并将整站主色调从 Hydro 默认亮淡蓝色（`#5f9fd6` / `#569ff7`）统一切换为校徽主题蓝 **`#3A4998`**。

---

## 1. 色彩体系（Design Tokens）

| 语义角色 | 亮色模式 | 暗色模式 | 说明 |
| --- | --- | --- | --- |
| **校徽主色（文本 / 链接 / 边框）** | `#3A4998` | `#8FA0F2` | 采样自校徽核心蓝（与纯白背景对比度约 7.93:1） |
| **主色填充（按钮 / 标签 / 激活态）** | `#3A4998` | `#4E60B8` | 搭配 `#FFFFFF` 文字保证高可读性 |
| **主色悬停态** | `#2E3B7E` | `#5F71C9` | 主按钮、导航与链接悬停反馈 |
| **浅色高亮底** | `#EEF1FA` | `rgba(143, 160, 242, 0.14)` | 表格行悬停、菜单与标签页悬停背景 |
| **整站画布底色** | `#F5F7FB` | `#121212` | 柔和冷灰蓝白底衬托白色卡片层次 |

---

## 2. 静态校徽与图标资源（`public/`）

- `public/sitoj-logo.png`（`512×512`，透明底高清校徽主图）
- `public/components/navigation/nav-logo-small_dark.png`（`128×128`，直接覆盖 Hydro 默认顶栏 Logo，无需修改后台设置即可生效）
- `public/android-chrome-192x192.png`（`192×192`）
- `public/apple-touch-icon-180x180.png`（`180×180`）
- `public/favicon-96x96.png`（`96×96`）
- `public/favicon-32x32.png`（`32×32`）
- `public/favicon-16x16.png`（`16×16`）
- `public/favicon.ico`（包含 `16×16` 与 `32×32` 的双尺寸 ICO 图标）

---

## 3. 在服务器上通过 SSH 启用（`100.113.127.11`）

> 请确保 `sitoj-theme` 在 HydroOJ 插件列表中的顺序**位于 `@hydrooj/ui-default` 之后**，以确保 `public/` 同名静态图标可以正确覆盖默认值，且 `frontend/sitoj-theme.page.ts` 样式在构建时被注入。

1. 通过 SSH 登录管理节点 `100.113.127.11`，将本仓库同步至服务器（如 `/opt/sitoj`）：
   ```bash
   cd /opt/sitoj && git pull
   ```
2. 编辑 `~/.hydro/addon.json`（具体路径以服务器实际 Hydro 运行目录为准），确认将 `/opt/sitoj/src/sitoj-theme` 放在 `@hydrooj/ui-default` 之后（可同时保留 `/opt/sitoj/src/sitoj-tools`）。
3. （可选）在 Hydro 后台「系统设置 → `ui-default.nav_logo_dark`」保留默认 `/components/navigation/nav-logo-small_dark.png`（已自动生效）或显式设为 `/sitoj-logo.png` 以获得更高清缩放表现。
4. 重启 Hydro 服务使资源重新打包并刷新静态映射：
   ```bash
   # 请以本机实际服务管理方式为准（pm2 或 systemd）
   pm2 restart hydrooj
   ```
5. 访问 `http://10.12.0.194:23333/` 后执行一次强刷（`Ctrl + F5`），核查顶栏校徽、标签页 Favicon、主按钮及导航激活色均已切换为 `#3A4998`。
