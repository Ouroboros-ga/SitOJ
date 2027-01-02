import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { installStylesheet, themeStyles, withStylesheet } from '../../src/sitoj-theme/lib/stylesheet';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');
const themeDir = resolve(repoRoot, 'src/sitoj-theme');
const publicDir = resolve(themeDir, 'public');

function readPngDimensions(filePath: string): { width: number; height: number } {
    const buf = readFileSync(filePath);
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(buf.length >= 24, `${filePath} 长度不足以包含 PNG IHDR`);
    assert.ok(buf.subarray(0, 8).equals(pngMagic), `${filePath} 不是有效 PNG 文件`);
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR', `${filePath} 缺少 IHDR 块`);
    return {
        width: buf.readUInt32BE(16),
        height: buf.readUInt32BE(20),
    };
}

test('sitoj-theme public emblem and favicon PNG assets have exact dimensions', () => {
    const expectedPngs: Array<[string, number, number]> = [
        ['sitoj-logo.png', 512, 512],
        ['components/navigation/nav-logo-small_dark.png', 128, 128],
        ['android-chrome-192x192.png', 192, 192],
        ['apple-touch-icon-180x180.png', 180, 180],
        ['favicon-96x96.png', 96, 96],
        ['favicon-32x32.png', 32, 32],
        ['favicon-16x16.png', 16, 16],
    ];

    for (const [relPath, expectedW, expectedH] of expectedPngs) {
        const fullPath = resolve(publicDir, relPath);
        assert.ok(existsSync(fullPath), `缺少静态资源 ${relPath}`);
        const { width, height } = readPngDimensions(fullPath);
        assert.equal(width, expectedW, `${relPath} 宽度应为 ${expectedW}`);
        assert.equal(height, expectedH, `${relPath} 高度应为 ${expectedH}`);
    }
});

test('sitoj-theme favicon.ico is a valid multi-size ICO containing 16x16 and 32x32 icons', () => {
    const icoPath = resolve(publicDir, 'favicon.ico');
    assert.ok(existsSync(icoPath), '缺少 favicon.ico');
    const buf = readFileSync(icoPath);
    assert.ok(buf.length >= 38, 'favicon.ico 长度不足');
    assert.equal(buf.readUInt16LE(0), 0, 'ICO reserved 必须为 0');
    assert.equal(buf.readUInt16LE(2), 1, 'ICO type 必须为 1');
    const count = buf.readUInt16LE(4);
    assert.equal(count, 2, 'favicon.ico 应包含 16x16 和 32x32 两张图像');

    const sizes = new Set<number>();
    for (let i = 0; i < count; i++) {
        const base = 6 + i * 16;
        sizes.add(buf.readUInt8(base));
    }
    assert.deepEqual(Array.from(sizes).sort((a, b) => a - b), [16, 32]);
});

test('sitoj-theme CSS overrides default light-blue palette with school emblem blue and accessibility rules', () => {
    const cssPath = resolve(themeDir, 'frontend/sitoj-theme.css');
    const css = readFileSync(cssPath, 'utf-8');

    const requiredSnippets = [
        '#3A4998',
        '#8FA0F2',
        '#4E60B8',
        'accent-color:',
        '@media (forced-colors: active)',
        '.nav__logo',
        '.button:not(.codicon).primary',
        '.typo a',
        '#nprogress .bar',
        '--mantine-primary-color-filled',
    ];
    for (const snippet of requiredSnippets) {
        assert.ok(css.includes(snippet), `sitoj-theme.css 缺少预期规则或色值: ${snippet}`);
    }

    assert.ok(!css.toLowerCase().includes('#5f9fd6'), '样式代码中不得遗留默认淡蓝 #5f9fd6');
    assert.ok(!css.includes('forced-color-adjust: none'), '不得使用 forced-color-adjust: none');
});

test('页面脚本只更新品牌信息和交互，不再重复注入样式', () => {
    const entryPath = resolve(themeDir, 'frontend/sitoj-theme.page.ts');
    const entry = readFileSync(entryPath, 'utf-8');
    assert.doesNotMatch(entry, /import\s+['"][^'"]+\.css['"]/);
    assert.ok(entry.includes('#3A4998'), '入口必须同步设置 #3A4998 theme-color');
    assert.ok(entry.includes('sitoj-logo.png?v='), '入口必须包含带版本号的校徽 URL 破除缓存');
    assert.ok(entry.includes('link[rel*="icon"]'), '入口必须刷新 favicon 缓存');
});

const frontend = resolve(themeDir, 'frontend');
const layout = '<!DOCTYPE html>\n<html lang="zh" data-app="Hydro">\n<head>'
    + '<link rel="stylesheet" href="/theme.css"></head><body><script src="/entry.js"></script></body></html>';

test('首屏在脚本执行前按原顺序加载整套样式，片段保持原样', () => {
    const { css, href } = themeStyles(frontend);
    assert.match(href, /^\/sitoj-theme\.[a-f0-9]{16}\.css$/);
    const sheets = ['sitoj-theme', 'portal', 'workspace', 'frame', 'teaching', 'publish', 'records', 'library', 'secondary'];
    assert.equal(css, sheets.map(name => readFileSync(resolve(frontend, name + '.css'), 'utf8')).join('\n'));
    const html = withStylesheet(layout, href);
    assert.ok(html.includes('href="/theme.css"><link rel="stylesheet" data-sitoj-theme href="' + href + '">\n</head>'));
    assert.equal(withStylesheet(html, href), html);
    for (const fragment of ['<div>题库</div>', layout.replace('data-app="Hydro"', ''), layout.split('</head>')[0]]) {
        assert.equal(withStylesheet(fragment, href), fragment);
    }
});

test('完整页面和错误页加载主题，下载和 JSON 保持原样，只有当前版本可长期缓存', async () => {
    let middleware;
    installStylesheet({
        on() {},
        inject(_, apply) {
            apply({ server: { addServerLayer(name, layer) { middleware = layer; } } });
        },
    } as any, frontend);
    const { css, href } = themeStyles(frontend);
    for (const [type, disposition] of [['text/html', ''], ['text/html', 'attachment'], ['application/json', '']]) {
        const c = { method: 'GET', path: '/p', status: 404, type: '', body: '', response: { get: () => disposition } };
        await middleware(c, async () => { c.type = type; c.body = layout; });
        assert.equal(c.status, 404);
        assert.equal(c.body, type === 'text/html' && !disposition ? withStylesheet(layout, href) : layout);
    }
    for (const path of [href, '/sitoj-theme.0000000000000000.css']) {
        const headers = new Map();
        const c = { method: 'GET', path, set: headers.set.bind(headers), type: '', body: '' };
        await middleware(c, () => assert.fail('主题请求不应执行页面路由'));
        assert.equal(c.type, 'text/css');
        assert.equal(c.body, css);
        assert.equal(headers.get('Cache-Control'), path === href ? 'public, max-age=31536000, immutable' : 'no-store');
    }
});

test('sitoj-theme homepage motto template replaces external hitokoto cleanly', () => {
    const tplPath = resolve(themeDir, 'templates/partials/homepage/hitokoto.html');
    assert.ok(existsSync(tplPath), '缺少 templates/partials/homepage/hitokoto.html');
    const tpl = readFileSync(tplPath, 'utf-8');
    assert.ok(tpl.includes('进德修业'), '校训模板必须包含「进德修业」');
    assert.ok(!tpl.includes('name="hitokoto"'), '校训模板不得保留 name="hitokoto" 以免被外部随机一言脚本覆写');
});

test('自定义收藏与发布预览不触发 Hydro 的全站收藏表单和附件预览', () => {
    const theme = (file: string) => readFileSync(resolve(themeDir, file), 'utf-8');
    const library = theme('templates/sitoj_library.html');
    const publish = theme('templates/sitoj_publish.html');
    assert.doesNotMatch(library, /\sdata-star[\s=>]/);
    assert.doesNotMatch(publish, /\sdata-preview[\s=>]/);
    assert.match(library, /data-sj-star=/);
    assert.match(publish, /data-sj-preview>/);
    assert.ok(theme('frontend/workspace.ts').includes('[data-sj-star]'));
    assert.ok(theme('frontend/publish.ts').includes('[data-sj-preview]'));
});

test('sitoj-theme zh.yaml localizes domain and training terminology to team and problem list', () => {
    const localePath = resolve(themeDir, 'locales/zh.yaml');
    assert.ok(existsSync(localePath), '缺少 src/sitoj-theme/locales/zh.yaml');
    const content = readFileSync(localePath, 'utf-8');
    assert.ok(!content.includes('系统团队'), '不得将 system 主站称作「系统团队」');

    const expectedEntries = [
        'Domain: 团队',
        'My Domains: 我的团队',
        'Create Domain: 创建团队',
        'domain_dashboard: 团队管理',
        'Domain Settings: 团队偏好',
        'setting_domain: 团队设置',
        'Training: 题单',
        'training_main: 题单',
        'training_create: 新建题单',
        'record_main: 提交记录',
        'problem_create: 新建题目',
        'homework_create: 布置作业',
        'contest_scoreboard: 比赛榜',
        'sitoj_sharing: 团队代码共享',
        'Join Domain: 加入团队',
        'Copy Problem: 引入题目到团队',
    ];
    for (const entry of expectedEntries) {
        assert.ok(content.includes(entry), `locales/zh.yaml 缺少预期词条: ${entry}`);
    }
});
