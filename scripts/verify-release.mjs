#!/usr/bin/env node
/**
 * SitOJ 统一发布前质量门禁脚本（零外部依赖，兼容 Windows / Linux，需 Node.js >= 22）。
 *
 * 用法：
 *   node scripts/verify-release.mjs
 *   node scripts/verify-release.mjs --skip-tests
 *   node scripts/verify-release.mjs --strict-git
 *   node scripts/verify-release.mjs --check-addon /root/.hydro/addon.json
 *   node scripts/verify-release.mjs --help
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const scriptDir = dirname(scriptPath);
const repoRoot = resolve(scriptDir, '..');

/**
 * 递归发现指定目录下的全部 *.test.ts 文件并按相对路径字典序稳定排序。
 */
export function discoverTestFiles(testsRoot) {
    if (!existsSync(testsRoot)) return [];
    const results = [];
    const walk = (dir) => {
        const entries = readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(fullPath);
            } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
                results.push(fullPath);
            }
        }
    };
    walk(testsRoot);
    return results.sort((a, b) => a.localeCompare(b));
}

/**
 * 校验 Hydro addon.json 配置：
 * - 必须为非空字符串数组且无重复项
 * - 必须包含 @hydrooj/ui-default、sitoj-theme、sitoj-tools
 * - @hydrooj/ui-default 必须位于 sitoj-theme 之前，确保静态资源与 CSS 覆写生效
 */
export function validateAddonConfig(rawJsonOrArray) {
    const errors = [];
    let addons = rawJsonOrArray;

    if (typeof rawJsonOrArray === 'string') {
        try {
            addons = JSON.parse(rawJsonOrArray);
        } catch (err) {
            return { ok: false, errors: [`addon.json 不是合法 JSON: ${err.message}`] };
        }
    }

    if (!Array.isArray(addons) || addons.length === 0) {
        return { ok: false, errors: ['addon.json 必须为非空字符串数组'] };
    }

    const seen = new Set();
    for (let i = 0; i < addons.length; i++) {
        const item = addons[i];
        if (typeof item !== 'string' || item.trim() === '') {
            errors.push(`第 ${i} 项不是非空字符串`);
            continue;
        }
        const normalized = item.trim();
        if (seen.has(normalized)) {
            errors.push(`存在重复插件条目: ${normalized}`);
        }
        seen.add(normalized);
    }

    const uiDefaultIdx = addons.findIndex(
        (x) => typeof x === 'string' && x.trim() === '@hydrooj/ui-default',
    );
    const themeIdx = addons.findIndex(
        (x) => typeof x === 'string' && /(?:^|[/\\])sitoj-theme[/\\]?$/.test(x.trim()),
    );
    const toolsIdx = addons.findIndex(
        (x) => typeof x === 'string' && /(?:^|[/\\])sitoj-tools[/\\]?$/.test(x.trim()),
    );

    if (uiDefaultIdx === -1) {
        errors.push('缺少核心前端插件: @hydrooj/ui-default');
    }
    if (themeIdx === -1) {
        errors.push('缺少品牌主题插件: sitoj-theme');
    }
    if (toolsIdx === -1) {
        errors.push('缺少教务工具插件: sitoj-tools');
    }
    if (uiDefaultIdx !== -1 && themeIdx !== -1 && uiDefaultIdx > themeIdx) {
        errors.push(
            `插件顺序错误：@hydrooj/ui-default (索引 ${uiDefaultIdx}) 必须位于 sitoj-theme (索引 ${themeIdx}) 之前`,
        );
    }

    return { ok: errors.length === 0, errors };
}

/**
 * 校验 sitoj-theme 前端入口与内容初始化脚本中的校徽缓存版本号一致。
 */
export function extractAssetVersions(themeEntrySource, initScriptSource) {
    const themeMatch = String(themeEntrySource).match(
        /SITOJ_ASSET_VERSION\s*=\s*['"]([^'"]+)['"]/,
    );
    const initMatch = String(initScriptSource).match(
        /LOGO_URL\s*=\s*['"][^'"]*\?v=([^'"&]+)['"]/,
    );
    const themeVersion = themeMatch ? themeMatch[1] : null;
    const initVersion = initMatch ? initMatch[1] : null;
    return {
        themeVersion,
        initVersion,
        matched: Boolean(themeVersion && initVersion && themeVersion === initVersion),
    };
}

/**
 * 扫描给定文件列表中包含 CRLF (\r\n) 的文件路径。
 */
export function findCrlfFiles(filePaths) {
    const crlfFiles = [];
    for (const filePath of filePaths) {
        if (!existsSync(filePath)) continue;
        const stat = statSync(filePath);
        if (!stat.isFile()) continue;
        const content = readFileSync(filePath, 'utf-8');
        if (content.includes('\r\n')) {
            crlfFiles.push(filePath);
        }
    }
    return crlfFiles;
}

/**
 * 校验 HydroOJ 插件 package.json 清单完整性与加载器兼容性。
 */
export function validatePluginManifest(pkgJson, pluginDir) {
    const errors = [];
    let pkg = pkgJson;

    if (typeof pkgJson === 'string') {
        try {
            pkg = JSON.parse(pkgJson);
        } catch (err) {
            return { ok: false, errors: [`package.json 不是合法 JSON: ${err.message}`] };
        }
    }

    if (!pkg || typeof pkg !== 'object') {
        return { ok: false, errors: ['package.json 必须为 JSON 对象'] };
    }

    if (typeof pkg.name !== 'string' || pkg.name.trim() === '') {
        errors.push('缺少有效 name 字段');
    }
    if (typeof pkg.version !== 'string' || pkg.version.trim() === '') {
        errors.push('缺少有效 version 字段');
    }
    if (typeof pkg.main !== 'string' || pkg.main.trim() === '') {
        errors.push('缺少有效 main 字段');
    } else if (pluginDir && !existsSync(join(pluginDir, pkg.main))) {
        errors.push(`main 入口文件不存在: ${pkg.main}`);
    }
    if (!pkg.peerDependencies || typeof pkg.peerDependencies.hydrooj !== 'string') {
        errors.push('缺少 peerDependencies.hydrooj 声明');
    }
    if (pkg.type === 'module') {
        errors.push('禁止在 HydroOJ 插件 package.json 中设置 "type": "module"，以免破坏运行时加载器');
    }

    return { ok: errors.length === 0, errors };
}

/**
 * 校验 Nginx 与 systemd 部署模板中的关键安全与稳定性配置防回归。
 */
export function checkConfigTemplates(nginxConf, systemdConf) {
    const errors = [];
    // 剥离以 # 开头的整行注释，避免注释态模板掩盖真实启用配置缺失
    const stripComments = (text) => String(text || '')
        .split(/\r?\n/)
        .filter((line) => !/^\s*#/.test(line))
        .join('\n');
    const nginx = stripComments(nginxConf);
    const systemd = stripComments(systemdConf);

    const nginxChecks = [
        { label: 'Nginx Host $http_host', pattern: /proxy_set_header\s+Host\s+\$http_host\s*;/ },
        { label: 'Nginx X-Forwarded-Host $http_host', pattern: /proxy_set_header\s+X-Forwarded-Host\s+\$http_host\s*;/ },
        { label: 'Nginx client_max_body_size 256m', pattern: /client_max_body_size\s+256m\s*;/ },
        { label: 'Nginx WebSocket Upgrade', pattern: /proxy_set_header\s+Upgrade\s+\$http_upgrade\s*;/ },
        { label: 'Nginx WebSocket Connection', pattern: /proxy_set_header\s+Connection\s+\$connection_upgrade\s*;/ },
        { label: 'Nginx server_tokens off', pattern: /server_tokens\s+off\s*;/ },
    ];
    for (const item of nginxChecks) {
        if (!item.pattern.test(nginx)) {
            errors.push(`缺少关键配置: ${item.label}`);
        }
    }

    const systemdChecks = [
        { label: 'systemd CPUQuota=', pattern: /^CPUQuota=/m },
        { label: 'systemd MemoryHigh=', pattern: /^MemoryHigh=/m },
        { label: 'systemd MemoryMax=', pattern: /^MemoryMax=/m },
        { label: 'systemd MemorySwapMax=0', pattern: /^MemorySwapMax=0\s*$/m },
        { label: 'systemd TasksMax=', pattern: /^TasksMax=/m },
        { label: 'systemd Nice=', pattern: /^Nice=/m },
        { label: 'systemd Restart=on-failure', pattern: /^Restart=on-failure\s*$/m },
    ];
    for (const item of systemdChecks) {
        if (!item.pattern.test(systemd)) {
            errors.push(`缺少关键配置: ${item.label}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

function collectFilesRecursive(dir) {
    if (!existsSync(dir)) return [];
    const results = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectFilesRecursive(fullPath));
        } else if (entry.isFile()) {
            results.push(fullPath);
        }
    }
    return results.sort((a, b) => a.localeCompare(b));
}

function detectUsableBash() {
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

function isSensitiveTrackedFile(filePath) {
    const normalized = filePath.replaceAll('\\', '/');
    const base = normalized.split('/').pop() || '';
    if (normalized === 'deploy/sitoj-release.env') return true;
    if (base === '.env') return true;
    if (base.startsWith('.env.') && base !== '.env.example') return true;
    if (base.endsWith('.pem') || base.endsWith('.key')) return true;
    if (base.endsWith('.archive.gz') || base.endsWith('.tar.gz')) return true;
    return false;
}

function printHelp() {
    console.log(`SitOJ 统一发布前质量门禁脚本

用法:
  node scripts/verify-release.mjs [选项]

选项:
  --skip-tests           跳过单元测试，仅执行静态与配置检查
  --strict-git           严格要求已跟踪文件无未提交修改
  --check-addon <file>   仅校验指定 Hydro addon.json 文件（插件存在与顺序）
  --help, -h             显示帮助信息
`);
}

function runCli(argv) {
    const args = {
        skipTests: false,
        strictGit: false,
        checkAddonFile: '',
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--help' || token === '-h') {
            args.help = true;
        } else if (token === '--skip-tests') {
            args.skipTests = true;
        } else if (token === '--strict-git') {
            args.strictGit = true;
        } else if (token === '--check-addon') {
            const next = argv[++i];
            if (!next) {
                console.error('[FAIL] --check-addon 需要指定文件路径');
                process.exit(1);
            }
            args.checkAddonFile = next;
        } else {
            console.error(`[FAIL] 未知参数: ${token}`);
            printHelp();
            process.exit(1);
        }
    }

    if (args.help) {
        printHelp();
        process.exit(0);
    }

    if (args.checkAddonFile) {
        if (!existsSync(args.checkAddonFile)) {
            console.error(`[FAIL] addon.json 不存在: ${args.checkAddonFile}`);
            process.exit(1);
        }
        const raw = readFileSync(args.checkAddonFile, 'utf-8');
        const res = validateAddonConfig(raw);
        if (!res.ok) {
            console.error(`[FAIL] addon.json 校验失败 (${args.checkAddonFile}):`);
            for (const err of res.errors) console.error(`  - ${err}`);
            process.exit(1);
        }
        console.log(`[PASS] addon.json 校验通过: ${args.checkAddonFile}`);
        process.exit(0);
    }

    const results = [];
    const runCheck = (name, fn) => {
        try {
            const outcome = fn();
            if (outcome && outcome.status === 'warn') {
                console.log(`[WARN] ${name}: ${outcome.message}`);
                results.push({ name, status: 'warn' });
                return;
            }
            console.log(`[PASS] ${name}${outcome?.message ? `: ${outcome.message}` : ''}`);
            results.push({ name, status: 'pass' });
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            console.error(`[FAIL] ${name}: ${message}`);
            results.push({ name, status: 'fail' });
        }
    };

    // 1. Node.js 版本检查
    runCheck('Node.js 版本 (>= 22)', () => {
        const major = Number.parseInt(process.versions.node.split('.')[0], 10);
        if (!Number.isFinite(major) || major < 22) {
            throw new Error(`当前 Node.js 版本为 ${process.versions.node}，要求 >= 22`);
        }
        return { message: `v${process.versions.node}` };
    });

    // 2. LF 换行检查
    const scriptsDir = join(repoRoot, 'scripts');
    const shFiles = readdirSync(scriptsDir)
        .filter((f) => f.endsWith('.sh'))
        .sort()
        .map((f) => join(scriptsDir, f));
    const deployFiles = collectFilesRecursive(join(repoRoot, 'deploy'));
    const workflowFiles = collectFilesRecursive(join(repoRoot, '.github'));

    runCheck('脚本与部署配置纯 LF 换行', () => {
        const targets = [...shFiles, ...deployFiles, ...workflowFiles];
        const bad = findCrlfFiles(targets);
        if (bad.length > 0) {
            const rels = bad.map((p) => relative(repoRoot, p)).join(', ');
            throw new Error(`检测到 CRLF 换行: ${rels}`);
        }
        return { message: `已检查 ${targets.length} 个文件` };
    });

    // 3. MJS 语法检查
    runCheck('ESM 脚本语法检查 (node --check)', () => {
        const mjsFiles = [
            ...readdirSync(scriptsDir)
                .filter((f) => f.endsWith('.mjs'))
                .sort()
                .map((f) => join(scriptsDir, f)),
            join(repoRoot, 'tests/ts-resolve-hook.mjs'),
        ];
        for (const file of mjsFiles) {
            if (!existsSync(file)) continue;
            const res = spawnSync(process.execPath, ['--check', file], {
                encoding: 'utf-8',
            });
            if (res.status !== 0) {
                throw new Error(`${relative(repoRoot, file)}: ${(res.stderr || res.stdout).trim()}`);
            }
        }
        return { message: `已检查 ${mjsFiles.length} 个文件` };
    });

    // 4. Shell 脚本语法检查 (bash -n)
    runCheck('Shell 脚本语法检查 (bash -n)', () => {
        const bashBin = detectUsableBash();
        if (!bashBin) {
            return { status: 'warn', message: '未检测到可用 GNU bash，已跳过 bash -n' };
        }
        for (const file of shFiles) {
            const res = spawnSync(bashBin, ['-n', file], { encoding: 'utf-8' });
            if (res.status !== 0) {
                throw new Error(`${relative(repoRoot, file)}: ${(res.stderr || res.stdout).trim()}`);
            }
        }
        return { message: `已检查 ${shFiles.length} 个脚本 (${bashBin})` };
    });

    // 5. 插件清单校验
    runCheck('Hydro 插件 package.json 清单', () => {
        const plugins = ['src/sitoj-theme', 'src/sitoj-tools'];
        const allErrors = [];
        for (const relDir of plugins) {
            const pluginDir = join(repoRoot, relDir);
            const pkgPath = join(pluginDir, 'package.json');
            if (!existsSync(pkgPath)) {
                allErrors.push(`${relDir}: 缺少 package.json`);
                continue;
            }
            const res = validatePluginManifest(readFileSync(pkgPath, 'utf-8'), pluginDir);
            if (!res.ok) {
                for (const err of res.errors) allErrors.push(`${relDir}: ${err}`);
            }
        }
        if (allErrors.length > 0) {
            throw new Error(allErrors.join('；'));
        }
        return { message: plugins.join(', ') };
    });

    // 6. 校徽资源缓存版本号一致性
    runCheck('静态资源缓存版本号一致性', () => {
        const themeEntry = readFileSync(
            join(repoRoot, 'src/sitoj-theme/frontend/sitoj-theme.page.ts'),
            'utf-8',
        );
        const initScript = readFileSync(
            join(repoRoot, 'scripts/init-sitoj-content.mjs'),
            'utf-8',
        );
        const info = extractAssetVersions(themeEntry, initScript);
        if (!info.matched) {
            throw new Error(
                `版本不一致: sitoj-theme.page.ts=${info.themeVersion ?? '未找到'}, init-sitoj-content.mjs=${info.initVersion ?? '未找到'}`,
            );
        }
        return { message: `v=${info.themeVersion}` };
    });

    // 7. 部署模板关键配置防回归
    runCheck('Nginx 与 systemd 模板防回归', () => {
        const nginxConf = readFileSync(
            join(repoRoot, 'deploy/nginx/sitoj.conf.example'),
            'utf-8',
        );
        const systemdConf = readFileSync(
            join(repoRoot, 'deploy/systemd/hydrojudge-limit.conf.example'),
            'utf-8',
        );
        const res = checkConfigTemplates(nginxConf, systemdConf);
        if (!res.ok) {
            throw new Error(res.errors.join('；'));
        }
        return { message: '全部关键安全与限额项完整' };
    });

    // 8. Git 跟踪文件安全卫生检查
    runCheck('Git 安全卫生检查', () => {
        const ls = spawnSync('git', ['ls-files'], {
            cwd: repoRoot,
            encoding: 'utf-8',
        });
        if (ls.status !== 0) {
            return { status: 'warn', message: '无法执行 git ls-files，已跳过' };
        }
        const tracked = ls.stdout.split(/\r?\n/).filter(Boolean);
        const leaks = tracked.filter(isSensitiveTrackedFile);
        if (leaks.length > 0) {
            throw new Error(`发现不应入库的敏感/备份文件: ${leaks.join(', ')}`);
        }
        if (args.strictGit) {
            const diff = spawnSync('git', ['diff', '--quiet'], { cwd: repoRoot });
            const cached = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: repoRoot });
            if (diff.status !== 0 || cached.status !== 0) {
                throw new Error('--strict-git: 检测到已跟踪文件存在未提交修改');
            }
        }
        return { message: `已扫描 ${tracked.length} 个跟踪文件` };
    });

    // 9. 全量单元测试
    if (!args.skipTests) {
        runCheck('全量单元测试 (node --test)', () => {
            const testFiles = discoverTestFiles(join(repoRoot, 'tests'));
            if (testFiles.length === 0) {
                throw new Error('未在 tests/ 下发现任何 *.test.ts 文件');
            }
            const relTests = testFiles.map((p) => relative(repoRoot, p));
            const res = spawnSync(
                process.execPath,
                ['--import', './tests/ts-resolve-hook.mjs', '--test', ...relTests],
                {
                    cwd: repoRoot,
                    stdio: 'inherit',
                },
            );
            if (res.status !== 0) {
                throw new Error(`单元测试退出码: ${res.status}`);
            }
            // Hydro 的注册器需独立加载 TS，不能与单元测试的 ESM resolve hook 共用进程。
            if (process.env.SITOJ_HYDRO_ACCEPTANCE === '1') {
                const acceptance = spawnSync(process.execPath, [
                    '--test', '--test-timeout=30000', 'tests/blackbox/acceptance.cjs',
                ], { cwd: repoRoot, stdio: 'inherit' });
                if (acceptance.error) throw acceptance.error;
                if (acceptance.status !== 0) throw new Error(`Hydro 黑盒验收退出码: ${acceptance.status}`);
                return { message: `已运行 ${relTests.length} 个单元测试文件及 Hydro 黑盒验收` };
            }
            return { message: `已运行 ${relTests.length} 个测试文件` };
        });
    } else {
        console.log('[SKIP] 全量单元测试 (--skip-tests)');
    }

    const passed = results.filter((r) => r.status === 'pass').length;
    const warned = results.filter((r) => r.status === 'warn').length;
    const failed = results.filter((r) => r.status === 'fail').length;
    console.log(`\n发布门禁汇总: PASS=${passed} WARN=${warned} FAIL=${failed}`);

    if (failed > 0) {
        process.exit(1);
    }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
    runCli(process.argv.slice(2));
}
