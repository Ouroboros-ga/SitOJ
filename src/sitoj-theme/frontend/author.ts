import { pending, verdict } from '../lib/verdict';
import { element, explain, link, request } from './dom';

export interface Authoring {
    editing: boolean;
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

function manualFiles(list: HTMLElement) {
    const files: File[] = [];
    for (const [i, group] of Array.from(list.children).entries()) {
        const pair = group.querySelectorAll('textarea');
        for (const [j, area] of Array.from(pair).entries()) {
            if (!area.value.trim()) {
                area.focus();
                throw new Error(`请补齐测试点 ${i + 1} 的输入和输出。`);
            }
            files.push(new File([area.value.replace(/\n?$/, '\n')], (i + 1) + (j ? '.out' : '.in')));
        }
    }
    if (!files.length) throw new Error('请至少添加一个测试点。');
    files.push(new File(['time: 1s\nmemory: 128m\n'], 'config.yaml'));
    return files;
}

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
    const markdown = (checking: boolean) => {
        required('statement', '请填写题面。');
        const content = field('statement').value;
        if (data.editing) return content;
        if (!value('sampleIn') && !value('sampleOut')) {
            if (checking && (!content.includes('```input') || !content.includes('```output'))) {
                required('sampleIn', '请填写样例输入和样例输出。');
            }
            return content;
        }
        required('sampleIn', '请填写样例输入。');
        required('sampleOut', '请填写样例输出。');
        return [content, '## 样例', '```input1\n' + field('sampleIn').value.trimEnd() + '\n```',
            '```output1\n' + field('sampleOut').value.trimEnd() + '\n```'].join('\n\n');
    };
    const addCase = (input = '', output = '') => {
        const group = element('div', '', 'sj-fields');
        for (const [i, text] of [input, output].entries()) {
            const label = element('label', i ? '输出' : '输入');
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
    if (list) {
        field('method').onchange = () => {
            list.hidden = value('method') !== 'manual';
            get('[data-uploads]').hidden = !list.hidden;
            button('[data-add-case]').hidden = list.hidden;
        };
        button('[data-add-case]').onclick = () => addCase();
        addCase();
    }
    if (seed) seed.onclick = () => {
        if ((value('statement') || value('title') || value('reference')
            || list && Array.from(list.querySelectorAll('textarea')).some(a => a.value))
            && !confirm('载入示例会替换已填写的题面、样例和测试数据，继续吗？')) return;
        showError();
        for (const [key, v] of Object.entries(example)) field(key).value = v;
        if (list) {
            field('method').value = 'manual';
            field('method').dispatchEvent(new Event('change'));
            list.replaceChildren();
            addCase(example.sampleIn, example.sampleOut);
            addCase('1 1 1\n-8', '-8');
            addCase('5 1 3\n4 2 8 -1 1', '2');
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
            const body = new URLSearchParams({ statement: markdown(false) });
            const { html } = await request(data.preview, { method: 'POST', body }, '题面预览暂时不可用。');
            get('dialog h2').textContent = value('title') || '预览题面';
            get<HTMLIFrameElement>('iframe').srcdoc = html;
            dialog.showModal();
        } catch (err) { showError(explain(err, '题面预览暂时不可用。')); }
    };
    button('[data-close]').onclick = () => dialog.close();
    let busy = false;
    let draft: URL;
    let uploaded = false;
    const progress = (msg: string, record = '') => {
        result.hidden = false;
        result.replaceChildren(element('b', msg));
        if (draft) result.append(link('管理测试数据', draft.href));
        if (record) result.append(link('提交详情', record));
        result.scrollIntoView({ block: 'nearest' });
    };
    const submit = async (check: boolean) => {
        if (busy) return;
        showError();
        busy = true;
        save.disabled = true;
        if (verify) verify.disabled = true;
        try {
            required('title', '请填写题目名称。');
            const pid = value('pid');
            if (pid && !/^(?:\d+|(?:[a-z0-9]{1,10}-)?[a-z][a-z0-9]*)$/i.test(pid)) {
                field('pid').focus();
                throw new Error('请核对题目编号，例如 P1101。');
            }
            const content = markdown(check);
            let files: File[] = [];
            if (check) {
                if (!uploaded) {
                    files = value('method') === 'manual' ? manualFiles(list) : Array.from(field('files').files || []);
                    if (!files.length) throw new Error('请选择测试数据文件。');
                }
                required('reference', '请填写参考程序。');
            }
            if (!draft) {
                const entry = { name: 'zh.md', lang: 'zh', ...data.entry, content };
                const body = new URLSearchParams({ pid, title: value('title'), content: JSON.stringify([entry]),
                    tag: value('tag'), difficulty: value('difficulty') });
                if (field('hidden').checked) body.set('hidden', 'on');
                const saved = await request(form.action, { method: 'POST', body }, '保存失败，请核对题目编号和题面。');
                if (!saved.url || new URL(saved.url, location.origin).origin !== location.origin) {
                    throw new Error('请先在题库中核对是否已保存。');
                }
                if (!check) {
                    location.assign(saved.url);
                    return;
                }
                draft = new URL(saved.url, location.origin);
                save.hidden = true;
                seed.disabled = true;
                ['pid','title','tag','difficulty','statement','sampleIn','sampleOut','hidden'].forEach(n => {
                    field(n).disabled = true;
                });
            }
            if (!uploaded) {
                for (const [i, file] of files.entries()) {
                    progress(`题目已保存，正在上传测试文件 ${i + 1} / ${files.length}`);
                    const body = new FormData();
                    body.set('operation', 'upload_file');
                    body.set('type', 'testdata');
                    body.set('filename', file.name);
                    body.set('file', file);
                    await request(draft.href, { method: 'POST', body }, '上传未完成，请检查文件和存储空间。');
                }
                uploaded = true;
                list.querySelectorAll('textarea,button').forEach(el => el.setAttribute('disabled', ''));
                field('method').disabled = field('files').disabled = button('[data-add-case]').disabled = true;
            }
            progress('正在核对测试数据…');
            const { pdoc } = await request(draft.href);
            if (!pdoc?.docId || !pdoc.config || typeof pdoc.config === 'string' || !pdoc.config.count) {
                throw new Error('未找到有效的测试点，请前往测试数据页面检查配置。');
            }
            const body = new URLSearchParams({ code: field('reference').value, lang: value('lang') });
            const sent = await request(new URL('submit', draft).href, { method: 'POST', body }, '提交未完成，请检查参考程序和语言。');
            if (!sent.url) throw new Error('请先在提交记录中核对评测结果。');
            const record = new URL(sent.url, location.origin);
            if (record.origin !== location.origin) throw new Error('提交详情地址无效。');
            for (let i = 0; i < 60; i++) {
                const { rdoc } = await request(record.href);
                progress(`参考程序 · ${verdict(rdoc.status)}`, record.href);
                if (!pending(rdoc.status)) {
                    if (rdoc.status !== 1) throw new Error('请核对测试数据，修改参考程序后可重新检查。');
                    const url = new URL(data.assign, location.origin);
                    url.searchParams.set('sitoj_pids', pdoc.docId);
                    location.assign(url.href);
                    return;
                }
                await new Promise(resolve => setTimeout(resolve, i < 5 ? 450 : 1000));
            }
            throw new Error('评测尚未结束，可在提交详情中查看进度。');
        } catch (err) {
            showError(explain(err, '操作未完成，请先核对题库与提交记录。'));
            busy = false;
            save.disabled = false;
            if (verify) verify.disabled = false;
        }
    };
    form.onsubmit = e => e.preventDefault();
    save.onclick = () => submit(false);
    if (verify) verify.onclick = () => submit(true);
}
