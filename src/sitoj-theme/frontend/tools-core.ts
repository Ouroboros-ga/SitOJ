import {
    computeEqualWeights,
    detectMixedScoringRules,
    summarizeWeightTotal,
    type MixedScoringReport,
    type WeightSummary,
} from '../../sitoj-tools/lib/grade';
import { suggestTeamId } from './ux-helpers-core';

export { computeEqualWeights, detectMixedScoringRules, suggestTeamId, summarizeWeightTotal };
export type { MixedScoringReport, WeightSummary };

const TEAM_ID_RE = /^[a-zA-Z]\w{3,31}$/;
const INVITE_RE = /^[a-zA-Z0-9]{4,64}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateRandomCode(length = 8, alphabet = INVITE_ALPHABET): string {
    const target = Math.max(4, Math.min(64, Math.floor(length)));
    let out = '';
    for (let i = 0; i < target; i += 1) {
        out += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return out;
}

export function hasUnclosedCsvQuote(text: string): boolean {
    let inQuotes = false;
    for (let i = 0; i < text.length; i += 1) {
        if (text[i] === '"') {
            if (inQuotes && text[i + 1] === '"') {
                i += 1;
            } else {
                inQuotes = !inQuotes;
            }
        }
    }
    return inQuotes;
}

export function countNonEmptyLines(text: string): number {
    return text
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
        .filter((line) => line.trim().length > 0).length;
}

export function validateRosterCsvInput(raw: string): string {
    const val = (raw || '').replace(/^\uFEFF/, '');
    if (!val.trim()) return '请先拖入 CSV 文件或在文本框中粘贴花名册内容。';
    if (hasUnclosedCsvQuote(val)) return 'CSV 内容存在未闭合的双引号，请检查后重试。';
    return '';
}

export function validateRosterPasswordInput(raw: string): string {
    const val = (raw || '').trim();
    if (val && val.length < 6) return '初始密码至少需要 6 位，留空可自动生成。';
    return '';
}

export function validateGradeWeightInput(raw: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) return '请填写非负数字。';
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) return '权重须大于或等于 0。';
    return '';
}

export function validateTeamWizardFields(fields: {
    name: string;
    domainId: string;
    enableInviteCode: boolean;
    inviteCode: string;
}): { name: string; domainId: string; inviteCode: string } {
    const name = (fields.name || '').trim();
    let nameErr = '';
    if (!name) nameErr = '请填写团队名称。';
    else if (name.length > 64) nameErr = '团队名称长度不能超过 64 个字符。';

    const id = (fields.domainId || '').trim();
    let idErr = '';
    if (!id) idErr = '请填写团队 ID。';
    else if (id.toLowerCase() === 'system') idErr = '团队 ID 不能使用系统保留名称 system。';
    else if (id.length < 4 || id.length > 32) idErr = '团队 ID 长度需为 4~32 个字符。';
    else if (!/^[a-zA-Z]/.test(id)) idErr = '团队 ID 必须以英文字母开头。';
    else if (!TEAM_ID_RE.test(id)) idErr = '仅支持英文字母、数字和下划线。';

    let inviteErr = '';
    if (fields.enableInviteCode) {
        const code = (fields.inviteCode || '').trim();
        if (code && !INVITE_RE.test(code)) {
            inviteErr = '邀请码仅支持英文字母和数字，长度 4~64 位。';
        }
    }

    return { name: nameErr, domainId: idErr, inviteCode: inviteErr };
}

export function describeTeamWizardPreview(options: {
    preset: string;
    enableInviteCode: boolean;
    allowExternalShare: boolean;
}): { visibility: string; roles: string; join: string; share: string } {
    const { preset, enableInviteCode, allowExternalShare } = options;
    return {
        visibility: preset === 'public' ? '公开（可浏览练习）' : '仅本团队可见',
        roles: preset === 'public' ? '平台默认角色' : preset === 'team' ? '成员、出题人' : '学生',
        join: enableInviteCode
            ? '凭邀请码加入'
            : preset === 'public' ? '登录后自主加入' : '管理员添加',
        share: preset === 'public' && allowExternalShare ? '允许所有团队引用' : '仅本团队使用',
    };
}

/**
 * 构造从题单桥接页跳转至统一三步发布向导的 URL（支持同团队与跨团队带入已选题目与标题）。
 */
export function buildUnifiedPublishWizardUrl(options: {
    sourceDomainId: string;
    targetDomainId: string;
    targetType: 'homework' | 'contest';
    selectedDocIds: Array<string | number>;
    title?: string;
}): string {
    const ids = Array.from(new Set(
        options.selectedDocIds.map((v) => String(v).trim()).filter(Boolean),
    ));
    const params = new URLSearchParams();
    params.set('sitoj_pids', ids.join(','));
    if (options.sourceDomainId && options.sourceDomainId.toLowerCase() !== options.targetDomainId.toLowerCase()) {
        params.set('sitoj_source', options.sourceDomainId);
    }
    if (options.title && options.title.trim()) {
        params.set('sitoj_title', options.title.trim());
    }
    const prefix = options.targetDomainId && options.targetDomainId !== 'system'
        ? `/d/${encodeURIComponent(options.targetDomainId)}`
        : '';
    return `${prefix}/${options.targetType}/create?${params.toString()}`;
}

export function validateBridgeClientForm(input: {
    selectedCount: number;
    title: string;
    targetType: 'homework' | 'contest';
    beginAt: string;
    endAt: string;
    durationHours: string;
}): { field: string; message: string } | null {
    if (input.selectedCount <= 0) {
        return { field: 'selection', message: '请至少选择一道题。' };
    }
    if (!input.title.trim()) {
        return { field: 'title', message: '请填写比赛或作业名称。' };
    }
    if (!input.beginAt.trim()) {
        return { field: 'beginAt', message: '请填写开始时间。' };
    }
    if (input.targetType === 'homework') {
        if (!input.endAt.trim()) {
            return { field: 'endAt', message: '请填写作业截止时间。' };
        }
        if (input.endAt <= input.beginAt) {
            return { field: 'endAt', message: '截止时间须晚于开始时间。' };
        }
    } else {
        const dur = Number(input.durationHours);
        if (!Number.isFinite(dur) || dur <= 0 || dur > 720) {
            return { field: 'durationHours', message: '比赛时长须大于 0 且不超过 720 小时。' };
        }
    }
    return null;
}
