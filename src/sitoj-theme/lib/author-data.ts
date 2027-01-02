export type DataFile = { name: string; size: number; etag?: string; lastModified?: string };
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
    return files.size === actual.files.length && expected.files.every(({ name, size, etag, lastModified }) => {
        const current = files.get(name);
        return current?.size === size && etag === current.etag && lastModified === current.lastModified;
    });
}

export function configStamp(snapshot: Pick<Snapshot, 'files' | 'yaml'>) {
    return JSON.stringify([snapshot.yaml, snapshot.files.filter(f => /^config\.(ini|ya?ml)$/i.test(f.name))
        .map(f => [f.name, f.size, f.etag, f.lastModified])]);
}

type Upload = { file: File; entries: DataFile[]; config?: boolean };
export async function saveTestData<T extends Snapshot, Target>(baseline: Snapshot, before: T, options: {
    check: boolean; yaml: string | null; uploads: Upload[]; deleted: string[];
    unchanged(): void;
    save(): Promise<Target>;
    upload(target: Target, file: File, index: number): Promise<DataFile[]>;
    remove(target: Target, names: string[]): Promise<void>;
    read(): Promise<T>;
    committed(state: Snapshot): void;
}) {
    const { check, yaml, uploads, deleted, unchanged } = options;
    unchanged();
    if (before.issue) throw new Error(before.issue);
    if (check && !before.count) throw new Error('请添加测试点或上传数据包。');
    if (configStamp(baseline) !== configStamp(before) || (yaml === null) !== (before.yaml === null)) {
        throw new Error('其他窗口已修改评测配置，请先保留草稿并刷新页面核对。');
    }
    const target = await options.save();
    let expected: Snapshot = before;
    for (const [index, { file, entries, config }] of uploads.entries()) {
        unchanged();
        const receipt = await options.upload(target, file, index);
        const sizes = new Map(entries.map(f => [f.name, f.size]));
        if (!Array.isArray(receipt) || receipt.length !== sizes.size
            || receipt.some(f => sizes.get(f.name) !== f.size || !sizes.delete(f.name) || !(f.etag || f.lastModified))) {
            throw new Error('无法确认上传文件的版本，请核对后重试。');
        }
        expected = updateSnapshot(expected, receipt, [], config ? yaml : expected.yaml);
        options.committed(expected);
    }
    unchanged();
    if (deleted.length) {
        await options.remove(target, deleted);
        expected = updateSnapshot(expected, [], deleted);
        options.committed(expected);
    }
    const actual = await options.read();
    unchanged();
    if (actual.issue) throw new Error(actual.issue);
    if (!matchesSnapshot(expected, actual) || actual.yaml !== yaml || actual.count !== before.count) {
        throw new Error('服务器上的评测配置或测试数据已变化，请核对后重试。');
    }
    options.committed(actual);
    return { actual, target };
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

export function exactFilename(name: string, hydro: readonly [(v: string) => string, (v: string) => boolean, ...unknown[]],
    sanitize: (name: string) => string) {
    return hydro[1](name) && hydro[0](name) === name ? sanitize(name) : '';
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
    sanitize: (name: string) => string, limits = zipLimits,
    onChunk?: (name: string, chunk: Uint8Array) => void) {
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
        onChunk?.(entry.filename, new Uint8Array());
        await entry.getData!(new WritableStream<Uint8Array>({
            write(chunk) {
                size += chunk.byteLength;
                total += chunk.byteLength;
                if (total > limits.bytes) throw tooLarge();
                onChunk?.(entry.filename, chunk);
            },
        }), { checkSignature: true, useWebWorkers: false });
        if (size !== entry.uncompressedSize) throw new Error('ZIP 内文件大小不一致：' + entry.filename);
        files.push({ name: entry.filename, size });
    }
    return files;
}
