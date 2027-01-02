import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Context } from 'hydrooj';

// Preserve cascade order. Hydro normally waits for the async UI runtime to
// execute entry.js before mounting any CSS imported from a page script.
const files = ['sitoj-theme', 'portal', 'workspace', 'frame', 'teaching', 'publish', 'records', 'library', 'secondary'];

export function themeStyles(directory: string) {
    const css = files.map(name => readFileSync(join(directory, name + '.css'), 'utf8')).join('\n');
    const version = createHash('sha256').update(css).digest('hex').slice(0, 16);
    return { css, href: '/sitoj-theme.' + version + '.css' };
}

// Use the existing layout for all full pages (including login and errors).
// Never rewrite fragments, JSON, downloads or user-authored documents.
export function withStylesheet(html: string, href: string) {
    if (!/^\s*<!doctype html>\s*<html\b[^>]*\bdata-app="Hydro"[^>]*>\s*<head>/i.test(html)) return html;
    const end = html.indexOf('</head>');
    if (end === -1 || html.slice(0, end).includes('data-sitoj-theme')) return html;
    return html.slice(0, end) + '<link rel="stylesheet" data-sitoj-theme href="' + href + '">\n' + html.slice(end);
}

export function installStylesheet(ctx: Context, directory: string) {
    let theme = themeStyles(directory);
    ctx.on('app/watch/change', path => {
        if (path.endsWith('.css')) theme = themeStyles(directory);
    });
    ctx.inject(['server'], ({ server }) => {
        server.addServerLayer('sitoj-theme', async (c, next) => {
            if ((c.method === 'GET' || c.method === 'HEAD') && /^\/sitoj-theme\.[a-f0-9]{16}\.css$/.test(c.path)) {
                c.type = 'text/css';
                // Stale pages can still load styles after a rolling update.
                c.set('Cache-Control', c.path === theme.href ? 'public, max-age=31536000, immutable' : 'no-store');
                c.body = theme.css;
                return;
            }
            await next();
            if (c.type !== 'text/html' || typeof c.body !== 'string' || c.response.get('Content-Disposition')) return;
            const html = withStylesheet(c.body, theme.href);
            if (html !== c.body) c.body = html;
        });
    });
}
