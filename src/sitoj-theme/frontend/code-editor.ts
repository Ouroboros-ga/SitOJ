import { commentPrefixForLang, highlightCode } from '../lib/code-highlight';
import type { CompileDiagnostic } from '../lib/workspace-core';

const OPEN_TO_CLOSE: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
const CLOSE_CHARS = new Set(Object.values(OPEN_TO_CLOSE));

export interface CodeEditorHandle {
    refresh(): void;
    setDiagnostics(diags: CompileDiagnostic[]): void;
    jumpToLine(line: number): void;
}

function getCursorLineCol(text: string, pos: number): { line: number; col: number } {
    const before = text.slice(0, pos);
    const lines = before.split('\n');
    return { line: lines.length, col: lines[lines.length - 1].length + 1 };
}

/**
 * 计算光标位置所在行的起始下标，避免首行为空且 pos === 0 时 lastIndexOf('\n', -1) 越界导致 IndexSizeError。
 */
export function computeLineStart(text: string, pos: number): number {
    return pos <= 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1;
}

/**
 * 零外部依赖渐进增强代码编辑器：
 * - 实时语法高亮叠层 + 同步滚动行号栏
 * - Tab / Shift+Tab 缩进、Enter 自动缩进、括号/引号配对、Ctrl+/ 注释
 * - 编译错误行号高亮、悬停提示与点击跳转
 * - 底层始终保持原生 <textarea name="code">，极端环境下自动降级不崩溃
 */
export function mountCodeEditor(
    box: HTMLElement | null,
    textarea: HTMLTextAreaElement,
    langSelect: HTMLSelectElement,
    cursorEl: HTMLElement | null,
    ceBannerEl: HTMLElement | null,
): CodeEditorHandle {
    if (!box) {
        return {
            refresh() {},
            setDiagnostics() {},
            jumpToLine() { textarea.focus(); },
        };
    }

    const gutter = box.querySelector<HTMLElement>('[data-editor-gutter]');
    const pre = box.querySelector<HTMLElement>('[data-editor-highlight]');
    const codeEl = pre?.querySelector<HTMLElement>('code') || null;
    let diagnostics: CompileDiagnostic[] = [];
    let errorMap = new Map<number, CompileDiagnostic>();

    const syncScroll = () => {
        if (pre) {
            pre.scrollTop = textarea.scrollTop;
            pre.scrollLeft = textarea.scrollLeft;
        }
        if (gutter) {
            gutter.scrollTop = textarea.scrollTop;
        }
    };

    const renderGutter = (lineCount: number, activeLine: number) => {
        if (!gutter) return;
        const frag = document.createDocumentFragment();
        for (let i = 1; i <= lineCount; i += 1) {
            const row = document.createElement('div');
            row.className = 'sj-gutter-line';
            if (i === activeLine) row.classList.add('is-active');
            const diag = errorMap.get(i);
            if (diag) {
                row.classList.add(diag.severity === 'warning' ? 'is-warn' : 'is-error');
                row.title = `第 ${i} 行：${diag.message}`;
            }
            row.textContent = String(i);
            frag.appendChild(row);
        }
        gutter.replaceChildren(frag);
        gutter.scrollTop = textarea.scrollTop;
    };

    const refresh = () => {
        try {
            const value = textarea.value;
            const pos = textarea.selectionStart ?? 0;
            const { line, col } = getCursorLineCol(value, pos);
            if (cursorEl) cursorEl.textContent = `行 ${line}，列 ${col}`;

            const lineCount = Math.max(1, value.split('\n').length);
            renderGutter(lineCount, line);

            if (codeEl) {
                // 末尾补一个换行，确保最后一行空行与 textarea 滚动高度对齐
                codeEl.innerHTML = highlightCode(value, langSelect.value) + '\n';
            }
            box.classList.add('is-enhanced');
            syncScroll();
        } catch {
            box.classList.remove('is-enhanced');
        }
    };

    const jumpToLine = (targetLine: number) => {
        const lines = textarea.value.split('\n');
        const clamped = Math.max(1, Math.min(lines.length, targetLine));
        let offset = 0;
        for (let i = 0; i < clamped - 1; i += 1) {
            offset += lines[i].length + 1;
        }
        textarea.focus();
        textarea.setSelectionRange(offset, offset + (lines[clamped - 1]?.length || 0));
        const style = getComputedStyle(textarea);
        const lh = parseFloat(style.lineHeight) || 23;
        textarea.scrollTop = Math.max(0, (clamped - 4) * lh);
        refresh();
    };

    const setDiagnostics = (diags: CompileDiagnostic[]) => {
        diagnostics = diags || [];
        errorMap = new Map();
        for (const d of diagnostics) {
            if (!errorMap.has(d.line) || d.severity === 'error') {
                errorMap.set(d.line, d);
            }
        }
        if (ceBannerEl) {
            if (!diagnostics.length) {
                ceBannerEl.hidden = true;
                ceBannerEl.replaceChildren();
            } else {
                ceBannerEl.hidden = false;
                const list = document.createDocumentFragment();
                for (const d of diagnostics.slice(0, 6)) {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = `sj-ce-chip is-${d.severity}`;
                    chip.textContent = `第 ${d.line} 行：${d.message}`;
                    chip.onclick = () => jumpToLine(d.line);
                    list.appendChild(chip);
                }
                ceBannerEl.replaceChildren(list);
            }
        }
        refresh();
    };

    const emitInput = () => {
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    };

    textarea.addEventListener('scroll', syncScroll);
    textarea.addEventListener('input', refresh);
    textarea.addEventListener('keyup', refresh);
    textarea.addEventListener('click', refresh);
    langSelect.addEventListener('change', refresh);

    textarea.addEventListener('keydown', (e) => {
        // Ctrl/Cmd + Enter 交由外层提交逻辑处理
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') return;

        const val = textarea.value;
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;

        // Ctrl/Cmd + / 切换行注释
        if ((e.ctrlKey || e.metaKey) && e.key === '/') {
            e.preventDefault();
            const prefix = commentPrefixForLang(langSelect.value);
            const lineStart = computeLineStart(val, start);
            const lineEndIdx = val.indexOf('\n', end);
            const blockEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
            const selectedLines = val.slice(lineStart, blockEnd).split('\n');
            const allCommented = selectedLines.every((l) => l.trim() === '' || l.trimStart().startsWith(prefix));
            const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const updated = selectedLines.map((l) => {
                if (l.trim() === '') return l;
                if (allCommented) return l.replace(new RegExp(`^([ \\t]*)${escaped} ?`), '$1');
                return l.replace(/^([ \t]*)/, `$1${prefix} `);
            }).join('\n');
            textarea.setRangeText(updated, lineStart, blockEnd, 'select');
            emitInput();
            return;
        }

        // Tab / Shift+Tab 缩进与反缩进
        if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault();
            if (start === end && !e.shiftKey) {
                textarea.setRangeText('    ', start, end, 'end');
                emitInput();
                return;
            }
            const lineStart = computeLineStart(val, start);
            const lineEndIdx = val.indexOf('\n', end);
            const blockEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
            const lines = val.slice(lineStart, blockEnd).split('\n');
            const updated = e.shiftKey
                ? lines.map((l) => l.replace(/^(?: {1,4}|\t)/, '')).join('\n')
                : lines.map((l) => '    ' + l).join('\n');
            textarea.setRangeText(updated, lineStart, blockEnd, 'select');
            emitInput();
            return;
        }

        // Enter 自动缩进（支持大括号展开与 Python 冒号缩进）
        if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
            e.preventDefault();
            const lineStart = computeLineStart(val, start);
            const currentLine = val.slice(lineStart, start);
            const indent = currentLine.match(/^[ \t]*/)?.[0] || '';
            const trimmed = currentLine.trimEnd();
            const nextChar = val[end] || '';
            const opensBlock = trimmed.endsWith('{') || trimmed.endsWith(':');
            if (trimmed.endsWith('{') && nextChar === '}') {
                const insert = `\n${indent}    \n${indent}`;
                textarea.setRangeText(insert, start, end, 'end');
                const caret = start + indent.length + 5;
                textarea.setSelectionRange(caret, caret);
            } else {
                const extra = opensBlock ? '    ' : '';
                textarea.setRangeText(`\n${indent}${extra}`, start, end, 'end');
            }
            emitInput();
            return;
        }

        // Backspace 删除空括号对
        if (e.key === 'Backspace' && start === end && start > 0) {
            const prev = val[start - 1];
            const next = val[start];
            if (OPEN_TO_CLOSE[prev] && OPEN_TO_CLOSE[prev] === next) {
                e.preventDefault();
                textarea.setRangeText('', start - 1, start + 1, 'end');
                emitInput();
                return;
            }
        }

        // 自动跳过已有右括号/引号
        if (CLOSE_CHARS.has(e.key) && start === end && val[start] === e.key && !e.ctrlKey && !e.altKey && !e.metaKey) {
            e.preventDefault();
            textarea.setSelectionRange(start + 1, start + 1);
            refresh();
            return;
        }

        // 自动补全括号与引号
        if (OPEN_TO_CLOSE[e.key] && !e.ctrlKey && !e.altKey && !e.metaKey) {
            const close = OPEN_TO_CLOSE[e.key];
            if (start !== end) {
                e.preventDefault();
                const selected = val.slice(start, end);
                textarea.setRangeText(`${e.key}${selected}${close}`, start, end, 'select');
                textarea.setSelectionRange(start + 1, end + 1);
                emitInput();
                return;
            }
            const next = val[start] || '';
            if (!next || /[\s)\]};,]/.test(next)) {
                e.preventDefault();
                textarea.setRangeText(`${e.key}${close}`, start, end, 'end');
                textarea.setSelectionRange(start + 1, start + 1);
                emitInput();
            }
        }
    });

    refresh();
    return { refresh, setDiagnostics, jumpToLine };
}
