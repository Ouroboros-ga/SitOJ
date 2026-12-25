import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
    checkConfigTemplates,
    discoverTestFiles,
    extractAssetVersions,
    findCrlfFiles,
    validateAddonConfig,
    validatePluginManifest,
} from '../../scripts/verify-release.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

function detectUsableBash(): string | null {
    const candidates = process.platform === 'win32'
        ? ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe', 'bash']
        : ['bash'];
    for (const candidate of candidates) {
        if (candidate.includes('\\') && !existsSync(candidate)) continue;
        const probe = spawnSync(candidate, ['--version'], {
            encoding: 'utf-8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        if (probe.status === 0 && /GNU bash/i.test(`${probe.stdout}${probe.stderr}`)) {
            return candidate;
        }
    }
    return null;
}

test('validateAddonConfig accepts valid load order and rejects misordered or missing entries', () => {
    const valid = validateAddonConfig([
        '@hydrooj/ui-default',
        '/opt/sitoj/src/sitoj-theme',
        '/opt/sitoj/src/sitoj-tools',
    ]);
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.errors, []);

    const misordered = validateAddonConfig(JSON.stringify([
        '/opt/sitoj/src/sitoj-theme',
        '@hydrooj/ui-default',
        '/opt/sitoj/src/sitoj-tools',
    ]));
    assert.equal(misordered.ok, false);
    assert.ok(misordered.errors.some((e: string) => e.includes('顺序错误')));

    const missing = validateAddonConfig(['@hydrooj/ui-default', '/opt/sitoj/src/sitoj-theme']);
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some((e: string) => e.includes('sitoj-tools')));

    const duplicated = validateAddonConfig([
        '@hydrooj/ui-default',
        '/opt/sitoj/src/sitoj-theme',
        '/opt/sitoj/src/sitoj-theme',
        '/opt/sitoj/src/sitoj-tools',
    ]);
    assert.equal(duplicated.ok, false);
    assert.ok(duplicated.errors.some((e: string) => e.includes('重复')));

    const invalidType = validateAddonConfig('{"not":"array"}');
    assert.equal(invalidType.ok, false);
});

test('extractAssetVersions verifies matching and mismatched logo cache-busting versions', () => {
    const themeSrc = "const SITOJ_ASSET_VERSION = '20261218';";
    const initOk = "const LOGO_URL = '/sitoj-logo.png?v=20261218';";
    const initBad = "const LOGO_URL = '/sitoj-logo.png?v=20260101';";

    const ok = extractAssetVersions(themeSrc, initOk);
    assert.equal(ok.matched, true);
    assert.equal(ok.themeVersion, '20261218');
    assert.equal(ok.initVersion, '20261218');

    const bad = extractAssetVersions(themeSrc, initBad);
    assert.equal(bad.matched, false);
});

test('validatePluginManifest rejects type=module and missing main entry', () => {
    const themeDir = resolve(repoRoot, 'src/sitoj-theme');
    const validPkg = JSON.parse(readFileSync(join(themeDir, 'package.json'), 'utf-8'));
    assert.equal(validatePluginManifest(validPkg, themeDir).ok, true);

    const badModuleType = validatePluginManifest({ ...validPkg, type: 'module' }, themeDir);
    assert.equal(badModuleType.ok, false);
    assert.ok(badModuleType.errors.some((e: string) => e.includes('type')));

    const missingMain = validatePluginManifest({ ...validPkg, main: 'nonexistent.ts' }, themeDir);
    assert.equal(missingMain.ok, false);
    assert.ok(missingMain.errors.some((e: string) => e.includes('main')));
});

test('checkConfigTemplates validates required nginx and systemd hardening directives', () => {
    const nginxConf = readFileSync(resolve(repoRoot, 'deploy/nginx/sitoj.conf.example'), 'utf-8');
    const systemdConf = readFileSync(resolve(repoRoot, 'deploy/systemd/hydrojudge-limit.conf.example'), 'utf-8');
    assert.equal(checkConfigTemplates(nginxConf, systemdConf).ok, true);

    const brokenNginx = nginxConf.replace(/proxy_set_header\s+Host\s+\$http_host\s*;/, 'proxy_set_header Host $host;');
    const res1 = checkConfigTemplates(brokenNginx, systemdConf);
    assert.equal(res1.ok, false);
    assert.ok(res1.errors.some((e: string) => e.includes('Host $http_host')));

    const brokenSystemd = systemdConf.replace('MemorySwapMax=0', '# MemorySwapMax=0');
    const res2 = checkConfigTemplates(nginxConf, brokenSystemd);
    assert.equal(res2.ok, false);
    assert.ok(res2.errors.some((e: string) => e.includes('MemorySwapMax=0')));
});

test('all shell scripts and deploy templates use LF line endings', () => {
    const scriptsDir = resolve(repoRoot, 'scripts');
    const shFiles = readdirSync(scriptsDir)
        .filter((f) => f.endsWith('.sh'))
        .map((f) => join(scriptsDir, f));
    const deployFiles = [
        resolve(repoRoot, 'deploy/sitoj-release.env.example'),
        resolve(repoRoot, 'deploy/nginx/sitoj.conf.example'),
        resolve(repoRoot, 'deploy/systemd/hydrojudge-limit.conf.example'),
        resolve(repoRoot, '.github/workflows/ci.yml'),
    ];
    assert.deepEqual(findCrlfFiles([...shFiles, ...deployFiles]), []);
});

test('discoverTestFiles finds tests across sitoj-theme, sitoj-tools, and release', () => {
    const files = discoverTestFiles(resolve(repoRoot, 'tests'));
    assert.ok(files.length >= 9, `预期至少发现 9 个测试文件，实际 ${files.length}`);
    assert.ok(files.some((f: string) => f.endsWith('release-scripts.test.ts')));
});

test('init-sitoj-content.mjs --dry-run exits 0 and prints plan without connecting to MongoDB', () => {
    const res = spawnSync(process.execPath, ['scripts/init-sitoj-content.mjs', '--dry-run'], {
        cwd: repoRoot,
        encoding: 'utf-8',
    });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes('[DRY-RUN]'));
    assert.ok(res.stdout.includes('server.name'));
});

test('all shell scripts pass bash -n syntax check when GNU bash is available', (t) => {
    const bashBin = detectUsableBash();
    if (!bashBin) {
        t.skip('GNU bash unavailable');
        return;
    }
    const scriptsDir = resolve(repoRoot, 'scripts');
    const shFiles = readdirSync(scriptsDir)
        .filter((f) => f.endsWith('.sh'))
        .sort()
        .map((f) => join(scriptsDir, f));
    assert.ok(shFiles.length >= 5, `预期至少有 5 个 shell 脚本，实际 ${shFiles.length}`);

    for (const file of shFiles) {
        const res = spawnSync(bashBin, ['-n', file], { encoding: 'utf-8' });
        assert.equal(res.status, 0, `${file} 语法检查失败: ${res.stderr}`);
    }
});
