import { authorSession, type authorTarget, configYaml, nextCase } from '../lib/author-core';
import { beginnerDiagnosis } from '../lib/workspace-core';
import { pending, verdict } from '../lib/verdict';
import { element, explain, link, request } from './dom';

export interface Authoring {
    files: string;
    existing: { name: string; size: number }[];
    read: boolean;
    preview: string;
    assign: string;
    entry?: { name: string; lang: string; content: string };
}

const example = {
    title: '区间最小值',
    tag: '数组, 模拟',
    difficulty: '2',
    statement: '## 题目描述\n\n给定一个整数数组，求闭区间 [l, r] 内的最小值。下标从 1 开始。'
        + '\n\n## 输入格式\n\n第一行包含三个整数 n、l、r。第二行包含 n 个整数。'
        + '\n\n## 输出格式\n\n输出一个整数。\n\n## 数据范围\n\n1 ≤ l ≤ r ≤ n ≤ 100000，数组中的整数绝对值不超过 10⁹。',
    sampleIn: '6 2 5\n1 7 3 5 6 2',
    sampleOut: '3',
};
const cpp = `#include <iostream>
#include <algorithm>
int main() {
    int n, l, r, x, answer = 1000000000;
    std::cin >> n >> l >> r;
    for (int i = 1; i <= n; ++i) {
        std::cin >> x;
        if (l <= i && i <= r) answer = std::min(answer, x);
    }
    std::cout << answer << '\\n';
}`;

export function author(data: Authoring) {
    const form = document.querySelector<HTMLFormElement>('.sj-authoring');
    if (!form || form.dataset.ready) return;
    form.dataset.ready = '1';
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const value = (name: string) => field(name)?.value.trim() || '';
    const get = <T extends HTMLElement = HTMLElement>(s: string) => form.querySelector<T>(s)!;
    const button = (s: string) => get<HTMLButtonElement>(s);
    const list = get('[data-cases]');
    const result = get('[data-result]');
    const alert = get('.sj-feedback');
    const dialog = get<HTMLDialogElement>('dialog');
    const verify = button('[data-verify-task]');
    const assign = button('[data-assign-task]');
    const save = button('[data-save-task]');
    const seed = button('[data-example]');
    const showError = (msg = '') => {
        alert.hidden = !msg;
        alert.textContent = msg;
        if (msg) alert.scrollIntoView({ block: 'nearest' });
    };
    const required = (name: string, hint: string) => {
        if (!value(name)) {
            field(name).focus();
            throw new Error(hint);
        }
    };
    const markdown = () => {
        required('statement', '请填写题面。');
        const content = field('statement').value;
        if (!value('sampleIn') && !value('sampleOut')) {
            return content;
        }
        required('sampleIn', '请填写样例输入。');
        required('sampleOut', '请填写样例输出。');
        return [content, '## 样例', '```input1\n' + field('sampleIn').value.trimEnd() + '\n```',
            '```output1\n' + field('sampleOut').value.trimEnd() + '\n```'].join('\n\n');
    };
    const session = authorSession(location.origin, data.files);
    const configName = data.existing.find(f => /^config\.ya?ml$/i.test(f.name))?.name;
    const configValue = () => configYaml(value('ms'), value('mb'), value('comparison'));
    let savedConfig = configName && field('ms') ? configValue() : '';
    const existing = get('[data-existing]');
    const removals = new Set<string>();
    const edits = new Map<string, HTMLTextAreaElement>();
    const names = new Set(data.existing.map(f => f.name));
    const showFiles = (files: Authoring['existing'], local = new Map<string, string>()) => {
        existing.replaceChildren();
        edits.clear();
        removals.clear();
        names.clear();
        for (const { name, size } of files) {
            names.add(name);
            if (!/\.(in|out|ans)$/i.test(name)) {
                existing.append(element('small', name + '　'));
                continue;
            }
            const row = element('details', '');
            row.append(element('summary', name + ' · ' + Math.ceil(size / 1024) + ' KB'));
            const remove = element('button', '移除文件', 'sj-btn');
            remove.type = 'button';
            remove.onclick = () => {
                if (!removals.delete(name)) removals.add(name);
                remove.textContent = removals.has(name) ? '撤销移除' : '移除文件';
                row.querySelector('summary')!.textContent = name + (removals.has(name) ? ' · 待移除' : '');
            };
            row.append(remove);
            const editor = (text: string) => {
                const area = element('textarea', '');
                area.setAttribute('aria-label', name);
                area.rows = 3;
                area.value = text;
                area.spellcheck = false;
                area.oninput = () => edits.set(name, area);
                return area;
            };
            if (local.has(name)) {
                row.open = true;
                row.append(editor(local.get(name)!));
            } else if (data.read && size <= 65536) {
                const edit = element('button', '编辑内容', 'sj-btn');
                edit.type = 'button';
                edit.onclick = async () => {
                    const url = new URL(session.target.files);
                    url.searchParams.set('sjCase', name);
                    try {
                        const file = await request(url.href);
                        if (typeof file.text !== 'string') throw new Error('请使用同名文件替换。');
                        const area = editor(file.text);
                        edit.replaceWith(area);
                        area.focus();
                    } catch { showError('无法读取 ' + name + '，可使用同名文件替换。'); }
                };
                row.append(edit);
            } else row.append(element('small', '请上传同名文件替换。'));
            existing.append(row);
        }
    };
    showFiles(data.existing);
    const addCase = (input = '', output = '') => {
        const group = element('div', '', 'sj-fields');
        const id = nextCase([...names, ...Array.from(list.children, el => el.getAttribute('data-id')!)]);
        group.dataset.id = String(id);
        for (const [i, text] of [input, output].entries()) {
            const label = element('label', id + (i ? '.out · 输出' : '.in · 输入'));
            const area = element('textarea', '');
            area.rows = 2;
            area.value = text;
            area.spellcheck = false;
            label.append(area);
            group.append(label);
        }
        const remove = element('button', '移除', 'sj-btn');
        remove.type = 'button';
        remove.onclick = () => group.remove();
        group.append(remove);
        list.append(group);
    };
    button('[data-add-case]').onclick = () => addCase();
    if (!session.target) addCase();
    if (seed) seed.onclick = () => {
        if ((value('statement') || value('title') || value('reference')
            || list && Array.from(list.querySelectorAll('textarea')).some(a => a.value))
            && !confirm('载入示例会替换已填写的题面、样例和测试数据，继续吗？')) return;
        showError();
        for (const [key, v] of Object.entries(example)) field(key).value = v;
        if (list) {
            list.replaceChildren();
            addCase(example.sampleIn, example.sampleOut);
            addCase('1 1 1\n-8', '-8');
            addCase('5 1 3\n4 2 8 -1 1', '2');
            if (!verify) return;
            const languages = Array.from(get<HTMLSelectElement>('[name=lang]').options);
            const lang = languages.find(o => o.value === 'cc.cc17') || languages.find(o => /C\+\+/i.test(o.text));
            if (lang) {
                field('lang').value = lang.value;
                field('reference').value = cpp;
            } else showError('示例题面已载入，请使用团队允许的语言填写参考程序。');
        }
    };
    button('[data-preview-task]').onclick = async () => {
        showError();
        try {
            const body = new URLSearchParams({ statement: markdown() });
            const { html } = await request(data.preview, { method: 'POST', body }, '题面预览暂时不可用。');
            get('dialog h2').textContent = value('title') || '预览题面';
            get<HTMLIFrameElement>('iframe').srcdoc = html;
            dialog.showModal();
        } catch (err) { showError(explain(err, '题面预览暂时不可用。')); }
    };
    button('[data-close]').onclick = () => dialog.close();
    let busy = false;
    let revision = 0;
    form.addEventListener('input', () => revision++);
    form.addEventListener('click', e => {
        if ((e.target as Element).closest('[data-cases] button,[data-existing] button,[data-add-case],[data-example]')) revision++;
    });
    const post = (url: string, body: FormData | URLSearchParams, hint: string) => {
        body.set('formMode', 'web');
        body.set('sjAuthor', '1');
        return request(url, { method: 'POST', body, headers: { 'X-SitOJ-Author': '1' } }, hint);
    };
    const progress = (msg: string, record = '') => {
        result.hidden = false;
        result.replaceChildren(element('b', msg));
        if (session.target) result.append(link('查看题目', new URL('./', session.target.files).href.replace(/\/$/, '')));
        if (record) result.append(link('提交详情', record));
        result.scrollIntoView({ block: 'nearest' });
    };
    const remember = (target: ReturnType<typeof authorTarget>) => {
        get<HTMLAnchorElement>('[data-advanced]').href = target.edit + '?classic=1';
        form.action = target.edit;
        history.replaceState(null, '', target.edit);
        get('[data-mode]').textContent = '已保存 · 继续编辑当前题目';
        if (seed) seed.hidden = true;
        const config = get<HTMLAnchorElement>('[data-config-link]');
        config.href = target.config;
        config.hidden = false;
    };
    const submit = async (check: boolean, join = false) => {
        if (busy) return;
        showError();
        result.hidden = true;
        busy = true;
        const version = revision;
        const actions = [save, verify, assign].filter(Boolean);
        actions.forEach(b => b.disabled = true);
        try {
            required('title', '请填写题目名称。');
            const pid = value('pid');
            if (pid && !/^(?:\d+|(?:[a-z0-9]{1,10}-)?[a-z][a-z0-9]*)$/i.test(pid)) {
                field('pid').focus();
                throw new Error('请核对题目编号，例如 P1101。');
            }
            const content = markdown();
            if (check) required('reference', '请填写参考程序。');
            const program = new URLSearchParams({ code: field('reference')?.value || '', lang: value('lang') });
            const files = Array.from(field('files').files || []);
            if (files.some(f => !/\.(zip|in|out|ans)$/i.test(f.name) || (/\.zip$/i.test(f.name) && files.length > 1))) {
                throw new Error('请单独选择一个 ZIP，或选择输入和输出文件。');
            }
            const deleted = Array.from(removals);
            // Keep teacher-entered text open across failed verdicts. Auto-open
            // only these files, never an entire archive or other private files.
            const local = new Map<string, string>();
            const addText = (text: string, name: string) => {
                local.set(name, text);
                files.push(new File([text], name));
            };
            for (const [name, area] of edits) {
                if (!removals.has(name)) addText(area.value, name);
            }
            for (const group of list.querySelectorAll<HTMLElement>('[data-id]')) {
                const [input, output] = Array.from(group.querySelectorAll('textarea'));
                if (!input.value && !output.value) continue;
                if (!input.value || !output.value) {
                    (!input.value ? input : output).focus();
                    throw new Error('请补齐测试点 ' + group.dataset.id + ' 的输入和输出。');
                }
                addText(input.value.replace(/\n?$/, '\n'), group.dataset.id + '.in');
                addText(output.value.replace(/\n?$/, '\n'), group.dataset.id + '.out');
            }
            if (new Set(files.map(f => f.name)).size !== files.length || files.some(f => removals.has(f.name))) {
                throw new Error('有同名文件，请只保留一种修改方式。');
            }
            if (check && field('ms') && !files.length && !Array.from(names).some(n => !removals.has(n) && /\.in$/i.test(n))) {
                throw new Error('请添加测试点或上传数据包。');
            }
            const yaml = field('ms') ? configValue() : '';
            if (yaml && yaml !== savedConfig) files.push(new File([yaml], configName || 'config.yaml'));
            if (deleted.length && !confirm('保存后将移除 ' + deleted.length + ' 个文件，继续吗？')) return;
            const entry = { name: 'zh.md', lang: 'zh', ...data.entry, content };
            const body = new URLSearchParams({ pid, title: value('title'), content: JSON.stringify([entry]),
                tag: value('tag'), difficulty: value('difficulty'), hidden: field('hidden').checked ? 'on' : 'off' });
            const target = await session.save(form.action,
                url => post(url, body, '保存失败，请核对题目编号和题面。'),
                async url => (await request(url)).pdoc?.docId, remember);
            for (const [i, file] of files.entries()) {
                progress('题面已保存 · 正在上传 ' + file.name + '（' + (i + 1) + '/' + files.length + '）');
                const upload = new FormData();
                upload.set('operation', 'upload_file');
                upload.set('type', 'testdata');
                upload.set('filename', file.name.replace(/\.zip$/i, '.zip'));
                upload.set('file', file);
                await post(target.files, upload, file.name + ' 上传未完成，请检查文件大小和格式。ZIP 根目录只放输入和输出文件。');
            }
            if (deleted.length) {
                const remove = new URLSearchParams({ operation: 'delete_files', type: 'testdata' });
                deleted.forEach(name => remove.append('files', name));
                await post(target.files, remove, '移除未完成，请核对文件清单后重试。');
            }
            const { pdoc } = await request(target.files);
            savedConfig = yaml;
            if (revision === version) {
                for (const area of existing.querySelectorAll<HTMLTextAreaElement>('details[open] textarea')) {
                    const name = area.getAttribute('aria-label')!;
                    if (!files.some(f => f.name === name || /\.zip$/i.test(f.name))) local.set(name, area.value);
                }
                showFiles(pdoc.data || [], local);
                field('files').value = '';
                list.replaceChildren();
            }
            progress(revision === version ? '已保存题面与测试数据' : '已保存提交时的内容，后续修改请再次保存。');
            if (!check) return;
            if (!pdoc?.config?.count) throw new Error('未找到有效测试点，请核对文件名与评测配置后重试。');
            const sent = await post(target.submit, program, '提交未完成，请检查参考程序和语言。');
            if (!sent.url) throw new Error('请在提交记录中核对评测结果。');
            const record = new URL(sent.url, location.origin);
            if (record.origin !== location.origin) throw new Error('提交详情地址无效。');
            for (let i = 0; i < 60; i++) {
                const { rdoc } = await request(record.href);
                progress('参考程序 · ' + verdict(rdoc.status), record.href);
                if (!pending(rdoc.status)) {
                    if (rdoc.status !== 1) {
                        const failedCaseIndex = (rdoc.testCases || []).findIndex(c => c.status !== 1) + 1;
                        const diag = beginnerDiagnosis(rdoc.status, { compilerTexts: rdoc.compilerTexts, failedCaseIndex });
                        const logs = (rdoc.compilerTexts || []).map(t => typeof t === 'string' ? t : t.message).join('\n');
                        throw new Error([diag.title, diag.hints[0], logs.slice(0, 1500), '修改后可直接再次验证。'].filter(Boolean).join('\n'));
                    }
                    if (revision !== version) showError('验证期间有新修改，请再次保存并验证。');
                    else if (join) {
                        const url = new URL(data.assign, location.origin);
                        url.searchParams.set('sitoj_pids', pdoc.docId);
                        location.assign(url.href);
                    }
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, i < 5 ? 450 : 1000));
            }
            throw new Error('评测尚未结束，可在提交详情中查看进度。');
        } catch (err) {
            if (!result.hidden && !result.querySelector('a + a')) progress('操作未完成 · 已保留填写内容');
            showError(explain(err, '操作未完成，请核对题库与提交记录。'));
        } finally {
            busy = false;
            actions.forEach(b => b.disabled = false);
        }
    };
    form.onsubmit = e => e.preventDefault();
    save.onclick = () => submit(false);
    if (verify) verify.onclick = () => submit(true);
    if (assign) assign.onclick = () => submit(true, true);
}
