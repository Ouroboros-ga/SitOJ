export interface PrefillParams {
    pids: string;
    pidCount: number;
    title: string;
}

const TEAM_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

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
