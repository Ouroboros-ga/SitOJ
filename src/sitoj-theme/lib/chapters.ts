export interface Chapter {
    _id: number;
    title: string;
    pids: (string | number)[];
    requireNids: number[];
}

// Hydro evaluates prerequisites in chapter order. Forward references make
// completed chapters stay locked, even if both identifiers exist.
export function chapterError(chapters: Chapter[]): string {
    if (!Array.isArray(chapters) || !chapters.length) return '请至少添加一个章节。';
    const seen = new Set<number>();
    for (const [i, chapter] of chapters.entries()) {
        const name = `第 ${i + 1} 章`;
        if (!Number.isSafeInteger(chapter?._id) || chapter._id < 1 || seen.has(chapter._id)) {
            return name + '的编号重复或无效，请修改章节编号。';
        }
        if (typeof chapter.title !== 'string' || !chapter.title.trim()) return '请填写' + name + '的名称。';
        if (!Array.isArray(chapter.pids) || !chapter.pids.length) return '请为' + name + '选择题目。';
        if (chapter.pids.some(p => typeof p === 'number' ? !Number.isSafeInteger(p) || p < 1 : typeof p !== 'string' || !p.trim())) {
            return name + '的题目编号无效。';
        }
        if (!Array.isArray(chapter.requireNids) || chapter.requireNids.some(id => !seen.has(id))) {
            return name + '的前置章节必须排在本章之前。';
        }
        seen.add(chapter._id);
    }
    return '';
}
