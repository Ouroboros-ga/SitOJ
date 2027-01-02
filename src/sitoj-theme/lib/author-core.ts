export const comparisons = {
    default: '标准比较', strict: '严格比较', fcmp: '逐行比较',
    rcmp4: '浮点误差 10⁻⁴', rcmp6: '浮点误差 10⁻⁶', rcmp9: '浮点误差 10⁻⁹',
};

function limit(value: unknown, min: number, max: number, label: string) {
    if ((typeof value !== 'number' && typeof value !== 'string') || !/^[1-9]\d*$/.test(String(value))
        || Number(value) < min || Number(value) > max) throw new Error(label + '请填写 ' + min + ' 到 ' + max + ' 的整数。');
    return Number(value);
}

export function configYaml(time: unknown, memory: unknown, mode: string) {
    const ms = limit(time, 1, 60000, '时间限制（ms）');
    const mb = limit(memory, 1, 4096, '内存限制（MB）');
    if (typeof mode !== 'string' || !Object.hasOwn(comparisons, mode)) throw new Error('请选择评测方式。');
    const checker = ['default', 'strict'].includes(mode) ? mode : 'testlib\nchecker: ' + mode;
    return 'time: ' + ms + 'ms\nmemory: ' + mb + 'm\nchecker_type: ' + checker + '\n';
}

// Parse only the flat subset emitted here. Never flatten an existing subtask,
// custom checker, language restriction or other unrecognised configuration.
export function readLimits(yaml: string) {
    const values = new Map<string, string>();
    for (const line of yaml.split(/\r?\n/)) {
        if (/^\s*(#.*)?$/.test(line)) continue;
        const match = /^(time|memory|type|checker_type|checker):\s*(['"]?)([\w.]+)\2(?:\s+#.*)?\s*$/.exec(line);
        if (!match || values.has(match[1])) return null;
        values.set(match[1], match[3]);
    }
    if ((values.get('type') || 'default') !== 'default') return null;
    const time = /^(\d+(?:\.\d+)?)(ms|s)?$/i.exec(values.get('time') || '1000');
    const memory = /^(\d+(?:\.\d+)?)(?:(m|g)b?)?$/i.exec(values.get('memory') || '256');
    const checker = values.get('checker_type') || 'default';
    const mode = checker === 'testlib' ? values.get('checker') : checker;
    if (!time || !memory || !mode || (checker === 'testlib'
        ? ['default', 'strict'].includes(mode) : values.has('checker') || !['default', 'strict'].includes(mode))) return null;
    const ms = Number(time[1]) * (time[2]?.toLowerCase() === 's' ? 1000 : 1);
    const mb = Number(memory[1]) * (memory[2]?.toLowerCase() === 'g' ? 1024 : 1);
    try {
        configYaml(ms, mb, mode);
        return { ms, mb, mode };
    } catch { return null; }
}

export function splitSample(content: string) {
    const none = { content, input: '', output: '', raw: '' };
    const start = content.lastIndexOf('```input');
    if (start < 0 || (start && content[start - 1] !== '\n') || content.indexOf('```input') !== start) return none;
    const tail = content.slice(start).replace(/\r\n/g, '\n');
    const pair = /^```input(\d*)[ \t]*\n(?:([\s\S]*?)\n)?```\s+```output\1[ \t]*\n(?:([\s\S]*?)\n)?```\s*$/.exec(tail);
    if (!pair || pair[2]?.includes('```') || pair[3]?.includes('```')) return none;
    const body = content.slice(0, start).replace(/\s*#{1,6} +样例\s*$/, '').replace(/\s+$/, '');
    if (!body) return none;
    return { content: body, input: pair[2] ?? '', output: pair[3] ?? '', raw: content.slice(body.length) };
}

export function composeSample(original: Pick<ReturnType<typeof splitSample>, 'input' | 'output' | 'raw'>,
    body: string, input: string, output: string, enabled: boolean) {
    if (!enabled) return body;
    if (original.raw && input === original.input && output === original.output) return body + original.raw;
    return [body, '## 样例', '```input1\n' + input + '\n```', '```output1\n' + output + '\n```'].join('\n\n');
}

export function authorTarget(files: string, origin: string, docId?: number) {
    const target = new URL(files, origin);
    if (target.origin !== origin || !/\/p\/[^/]+\/files$/.test(target.pathname)) throw new Error('请在题库核对已保存的题目。');
    if (docId && Number.isSafeInteger(docId)) target.pathname = target.pathname.replace(/[^/]+\/files$/, docId + '/files');
    const route = (name: string) => new URL(name, target).href;
    return { files: target.href, edit: route('edit'), submit: route('submit'), config: route('config?classic=1') };
}

// A create redirect can contain a mutable custom number. Keep it immediately,
// then resolve the stable ID before allowing another edit (including renumbering).
export function authorSession(origin: string, files = '') {
    let target = files ? authorTarget(files, origin) : undefined;
    let resolved = !!files;
    return {
        get target() { return target; },
        async save(create: string, post: (url: string) => Promise<{ url: string }>,
            resolveId: (url: string) => Promise<number>, changed: (route: ReturnType<typeof authorTarget>) => void) {
            const created = !target;
            if (!target) {
                const saved = await post(create);
                target = authorTarget(saved.url, origin);
                changed(target);
            }
            if (!resolved) {
                const id = await resolveId(target.files);
                if (!Number.isSafeInteger(id) || id <= 0) throw new Error('未能读取已保存的题目编号，请重试。');
                target = authorTarget(target.files, origin, id);
                resolved = true;
                changed(target);
            }
            if (!created) await post(target.edit);
            return target;
        },
    };
}

export function nextCase(names: Iterable<string>) {
    const used = new Set(Array.from(names, n => n.split('.')[0]));
    let id = 1;
    while (used.has(String(id))) id++;
    return id;
}
