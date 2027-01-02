/**
 * 过滤传给 HydroOJ `h.url(..., { query })` 的查询参数对象：
 * HydroOJ 5.1.1 的 `server.ts` 会对 `kwargs.query` 中每个键直接调用 `.toString()`，
 * 传入 `undefined` 或 `null` 会触发 TypeError 500。
 */
export function cleanQuery(
    query?: Record<string, unknown> | null,
    options?: { omitEmpty?: boolean },
): Record<string, unknown> {
    if (!query || typeof query !== 'object') return {};
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        if (options?.omitEmpty && value === '') continue;
        out[key] = value;
    }
    return out;
}
