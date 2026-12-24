import { validateTrainingDag } from './form-rules';

export interface DomainPrefixInfo {
    domainId: string;
    prefix: string;
}

export interface PrefillParams {
    pids: string;
    pidCount: number;
    title: string;
}

const RESERVED_TRAINING_SEGMENTS = new Set(['create', 'edit', 'files', 'enroll', 'delete']);
const TEAM_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/**
 * 标准题单章节 JSON 模板（与 HydroOJ Training DAG 格式对齐，通过 validateTrainingDag 校验）。
 */
export const TRAINING_DAG_TEMPLATES = {
    single: JSON.stringify([
        {
            _id: 1,
            title: '第 1 章：基础练习',
            requireNids: [],
            pids: [1001, 1002],
        },
    ], null, 2),
    multi: JSON.stringify([
        {
            _id: 1,
            title: '第 1 章：基础练习',
            requireNids: [],
            pids: [1001, 1002],
        },
        {
            _id: 2,
            title: '第 2 章：进阶巩固',
            requireNids: [1],
            pids: [1003, 1004],
        },
    ], null, 2),
} as const;

export function extractDomainPrefix(pathname: string): DomainPrefixInfo {
    const cleanPath = (pathname || '/').split('?')[0].split('#')[0];
    const match = /^\/d\/([^/]+)(?:\/|$)/.exec(cleanPath);
    if (!match || !match[1]) {
        return { domainId: 'system', prefix: '' };
    }
    const domainId = decodeURIComponent(match[1]);
    return {
        domainId,
        prefix: `/d/${encodeURIComponent(domainId)}`,
    };
}

export function extractTrainingIdFromPath(pathname: string): string | null {
    const cleanPath = (pathname || '/').split('?')[0].split('#')[0];
    const match = /^(?:\/d\/[^/]+)?\/training\/([^/]+)(?:\/|$)/.exec(cleanPath);
    if (!match || !match[1]) return null;
    const segment = match[1].trim();
    if (!segment || RESERVED_TRAINING_SEGMENTS.has(segment.toLowerCase())) {
        return null;
    }
    return segment;
}

export function buildTrainingBridgeUrl(
    prefix: string,
    tid: string,
    targetType: 'contest' | 'homework',
): string {
    const safePrefix = prefix && prefix !== '/' ? prefix.replace(/\/+$/, '') : '';
    const params = new URLSearchParams();
    params.set('tid', tid.trim());
    params.set('targetType', targetType);
    return `${safePrefix}/domain/training-to-contest?${params.toString()}`;
}

export function buildPrefillCreateUrl(
    prefix: string,
    targetType: 'contest' | 'homework',
    pids: Array<string | number>,
    title?: string,
): string {
    const safePrefix = prefix && prefix !== '/' ? prefix.replace(/\/+$/, '') : '';
    const seen = new Set<string>();
    const cleanedPids: string[] = [];
    for (const raw of pids) {
        const token = String(raw).trim();
        if (!token || seen.has(token)) continue;
        seen.add(token);
        cleanedPids.push(token);
    }
    const params = new URLSearchParams();
    if (cleanedPids.length > 0) {
        params.set('sitoj_pids', cleanedPids.join(','));
    }
    const trimmedTitle = (title ?? '').trim();
    if (trimmedTitle) {
        params.set('sitoj_title', trimmedTitle);
    }
    const query = params.toString();
    return query
        ? `${safePrefix}/${targetType}/create?${query}`
        : `${safePrefix}/${targetType}/create`;
}

export function parsePrefillParams(search: string): PrefillParams | null {
    const rawSearch = (search || '').replace(/^\?/, '');
    if (!rawSearch) return null;
    const params = new URLSearchParams(rawSearch);
    const rawPids = params.get('sitoj_pids') || '';
    const seen = new Set<string>();
    const tokens: string[] = [];
    for (const part of rawPids.split(',')) {
        const token = part.trim();
        if (!token || seen.has(token)) continue;
        seen.add(token);
        tokens.push(token);
    }
    const title = (params.get('sitoj_title') || '').trim();
    if (tokens.length === 0 && !title) return null;
    return {
        pids: tokens.join(','),
        pidCount: tokens.length,
        title,
    };
}

export function formatAndValidateDagJson(
    raw: string,
): { ok: true; formatted: string; chapterCount: number; problemCount: number } | { ok: false; error: string } {
    const error = validateTrainingDag(raw);
    if (error) {
        return { ok: false, error };
    }
    const parsed = JSON.parse(raw.trim()) as Array<{ pids?: unknown[] }>;
    let problemCount = 0;
    for (const node of parsed) {
        if (node && typeof node === 'object' && Array.isArray(node.pids)) {
            problemCount += node.pids.length;
        }
    }
    return {
        ok: true,
        formatted: JSON.stringify(parsed, null, 2),
        chapterCount: parsed.length,
        problemCount,
    };
}

function randomSuffix(length = 4): string {
    let out = '';
    for (let i = 0; i < length; i += 1) {
        out += TEAM_ID_ALPHABET[Math.floor(Math.random() * TEAM_ID_ALPHABET.length)];
    }
    return out;
}

export function suggestTeamId(teamName: string, year?: number, randomSeed?: string): string {
    const yr = Number.isInteger(year) && year! >= 1970 && year! <= 9999
        ? year!
        : new Date().getFullYear();

    const cleanedSeed = (randomSeed ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '')
        .slice(0, 6);
    const suffix = cleanedSeed || randomSuffix(4);

    const ascii = (teamName || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_{2,}/g, '_');

    let prefix = 'team';
    if (ascii) {
        const leadingLetter = ascii.replace(/^[^a-z]+/, '');
        if (leadingLetter.length > 0) {
            prefix = leadingLetter.slice(0, 16).replace(/_+$/, '') || 'team';
        }
    }

    let candidate = `${prefix}_${yr}_${suffix}`
        .replace(/[^a-z0-9_]/g, '')
        .replace(/_{2,}/g, '_')
        .slice(0, 32)
        .replace(/_+$/, '');

    if (candidate.length < 4 || candidate.toLowerCase() === 'system' || !/^[a-z]/.test(candidate)) {
        candidate = `team_${yr}_${suffix}`.slice(0, 32);
    }
    return candidate;
}
