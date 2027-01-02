import { pending, verdict } from './verdict';

export interface SampleCase {
    id: string;
    label: string;
    input: string;
    output: string;
}

export interface StatementResolution {
    fallbackToClassic: boolean;
    markdown: string;
    lang: string;
    langs: string[];
}

export interface DiffLine {
    line: number;
    expected: string;
    actual: string;
    kind: 'same' | 'changed' | 'added' | 'removed' | 'whitespace';
}

export interface OutputComparison {
    status: 'exact' | 'whitespace' | 'diff';
    summary: string;
    diffCount: number;
    trailingNewlineDiff: boolean;
    lines: DiffLine[];
}

export interface CompileDiagnostic {
    line: number;
    column?: number;
    severity: 'error' | 'warning';
    message: string;
}

export interface VerdictDiagnosis {
    level: 'ok' | 'pending' | 'warn' | 'error';
    title: string;
    hints: string[];
}

function isFileStatement(value: unknown): boolean {
    if (typeof value === 'string') {
        return /^\s*file:\/\//i.test(value)
            || /^\s*@(?:pdf|html)\b/i.test(value)
            || /@\[(?:pdf|html)\]/i.test(value);
    }
    return Boolean(value && typeof value === 'object');
}

/**
 * 归一化 WebSocket 基础路径，确保以单斜杠 '/' 开头（兼容 Hydro 原生无前导斜杠的 socketUrl）。
 */
export function normalizeWsBase(wsBase?: string): string {
    if (!wsBase) return '';
    const pathOnly = wsBase.split('?')[0].trim();
    if (!pathOnly) return '';
    return pathOnly.startsWith('/') ? pathOnly : '/' + pathOnly;
}

/**
 * 判断试运行结果是否属于可做输出文本 Diff 的正常执行状态（排除 CE/RE/TLE/MLE/OLE/SE 等异常终态）。
 */
export function isNormalPretestVerdict(status: number): boolean {
    return status === 1 || status === 2;
}

export function formatFileSize(bytes?: number): string {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
    return `${Math.round(bytes)} B`;
}

/**
 * 将题面 Markdown 中的 file://filename（图片、链接或 HTML src/href）改写为 Hydro 附件下载地址。
 * 自动跳过围栏代码块，避免误改示例代码或样例文本。
 */
export function rewriteProblemFileLinks(
    markdown: string,
    buildDownloadUrl: (filename: string) => string,
): string {
    if (!markdown || !markdown.includes('file://')) return markdown;
    const rewriteLine = (line: string): string => line
        .replace(/(\]\(\s*)file:\/\/([^)\s"'<>]+)([^)]*\))/gi, (_, prefix, rawTarget, suffix) => {
            const [filePart, hashOrQuery = ''] = String(rawTarget).split(/(?=[?#])/);
            const filename = filePart.replace(/^\/+/, '');
            if (!filename) return _;
            return `${prefix}${buildDownloadUrl(filename)}${hashOrQuery}${suffix}`;
        })
        .replace(/(\b(?:src|href)\s*=\s*["'])file:\/\/([^"'<>]+)(["'])/gi, (_, prefix, rawTarget, suffix) => {
            const [filePart, hashOrQuery = ''] = String(rawTarget).split(/(?=[?#])/);
            const filename = filePart.replace(/^\/+/, '');
            if (!filename) return _;
            return `${prefix}${buildDownloadUrl(filename)}${hashOrQuery}${suffix}`;
        });

    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    let inFence: { char: string; len: number } | null = null;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!inFence) {
            const open = line.match(/^\s*(`{3,}|~{3,})/);
            if (open) {
                inFence = { char: open[1][0], len: open[1].length };
                continue;
            }
            lines[i] = rewriteLine(line);
        } else {
            const closeRe = inFence.char === '`'
                ? new RegExp(`^\\s*\`{${inFence.len},}\\s*$`)
                : new RegExp(`^\\s*~{${inFence.len},}\\s*$`);
            if (closeRe.test(line)) {
                inFence = null;
            }
        }
    }
    return lines.join('\n');
}

/**
 * 解析 Hydro pdoc.content（纯 Markdown 或多语言 JSON 字符串）。
 * 若题面为 PDF/HTML 文件或其他非 Markdown 形态，则回退到 Hydro 原生模板。
 */
export function resolveProblemStatement(content: unknown, preferredLang?: string): StatementResolution {
    if (typeof content === 'string') {
        const trimmed = content.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return resolveProblemStatement(parsed, preferredLang);
                }
            } catch {
                // Ordinary markdown starting with '{'
            }
        }
        if (isFileStatement(content)) {
            return { fallbackToClassic: true, markdown: '', lang: '', langs: [] };
        }
        return { fallbackToClassic: false, markdown: content, lang: 'zh', langs: [] };
    }

    if (content && typeof content === 'object' && !Array.isArray(content)) {
        const map = content as Record<string, unknown>;
        const entries = Object.entries(map);
        if (!entries.length) {
            return { fallbackToClassic: false, markdown: '', lang: 'zh', langs: [] };
        }
        const langs = entries.map(([k]) => k);
        const candidates = [
            preferredLang,
            preferredLang?.split(/[-_]/)[0],
            'zh',
            'zh_CN',
            'zh-CN',
            'en',
            langs[0],
        ].filter((k): k is string => Boolean(k && Object.hasOwn(map, k)));
        const chosenLang = candidates[0] || langs[0];
        const chosenVal = map[chosenLang];
        if (typeof chosenVal !== 'string' || isFileStatement(chosenVal)) {
            return { fallbackToClassic: true, markdown: '', lang: chosenLang, langs };
        }
        return {
            fallbackToClassic: false,
            markdown: chosenVal,
            lang: chosenLang,
            langs: langs.filter((k) => typeof map[k] === 'string' && !isFileStatement(map[k])),
        };
    }

    return { fallbackToClassic: true, markdown: '', lang: '', langs: [] };
}

function stripOneTrailingNewline(text: string): string {
    return text.replace(/\r\n/g, '\n').replace(/\n$/, '');
}

/**
 * 从题目 Markdown 文本中提取全部样例输入与预期输出（兼容 input1/output1、input/output 与波浪号围栏）。
 */
export function extractSamples(markdown: string): SampleCase[] {
    if (typeof markdown !== 'string' || !markdown) return [];
    const normalized = markdown.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');

    const byKey = new Map<string, { input?: string; output?: string; order: number }>();
    let order = 0;
    let unnamedInputIndex = 0;
    let unnamedOutputIndex = 0;

    for (let i = 0; i < lines.length; i += 1) {
        const open = lines[i].match(/^\s*(`{3,}|~{3,})\s*(input|output)([a-zA-Z0-9_-]*)\b.*$/i);
        if (!open) continue;
        const fenceChar = open[1][0];
        const fenceLen = open[1].length;
        const kind = open[2].toLowerCase() as 'input' | 'output';
        let suffix = (open[3] || '').trim();
        if (!suffix) {
            if (kind === 'input') {
                unnamedInputIndex += 1;
                suffix = String(unnamedInputIndex);
            } else {
                unnamedOutputIndex += 1;
                suffix = String(unnamedOutputIndex);
            }
        }

        const blockLines: string[] = [];
        let j = i + 1;
        for (; j < lines.length; j += 1) {
            const closeRe = fenceChar === '`'
                ? new RegExp(`^\\s*\`{${fenceLen},}\\s*$`)
                : new RegExp(`^\\s*~{${fenceLen},}\\s*$`);
            if (closeRe.test(lines[j])) break;
            blockLines.push(lines[j]);
        }
        i = j;

        const key = suffix.toLowerCase();
        if (!byKey.has(key)) {
            byKey.set(key, { order: order++ });
        }
        const entry = byKey.get(key)!;
        const value = stripOneTrailingNewline(blockLines.join('\n'));
        if (kind === 'input' && entry.input === undefined) {
            entry.input = value;
        } else if (kind === 'output' && entry.output === undefined) {
            entry.output = value;
        }
    }

    const sorted = Array.from(byKey.entries()).sort((a, b) => a[1].order - b[1].order);
    return sorted
        .filter(([, item]) => item.input !== undefined || item.output !== undefined)
        .map(([key, item], idx) => {
            const numeric = /^\d+$/.test(key) ? key : String(idx + 1);
            return {
                id: key,
                label: `样例 ${numeric}`,
                input: item.input ?? '',
                output: item.output ?? '',
            };
        });
}

/**
 * 对比预期输出与实际输出，区分完全一致、仅空格/换行差异与内容不符，输出逐行 Diff 明细。
 */
export function compareOutputs(expectedRaw: string, actualRaw: string): OutputComparison {
    const expNorm = String(expectedRaw ?? '').replace(/\r\n/g, '\n');
    const actNorm = String(actualRaw ?? '').replace(/\r\n/g, '\n');
    const expHasTailNl = expNorm.endsWith('\n');
    const actHasTailNl = actNorm.endsWith('\n');

    const expTrim = expNorm.replace(/\n$/, '');
    const actTrim = actNorm.replace(/\n$/, '');
    const trailingNewlineDiff = expTrim === actTrim && expHasTailNl !== actHasTailNl && expNorm.length > 0 && actNorm.length > 0;

    const expLines = expTrim === '' ? [] : expTrim.split('\n');
    const actLines = actTrim === '' ? [] : actTrim.split('\n');
    const maxLen = Math.max(expLines.length, actLines.length);

    const diffLines: DiffLine[] = [];
    let contentDiffCount = 0;
    let whitespaceDiffCount = 0;

    for (let i = 0; i < maxLen; i += 1) {
        const hasExp = i < expLines.length;
        const hasAct = i < actLines.length;
        const expLine = hasExp ? expLines[i] : '';
        const actLine = hasAct ? actLines[i] : '';

        if (hasExp && hasAct) {
            if (expLine === actLine) {
                diffLines.push({ line: i + 1, expected: expLine, actual: actLine, kind: 'same' });
            } else if (expLine.trimEnd() === actLine.trimEnd()) {
                whitespaceDiffCount += 1;
                diffLines.push({ line: i + 1, expected: expLine, actual: actLine, kind: 'whitespace' });
            } else {
                contentDiffCount += 1;
                diffLines.push({ line: i + 1, expected: expLine, actual: actLine, kind: 'changed' });
            }
        } else if (hasExp && !hasAct) {
            if (expLine.trim() === '') {
                whitespaceDiffCount += 1;
                diffLines.push({ line: i + 1, expected: expLine, actual: '', kind: 'whitespace' });
            } else {
                contentDiffCount += 1;
                diffLines.push({ line: i + 1, expected: expLine, actual: '', kind: 'removed' });
            }
        } else {
            if (actLine.trim() === '') {
                whitespaceDiffCount += 1;
                diffLines.push({ line: i + 1, expected: '', actual: actLine, kind: 'whitespace' });
            } else {
                contentDiffCount += 1;
                diffLines.push({ line: i + 1, expected: '', actual: actLine, kind: 'added' });
            }
        }
    }

    if (contentDiffCount > 0) {
        return {
            status: 'diff',
            summary: `与预期输出不符（共 ${contentDiffCount} 行存在差异）`,
            diffCount: contentDiffCount,
            trailingNewlineDiff,
            lines: diffLines,
        };
    }

    if (whitespaceDiffCount > 0) {
        return {
            status: 'whitespace',
            summary: `输出内容一致，但有 ${whitespaceDiffCount} 行存在末尾空格或空行差异`,
            diffCount: whitespaceDiffCount,
            trailingNewlineDiff,
            lines: diffLines,
        };
    }

    return {
        status: 'exact',
        summary: '与预期输出完全一致',
        diffCount: 0,
        trailingNewlineDiff,
        lines: diffLines,
    };
}

/**
 * 解析编译器输出中的错误/警告行号（支持 GCC/G++、Clang、Java、Python、Go、Rust）。
 */
export function parseCompileErrorLines(
    compilerTexts: Array<string | { message: string }> | undefined,
): CompileDiagnostic[] {
    if (!Array.isArray(compilerTexts) || !compilerTexts.length) return [];
    const text = compilerTexts
        .map((item) => (typeof item === 'string' ? item : item?.message || ''))
        .join('\n');
    const results: CompileDiagnostic[] = [];
    const seen = new Set<string>();

    const push = (diag: CompileDiagnostic) => {
        if (!Number.isSafeInteger(diag.line) || diag.line <= 0) return;
        const key = `${diag.line}:${diag.severity}:${diag.message}`;
        if (seen.has(key)) return;
        seen.add(key);
        results.push(diag);
    };

    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
        const raw = lines[i];

        // GCC / Clang / Rust / Go / Java style: file:line:col: error: msg  OR  file:line: error: msg
        const cc = raw.match(/(?:^|\s)[^\s:]+\.(?:c|cc|cpp|cxx|h|hpp|java|go|rs):(\d+)(?::(\d+))?:\s*(fatal error|error|warning)\s*:\s*(.+)$/i);
        if (cc) {
            push({
                line: Number(cc[1]),
                column: cc[2] ? Number(cc[2]) : undefined,
                severity: cc[3].toLowerCase().includes('warn') ? 'warning' : 'error',
                message: cc[4].trim(),
            });
            continue;
        }

        // Python SyntaxError / Traceback: File "...", line 12
        const py = raw.match(/File\s+"[^"]+",\s+line\s+(\d+)/i);
        if (py) {
            const nextMsg = lines.slice(i + 1, i + 4).find((l) => /Error:|SyntaxError|IndentationError/i.test(l));
            push({
                line: Number(py[1]),
                severity: 'error',
                message: nextMsg ? nextMsg.trim() : '语法或缩进错误',
            });
        }
    }

    return results.sort((a, b) => a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
}

export function formatTimeMs(ms?: number): string {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '-';
    return `${Math.round(ms)} ms`;
}

export function formatMemoryKb(kb?: number): string {
    if (typeof kb !== 'number' || !Number.isFinite(kb) || kb < 0) return '-';
    if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MiB`;
    return `${Math.round(kb)} KiB`;
}

/**
 * 面向初学者的评测结果排查建议（遵循 docs/09-sitoj-language.md 简洁中性用语）。
 */
export function beginnerDiagnosis(
    status: number,
    opts?: {
        compilerTexts?: Array<string | { message: string }>;
        failedCaseIndex?: number;
        score?: number;
    },
): VerdictDiagnosis {
    if (pending(status)) {
        return {
            level: 'pending',
            title: verdict(status),
            hints: ['评测进行中，结果将自动更新。'],
        };
    }
    switch (status) {
    case 1:
        return {
            level: 'ok',
            title: '全部测试点已通过',
            hints: [],
        };
    case 2:
        return {
            level: 'error',
            title: opts?.failedCaseIndex
                ? `答案错误（首次出错于第 ${opts.failedCaseIndex} 个测试点）`
                : '输出与标准答案不符',
            hints: [
                '核对边界输入（例如 0、1、负数、最大值或空行）。',
                '检查整型溢出：超过 2×10⁹ 时请改用 long long（C/C++）或 long（Java）。',
                '核对输出格式、大小写、小数位数及多组数据的变量清空。',
            ],
        };
    case 3:
        return {
            level: 'warn',
            title: '程序运行超时',
            hints: [
                '检查是否存在死循环或递归缺少终止条件。',
                '估算算法时间复杂度：数据规模 10⁵ 通常需要 O(n log n) 或 O(n) 算法。',
                '大数据量输入输出时，C++ 可关闭流同步（ios::sync_with_stdio(false); cin.tie(nullptr);），Python 可改用 sys.stdin.buffer.read()。',
            ],
        };
    case 4:
        return {
            level: 'warn',
            title: '内存占用超出限制',
            hints: [
                '检查全局数组或容器大小是否超出题目内存限制（例如 10⁸ 个 int 约占 400 MiB）。',
                '检查递归深度是否过大，或循环内是否不断申请未释放的内存。',
            ],
        };
    case 5:
        return {
            level: 'warn',
            title: '输出内容超过允许上限',
            hints: [
                '检查是否遗留了调试打印语句，或输出循环未正常结束。',
            ],
        };
    case 6:
        return {
            level: 'error',
            title: '程序在运行期间异常终止',
            hints: [
                '数组或字符串下标越界（访问了负下标或超出申请长度）。',
                '除数为 0、取模为 0、空指针解引用或栈溢出（递归层数过深）。',
                '确认已正确选择提交语言，Python/Java 可核对异常类型与输入解析逻辑。',
            ],
        };
    case 7: {
        const diags = parseCompileErrorLines(opts?.compilerTexts);
        const firstLine = diags.find((d) => d.severity === 'error')?.line ?? diags[0]?.line;
        return {
            level: 'error',
            title: firstLine ? `编译未通过（首个错误位于第 ${firstLine} 行）` : '代码编译未通过',
            hints: [
                '优先查看下方编译输出的第一条 error 信息及对应行号。',
                '检查是否缺少头文件、分号、括号配对，或所选编程语言与代码语法不匹配。',
            ],
        };
    }
    case 31:
        return {
            level: 'warn',
            title: '输出格式不符',
            hints: [
                '答案数值可能正确，请核对空格、换行与分隔符是否与样例完全一致。',
            ],
        };
    case 8:
        return {
            level: 'warn',
            title: '评测系统异常',
            hints: ['请联系教师或管理员核对题目配置与评测机状态。'],
        };
    default:
        return {
            level: 'warn',
            title: verdict(status),
            hints: ['可在下方测试点明细中查看具体返回信息。'],
        };
    }
}
