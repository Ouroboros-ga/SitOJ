/**
 * 零外部依赖轻量语法高亮器（支持 C/C++、Python、Java、JavaScript/TypeScript、Go、Rust）。
 * 输出经过 HTML 转义的安全高亮片段，供代码编辑器叠层与提交历史代码预览共用。
 */

export type HighlightLang = 'cpp' | 'python' | 'java' | 'js' | 'go' | 'rust' | 'plain';

export function detectHighlightLang(langId?: string): HighlightLang {
    const id = String(langId || '').toLowerCase();
    if (!id) return 'plain';
    if (/^(?:c|cc|cpp|cxx|g\+\+|gcc|clang)/.test(id) || id.includes('c++')) return 'cpp';
    if (/^(?:py|python|pypy)/.test(id)) return 'python';
    if (/^java/.test(id) && !id.startsWith('javascript')) return 'java';
    if (/^(?:js|ts|node|javascript|typescript)/.test(id)) return 'js';
    if (/^go(?:lang)?/.test(id)) return 'go';
    if (/^(?:rs|rust)/.test(id)) return 'rust';
    return 'plain';
}

export function commentPrefixForLang(langId?: string): string {
    return detectHighlightLang(langId) === 'python' ? '#' : '//';
}

const KEYWORDS: Record<Exclude<HighlightLang, 'plain'>, Set<string>> = {
    cpp: new Set([
        'alignas', 'alignof', 'and', 'auto', 'break', 'case', 'catch', 'class', 'const', 'constexpr',
        'continue', 'default', 'delete', 'do', 'else', 'enum', 'explicit', 'export', 'extern', 'false',
        'for', 'friend', 'goto', 'if', 'inline', 'mutable', 'namespace', 'new', 'noexcept', 'not',
        'nullptr', 'operator', 'or', 'private', 'protected', 'public', 'register', 'return', 'sizeof',
        'static', 'static_assert', 'static_cast', 'struct', 'switch', 'template', 'this', 'throw', 'true',
        'try', 'typedef', 'typename', 'union', 'using', 'virtual', 'volatile', 'while',
    ]),
    python: new Set([
        'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
        'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in',
        'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
    ]),
    java: new Set([
        'abstract', 'assert', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do',
        'else', 'enum', 'extends', 'false', 'final', 'finally', 'for', 'if', 'implements', 'import',
        'instanceof', 'interface', 'native', 'new', 'null', 'package', 'private', 'protected', 'public',
        'return', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this', 'throw', 'throws',
        'transient', 'true', 'try', 'void', 'volatile', 'while',
    ]),
    js: new Set([
        'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
        'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function',
        'if', 'implements', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'private',
        'protected', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this', 'throw', 'true',
        'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
    ]),
    go: new Set([
        'break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'false',
        'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'nil', 'package', 'range', 'return',
        'select', 'struct', 'switch', 'true', 'type', 'var',
    ]),
    rust: new Set([
        'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern',
        'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub',
        'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe',
        'use', 'where', 'while',
    ]),
};

const TYPES: Record<Exclude<HighlightLang, 'plain'>, Set<string>> = {
    cpp: new Set([
        'bool', 'char', 'double', 'float', 'int', 'long', 'short', 'signed', 'size_t', 'string',
        'uint32_t', 'uint64_t', 'int32_t', 'int64_t', 'unsigned', 'vector', 'void', 'pair', 'map', 'set',
        'unordered_map', 'unordered_set', 'queue', 'stack', 'deque', 'priority_queue', 'array',
    ]),
    python: new Set([
        'int', 'float', 'str', 'bool', 'list', 'dict', 'set', 'tuple', 'range', 'len', 'print', 'input', 'map', 'sum', 'min', 'max', 'sorted',
    ]),
    java: new Set([
        'boolean', 'byte', 'char', 'double', 'float', 'int', 'long', 'short', 'String', 'Integer', 'Long',
        'Scanner', 'BufferedReader', 'StringBuilder', 'ArrayList', 'HashMap', 'HashSet', 'Arrays', 'System',
    ]),
    js: new Set(['string', 'number', 'boolean', 'any', 'unknown', 'never', 'Array', 'Map', 'Set', 'Promise', 'BigInt']),
    go: new Set(['bool', 'byte', 'error', 'float32', 'float64', 'int', 'int32', 'int64', 'rune', 'string', 'uint', 'uint64']),
    rust: new Set(['bool', 'char', 'f32', 'f64', 'i32', 'i64', 'isize', 'str', 'String', 'u32', 'u64', 'usize', 'Vec', 'Option', 'Result']),
};

export function escapeHtml(raw: string): string {
    return raw
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function wrap(cls: string, text: string): string {
    return `<span class="sj-tok-${cls}">${escapeHtml(text)}</span>`;
}

/**
 * 将代码转为带词法高亮 span 的 HTML 字符串（保持换行符与字符位置一一对应）。
 */
export function highlightCode(source: string, langId?: string): string {
    const code = String(source ?? '').replace(/\r\n/g, '\n');
    const lang = detectHighlightLang(langId);
    if (lang === 'plain' || !code) return escapeHtml(code);

    const kwSet = KEYWORDS[lang];
    const typeSet = TYPES[lang];
    const isPy = lang === 'python';
    const isCpp = lang === 'cpp';

    let out = '';
    let i = 0;
    const len = code.length;

    while (i < len) {
        const ch = code[i];

        // Preprocessor directive in C/C++ at line start
        if (isCpp && ch === '#' && (i === 0 || code[i - 1] === '\n' || /^[ \t]+$/.test(code.slice(code.lastIndexOf('\n', i - 1) + 1, i)))) {
            let end = code.indexOf('\n', i);
            if (end === -1) end = len;
            out += wrap('pre', code.slice(i, end));
            i = end;
            continue;
        }

        // Line comments
        if ((isPy && ch === '#') || (!isPy && ch === '/' && code[i + 1] === '/')) {
            let end = code.indexOf('\n', i);
            if (end === -1) end = len;
            out += wrap('com', code.slice(i, end));
            i = end;
            continue;
        }

        // Block comments
        if (!isPy && ch === '/' && code[i + 1] === '*') {
            let end = code.indexOf('*/', i + 2);
            end = end === -1 ? len : end + 2;
            out += wrap('com', code.slice(i, end));
            i = end;
            continue;
        }

        // Python triple-quoted strings
        if (isPy && (code.startsWith('"""', i) || code.startsWith("'''", i))) {
            const quote = code.slice(i, i + 3);
            let end = code.indexOf(quote, i + 3);
            end = end === -1 ? len : end + 3;
            out += wrap('str', code.slice(i, end));
            i = end;
            continue;
        }

        // Quoted strings / chars
        if (ch === '"' || ch === "'" || (lang === 'js' && ch === '`')) {
            let j = i + 1;
            while (j < len) {
                if (code[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (code[j] === ch) {
                    j += 1;
                    break;
                }
                if (code[j] === '\n' && ch !== '`') break;
                j += 1;
            }
            out += wrap('str', code.slice(i, j));
            i = j;
            continue;
        }

        // Numbers
        if ((ch >= '0' && ch <= '9') && (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1]))) {
            let j = i;
            if (code[j] === '0' && (code[j + 1] === 'x' || code[j + 1] === 'X' || code[j + 1] === 'b' || code[j + 1] === 'B')) {
                j += 2;
                while (j < len && /[0-9a-fA-F_]/.test(code[j])) j += 1;
            } else {
                while (j < len && /[0-9_.]/.test(code[j])) j += 1;
                if (j < len && (code[j] === 'e' || code[j] === 'E')) {
                    j += 1;
                    if (code[j] === '+' || code[j] === '-') j += 1;
                    while (j < len && /[0-9_]/.test(code[j])) j += 1;
                }
            }
            while (j < len && /[uUlLfF]/.test(code[j])) j += 1;
            out += wrap('num', code.slice(i, j));
            i = j;
            continue;
        }

        // Identifiers / keywords / types
        if (/[A-Za-z_$]/.test(ch)) {
            let j = i + 1;
            while (j < len && /[A-Za-z0-9_$]/.test(code[j])) j += 1;
            const word = code.slice(i, j);
            if (kwSet.has(word)) out += wrap('kw', word);
            else if (typeSet.has(word)) out += wrap('type', word);
            else out += escapeHtml(word);
            i = j;
            continue;
        }

        out += escapeHtml(ch);
        i += 1;
    }

    return out;
}
