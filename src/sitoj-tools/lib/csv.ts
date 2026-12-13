export interface SerializeCsvOptions {
    bom?: boolean;
}

/**
 * 解析 RFC-4180 CSV 文本（兼容 UTF-8 BOM、CRLF/LF/CR、引号转义与 Excel 制表符粘贴）。
 */
export function parseCsv(raw: string): string[][] {
    const normalized = raw.replace(/^\uFEFF/, '');
    if (!normalized.trim()) return [];

    const firstLine = normalized.split(/\r\n|\n|\r/, 1)[0] ?? '';
    const delimiter = !firstLine.includes('"') && firstLine.includes('\t') && !firstLine.includes(',')
        ? '\t'
        : ',';

    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentField = '';
    let inQuotes = false;

    for (let i = 0; i < normalized.length; i += 1) {
        const ch = normalized[i];
        if (inQuotes) {
            if (ch === '"') {
                if (normalized[i + 1] === '"') {
                    currentField += '"';
                    i += 1;
                } else {
                    inQuotes = false;
                }
            } else {
                currentField += ch;
            }
            continue;
        }

        if (ch === '"' && currentField.length === 0) {
            inQuotes = true;
        } else if (ch === delimiter) {
            currentRow.push(currentField);
            currentField = '';
        } else if (ch === '\r') {
            if (normalized[i + 1] === '\n') i += 1;
            currentRow.push(currentField);
            rows.push(currentRow);
            currentRow = [];
            currentField = '';
        } else if (ch === '\n') {
            currentRow.push(currentField);
            rows.push(currentRow);
            currentRow = [];
            currentField = '';
        } else {
            currentField += ch;
        }
    }

    if (inQuotes) {
        throw new Error('CSV 格式错误：存在未闭合的双引号');
    }

    if (currentField.length > 0 || currentRow.length > 0) {
        currentRow.push(currentField);
        rows.push(currentRow);
    }

    while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell.trim() === '')) {
        rows.pop();
    }

    return rows;
}

/**
 * 转义单个 CSV 单元格，确保包含逗号、引号或换行时符合 RFC-4180。
 */
export function escapeCsvCell(value: unknown): string {
    if (value === null || value === undefined) return '';
    const text = String(value);
    if (/[",\r\n]/.test(text)) {
        return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
}

/**
 * 序列化表头与数据行，默认附带 UTF-8 BOM 与 CRLF 行尾以便 Windows Excel 直接打开。
 */
export function serializeCsv(
    headers: string[],
    rows: Array<Array<string | number | null | undefined>>,
    options: SerializeCsvOptions = {},
): string {
    const includeBom = options.bom ?? true;
    const allLines = [
        headers.map((h) => escapeCsvCell(h)).join(','),
        ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')),
    ];
    const body = `${allLines.join('\r\n')}\r\n`;
    return includeBom ? `\uFEFF${body}` : body;
}
