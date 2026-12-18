import type { Context } from 'hydrooj';

export const name = 'sitoj-theme';

/**
 * 仅声明插件挂载入口；静态校徽资源（public/）与前端样式（frontend/sitoj-theme.page.ts）
 * 由 HydroOJ 与 @hydrooj/ui-default 在启动时自动加载与打包。
 */
export async function apply(_ctx: Context) {}
