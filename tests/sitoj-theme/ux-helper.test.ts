import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateTrainingDag } from '../../src/sitoj-theme/frontend/form-rules.ts';
import {
    buildPrefillCreateUrl,
    buildTrainingBridgeUrl,
    extractDomainPrefix,
    extractTrainingIdFromPath,
    formatAndValidateDagJson,
    parsePrefillParams,
    suggestTeamId,
    TRAINING_DAG_TEMPLATES,
} from '../../src/sitoj-theme/frontend/ux-helpers-core.ts';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');

test('extractDomainPrefix parses domain routes and system fallback cleanly', () => {
    assert.deepEqual(extractDomainPrefix('/d/c_2026_1/training/abc'), {
        domainId: 'c_2026_1',
        prefix: '/d/c_2026_1',
    });
    assert.deepEqual(extractDomainPrefix('/d/acm_team'), {
        domainId: 'acm_team',
        prefix: '/d/acm_team',
    });
    assert.deepEqual(extractDomainPrefix('/training/abc'), {
        domainId: 'system',
        prefix: '',
    });
    assert.deepEqual(extractDomainPrefix('/'), {
        domainId: 'system',
        prefix: '',
    });
});

test('extractTrainingIdFromPath extracts training IDs and ignores reserved segments', () => {
    assert.equal(extractTrainingIdFromPath('/d/c_2026_1/training/65a1b2c3d4e5f60718293a4b'), '65a1b2c3d4e5f60718293a4b');
    assert.equal(extractTrainingIdFromPath('/training/65a1b2c3d4e5f60718293a4b/edit'), '65a1b2c3d4e5f60718293a4b');
    assert.equal(extractTrainingIdFromPath('/d/c_2026_1/training/create'), null);
    assert.equal(extractTrainingIdFromPath('/training/edit'), null);
    assert.equal(extractTrainingIdFromPath('/d/c_2026_1/training'), null);
    assert.equal(extractTrainingIdFromPath('/d/c_2026_1/contest/123'), null);
});

test('bridge and prefill URL builders/parsers round-trip cleanly', () => {
    assert.equal(
        buildTrainingBridgeUrl('/d/c_2026_1', 'tid123', 'contest'),
        '/d/c_2026_1/domain/training-to-contest?tid=tid123&targetType=contest',
    );
    assert.equal(
        buildTrainingBridgeUrl('', 'tid456', 'homework'),
        '/domain/training-to-contest?tid=tid456&targetType=homework',
    );

    const url = buildPrefillCreateUrl('/d/c_2026_1', 'homework', ['1001', ' 1002 ', '1001', ''], '第一周作业');
    assert.ok(url.startsWith('/d/c_2026_1/homework/create?'));
    const search = url.slice(url.indexOf('?'));
    assert.deepEqual(parsePrefillParams(search), {
        pids: '1001,1002',
        pidCount: 2,
        title: '第一周作业',
    });
    assert.equal(parsePrefillParams(''), null);
    assert.equal(parsePrefillParams('?foo=bar'), null);
});

test('TRAINING_DAG_TEMPLATES and formatAndValidateDagJson pass validateTrainingDag', () => {
    assert.equal(validateTrainingDag(TRAINING_DAG_TEMPLATES.single), null);
    assert.equal(validateTrainingDag(TRAINING_DAG_TEMPLATES.multi), null);

    const ok = formatAndValidateDagJson('[{"_id":1,"title":"入门","requireNids":[],"pids":[1001,1002]}]');
    assert.equal(ok.ok, true);
    if (ok.ok) {
        assert.equal(ok.chapterCount, 1);
        assert.equal(ok.problemCount, 2);
        assert.ok(ok.formatted.includes('\n  {'));
    }

    const bad = formatAndValidateDagJson('{not json');
    assert.equal(bad.ok, false);
});

test('suggestTeamId generates valid Hydro domain IDs and avoids system', () => {
    const idRe = /^[a-zA-Z]\w{3,31}$/;
    const samples = [
        suggestTeamId('2026秋 C语言1班', 2026, 'ab12'),
        suggestTeamId('ACM Training Team 2026', 2026, 'xy99'),
        suggestTeamId('system', 2026, 'k3m4'),
        suggestTeamId('123', 2026, 'p7q8'),
    ];
    for (const id of samples) {
        assert.match(id, idRe, `生成的团队 ID 不合法: ${id}`);
        assert.notEqual(id.toLowerCase(), 'system');
    }
    assert.equal(suggestTeamId('ACM Team', 2026, 'ab12'), 'acm_team_2026_ab12');
});

test('UX helper integration, CSS tokens, and all four sitoj-tools templates meet UI/UX standards', () => {
    const pageEntry = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-theme.page.ts'), 'utf-8');
    const uxSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-ux-helper.ts'), 'utf-8');
    const cssSrc = readFileSync(resolve(repoRoot, 'src/sitoj-theme/frontend/sitoj-theme.css'), 'utf-8');

    assert.ok(pageEntry.includes("import { initSitOjUxHelper } from './sitoj-ux-helper';"));
    assert.ok(pageEntry.includes('initSitOjUxHelper()'));

    assert.ok(!uxSrc.includes("from 'vj/"));
    assert.ok(uxSrc.includes('enhanceDomainCreatePage'));
    assert.ok(!uxSrc.includes('enhanceDomainDashboardPage'), '应移除 domain_dashboard 重复的旧版 4 步引导卡');
    assert.ok(uxSrc.includes('enhanceTrainingDetailPage'));
    assert.ok(uxSrc.includes('enhanceEventCreateOrEditPage'));
    assert.ok(uxSrc.includes('enhanceTrainingEditPage'));

    assert.ok(cssSrc.includes(':has(input:checked)'));
    assert.ok(cssSrc.includes('@supports not selector(:has(*))'));
    assert.ok(cssSrc.includes('.sitoj-preset-card'));
    assert.ok(cssSrc.includes('.sitoj-segmented'));
    assert.ok(cssSrc.includes('.sitoj-dag-helper'));
    assert.ok(!cssSrc.toLowerCase().includes('#5f9fd6'));
    assert.ok(!cssSrc.includes('forced-color-adjust: none'));

    const templateNames = [
        'sitoj_team_wizard.html',
        'sitoj_training_bridge.html',
        'sitoj_roster_sync.html',
        'sitoj_grade_export.html',
    ];
    for (const name of templateNames) {
        const tpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates', name), 'utf-8');
        assert.ok(!tpl.includes('onchange="this.form.submit()"'), `${name} 不应使用 onchange 自动提交`);
        assert.ok(!tpl.includes('#fdf2f2'), `${name} 不应包含硬编码浅色错误背景 #fdf2f2`);
        assert.ok(!tpl.includes('#f1f8e9'), `${name} 不应包含硬编码浅色成功背景 #f1f8e9`);
        assert.ok(!tpl.includes('<script'), `${name} 不应保留内联 ES5 <script>`);
        assert.ok(!tpl.includes('sitoj-btn'), `${name} 应全面迁移至 sj-btn，不得残留旧 sitoj-btn`);
        assert.ok(!tpl.includes('class="section"'), `${name} 应全面迁移至 sj-card，不得残留旧 .section`);
        assert.ok(tpl.includes('data-sj-tool='), `${name} 应通过语义 data-sj-tool 挂载模块化 TS`);
    }

    const wizardTpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates/sitoj_team_wizard.html'), 'utf-8');
    assert.ok(wizardTpl.includes('sitoj-gen-team-id'), '团队向导应包含随机生成建议 ID 按钮');
    assert.ok(wizardTpl.includes('sitoj-copy-share-btn'), '团队向导应包含复制通知文案按钮');
    assert.ok(wizardTpl.includes('sitoj-config-preview'), '团队向导应包含实时配置摘要条');

    const bridgeTpl = readFileSync(resolve(repoRoot, 'src/sitoj-tools/templates/sitoj_training_bridge.html'), 'utf-8');
    assert.ok(bridgeTpl.includes('chapterGroups'), '题单桥接页应支持按章节分组展示');
    assert.ok(bridgeTpl.includes('sitoj-bridge-native-btn'), '题单桥接页应包含进入三步发布向导按钮');
    assert.ok(bridgeTpl.includes('type="datetime-local"'), '题单桥接页应使用 datetime-local 选择器');
    assert.ok(!bridgeTpl.includes('placeholder="YYYY-MM-DD"'), '题单桥接页不得再要求手填 YYYY-MM-DD 文本');
});
