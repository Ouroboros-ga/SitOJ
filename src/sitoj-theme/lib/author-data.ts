export type DataFile = { name: string; size: number; etag?: string };
export type Snapshot = { files: DataFile[]; yaml: string | null; count: number; issue?: string };

export function canStartAuthor(view: boolean, self: boolean, edit: boolean) {
    return view && (self || edit);
}

export function updateSnapshot(before: Snapshot, uploaded: DataFile[], deleted: string[] = [], yaml = before.yaml): Snapshot {
    const files = new Map(before.files.map(f => [f.name, f]));
    for (const name of deleted) files.delete(name);
    for (const file of uploaded) files.set(file.name, file);
    return { ...before, files: Array.from(files.values()), yaml };
}

export function matchesSnapshot(expected: Snapshot, actual: Snapshot) {
    if (expected.yaml !== actual.yaml || expected.files.length !== actual.files.length) return false;
    const files = new Map(actual.files.map(f => [f.name, f]));
    return files.size === actual.files.length && expected.files.every(({ name, size, etag }) => {
        const current = files.get(name);
        return current?.size === size && (!etag || etag === current.etag);
    });
}

// A manual row removed while a request is in flight may already exist on disk.
// Queue only its actual files, including a partially uploaded pair.
export function pendingRemovals(files: DataFile[], removed: Set<string>, discarded: Iterable<string>) {
    const pending = new Set([...removed, ...discarded]);
    return files.filter(f => pending.has(f.name)).map(f => f.name);
}

type Case = { input?: string; output?: string };
export function caseIssue(names: string[], cases: Case[], automatic: boolean) {
    const existing = new Set(names);
    const used = new Set<string>();
    const conflicts = new Set<string>();
    for (const pair of cases) {
        for (const name of [pair.input, pair.output]) {
            if (!name || name === '/dev/null') continue;
            if (!existing.has(name) || (automatic && used.has(name))) conflicts.add(name);
            used.add(name);
        }
    }
    for (const name of names) {
        if (/\.(?:in|out|ans)(?:\.txt)?$|\.(?:in|ou|out)\d+$/i.test(name) && !used.has(name)) conflicts.add(name);
    }
    return conflicts.size ? '以下文件未配对、未使用或有冲突，请核对编号、扩展名与配置：' + [...conflicts].join('、') : '';
}

export function validateNames(names: string[], sanitize: (name: string) => string) {
    const used = new Set<string>();
    for (const name of names) {
        if (typeof name !== 'string' || !/\.(in|out|ans)$/i.test(name)
            || /[\x00-\x1f\x7f-\x9f/\\]/.test(name) || name.trim() !== name || sanitize(name) !== name) {
            throw new Error('文件名无效，请移除目录、空白或特殊字符：' + JSON.stringify(name));
        }
        const key = name.normalize('NFC').toLowerCase();
        if (used.has(key)) throw new Error('测试文件重名，请核对手填内容与上传文件：' + name);
        used.add(key);
    }
}

export const zipLimits = { files: 1000, bytes: 128 * 1024 * 1024 };
type Entry = {
    filename: string; directory?: boolean; encrypted?: boolean; uncompressedSize: number;
    getData?: (sink: WritableStream<Uint8Array>, options: { checkSignature: boolean; useWebWorkers: boolean }) => Promise<unknown>;
};
export async function inspectArchive(entries: AsyncIterable<Entry>, manual: string[],
    sanitize: (name: string) => string, limits = zipLimits) {
    const files: DataFile[] = [];
    const items: Entry[] = [];
    let declared = 0;
    const tooLarge = () => new Error('ZIP 解压后总大小不能超过 ' + limits.bytes / 1048576 + ' MB。');
    for await (const entry of entries) {
        if (items.length >= limits.files) throw new Error('ZIP 文件数量不能超过 ' + limits.files + ' 个。');
        if (entry.directory || entry.encrypted || !entry.getData) throw new Error('请将未加密的测试文件直接放在 ZIP 根目录。');
        if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0
            || (declared += entry.uncompressedSize) > limits.bytes) throw tooLarge();
        items.push(entry);
    }
    if (!items.length) throw new Error('ZIP 内没有测试文件。');
    validateNames([...manual, ...items.map(e => e.filename)], sanitize);
    let total = 0;
    for (const entry of items) {
        let size = 0;
        await entry.getData!(new WritableStream<Uint8Array>({
            write(chunk) {
                size += chunk.byteLength;
                total += chunk.byteLength;
                if (total > limits.bytes) throw tooLarge();
            },
        }), { checkSignature: true, useWebWorkers: false });
        if (size !== entry.uncompressedSize) throw new Error('ZIP 内文件大小不一致：' + entry.filename);
        files.push({ name: entry.filename, size });
    }
    return files;
}
