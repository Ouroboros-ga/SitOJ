export type TeamPreset = 'course' | 'team' | 'public';

/**
 * 与 HydroOJ 5.1.1 `@hydrooj/common/permission.ts` 严格对齐的权限位常量。
 * 保持 lib 层零 `hydrooj` 运行时依赖，便于本地 Node.js 22 独立单测。
 */
export const HYDRO_PERM = {
    PERM_NONE: 0n,
    PERM_VIEW: 1n << 0n,
    PERM_EDIT_DOMAIN: 1n << 1n,
    PERM_CREATE_PROBLEM: 1n << 4n,
    PERM_EDIT_PROBLEM: 1n << 5n,
    PERM_EDIT_PROBLEM_SELF: 1n << 6n,
    PERM_VIEW_PROBLEM: 1n << 7n,
    PERM_VIEW_PROBLEM_HIDDEN: 1n << 8n,
    PERM_SUBMIT_PROBLEM: 1n << 9n,
    PERM_READ_PROBLEM_DATA: 1n << 10n,
    PERM_READ_RECORD_CODE: 1n << 12n,
    PERM_REJUDGE_PROBLEM: 1n << 13n,
    PERM_REJUDGE: 1n << 14n,
    PERM_CREATE_PROBLEM_SOLUTION: 1n << 16n,
    PERM_VOTE_PROBLEM_SOLUTION: 1n << 17n,
    PERM_EDIT_PROBLEM_SOLUTION_SELF: 1n << 19n,
    PERM_DELETE_PROBLEM_SOLUTION_SELF: 1n << 21n,
    PERM_REPLY_PROBLEM_SOLUTION: 1n << 22n,
    PERM_EDIT_PROBLEM_SOLUTION_REPLY_SELF: 1n << 24n,
    PERM_DELETE_PROBLEM_SOLUTION_REPLY_SELF: 1n << 26n,
    PERM_VIEW_DISCUSSION: 1n << 27n,
    PERM_CREATE_DISCUSSION: 1n << 28n,
    PERM_EDIT_DISCUSSION_SELF: 1n << 31n,
    PERM_DELETE_DISCUSSION_SELF: 1n << 33n,
    PERM_REPLY_DISCUSSION: 1n << 34n,
    PERM_EDIT_DISCUSSION_REPLY_SELF: 1n << 36n,
    PERM_DELETE_DISCUSSION_REPLY_SELF: 1n << 39n,
    PERM_DELETE_DISCUSSION_REPLY_SELF_DISCUSSION: 1n << 40n,
    PERM_VIEW_CONTEST: 1n << 41n,
    PERM_VIEW_CONTEST_SCOREBOARD: 1n << 42n,
    PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD: 1n << 43n,
    PERM_CREATE_CONTEST: 1n << 44n,
    PERM_ATTEND_CONTEST: 1n << 45n,
    PERM_VIEW_TRAINING: 1n << 46n,
    PERM_CREATE_TRAINING: 1n << 47n,
    PERM_EDIT_TRAINING: 1n << 48n,
    PERM_EDIT_TRAINING_SELF: 1n << 49n,
    PERM_EDIT_CONTEST: 1n << 50n,
    PERM_EDIT_CONTEST_SELF: 1n << 51n,
    PERM_VIEW_HOMEWORK: 1n << 52n,
    PERM_VIEW_HOMEWORK_SCOREBOARD: 1n << 53n,
    PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD: 1n << 54n,
    PERM_CREATE_HOMEWORK: 1n << 55n,
    PERM_ATTEND_HOMEWORK: 1n << 56n,
    PERM_EDIT_HOMEWORK: 1n << 57n,
    PERM_EDIT_HOMEWORK_SELF: 1n << 58n,
    PERM_VIEW_RANKING: 1n << 59n,
    PERM_ADD_REACTION: 1n << 62n,
    PERM_VIEW_PROBLEM_SOLUTION_ACCEPT: 1n << 65n,
    PERM_VIEW_USER_PRIVATE_INFO: 1n << 67n,
    PERM_VIEW_HIDDEN_CONTEST: 1n << 68n,
    PERM_VIEW_HIDDEN_HOMEWORK: 1n << 69n,
    PERM_VIEW_RECORD: 1n << 70n,
} as const;

export const COURSE_STUDENT_PERM = (
    HYDRO_PERM.PERM_VIEW
    | HYDRO_PERM.PERM_VIEW_PROBLEM
    | HYDRO_PERM.PERM_SUBMIT_PROBLEM
    | HYDRO_PERM.PERM_VIEW_RECORD
    | HYDRO_PERM.PERM_VIEW_PROBLEM_SOLUTION_ACCEPT
    | HYDRO_PERM.PERM_CREATE_PROBLEM_SOLUTION
    | HYDRO_PERM.PERM_VOTE_PROBLEM_SOLUTION
    | HYDRO_PERM.PERM_EDIT_PROBLEM_SOLUTION_SELF
    | HYDRO_PERM.PERM_DELETE_PROBLEM_SOLUTION_SELF
    | HYDRO_PERM.PERM_REPLY_PROBLEM_SOLUTION
    | HYDRO_PERM.PERM_EDIT_PROBLEM_SOLUTION_REPLY_SELF
    | HYDRO_PERM.PERM_DELETE_PROBLEM_SOLUTION_REPLY_SELF
    | HYDRO_PERM.PERM_VIEW_DISCUSSION
    | HYDRO_PERM.PERM_CREATE_DISCUSSION
    | HYDRO_PERM.PERM_EDIT_DISCUSSION_SELF
    | HYDRO_PERM.PERM_DELETE_DISCUSSION_SELF
    | HYDRO_PERM.PERM_REPLY_DISCUSSION
    | HYDRO_PERM.PERM_ADD_REACTION
    | HYDRO_PERM.PERM_EDIT_DISCUSSION_REPLY_SELF
    | HYDRO_PERM.PERM_DELETE_DISCUSSION_REPLY_SELF
    | HYDRO_PERM.PERM_DELETE_DISCUSSION_REPLY_SELF_DISCUSSION
    | HYDRO_PERM.PERM_VIEW_CONTEST
    | HYDRO_PERM.PERM_VIEW_CONTEST_SCOREBOARD
    | HYDRO_PERM.PERM_ATTEND_CONTEST
    | HYDRO_PERM.PERM_VIEW_HOMEWORK
    | HYDRO_PERM.PERM_VIEW_HOMEWORK_SCOREBOARD
    | HYDRO_PERM.PERM_ATTEND_HOMEWORK
    | HYDRO_PERM.PERM_VIEW_TRAINING
    | HYDRO_PERM.PERM_VIEW_RANKING
);

export const TEAM_MEMBER_PERM = COURSE_STUDENT_PERM;

export const TEAM_SETTER_PERM = (
    TEAM_MEMBER_PERM
    | HYDRO_PERM.PERM_CREATE_PROBLEM
    | HYDRO_PERM.PERM_EDIT_PROBLEM
    | HYDRO_PERM.PERM_EDIT_PROBLEM_SELF
    | HYDRO_PERM.PERM_VIEW_PROBLEM_HIDDEN
    | HYDRO_PERM.PERM_READ_PROBLEM_DATA
    | HYDRO_PERM.PERM_REJUDGE_PROBLEM
    | HYDRO_PERM.PERM_VIEW_HIDDEN_CONTEST
    | HYDRO_PERM.PERM_VIEW_CONTEST_HIDDEN_SCOREBOARD
    | HYDRO_PERM.PERM_CREATE_CONTEST
    | HYDRO_PERM.PERM_EDIT_CONTEST
    | HYDRO_PERM.PERM_EDIT_CONTEST_SELF
    | HYDRO_PERM.PERM_VIEW_HIDDEN_HOMEWORK
    | HYDRO_PERM.PERM_VIEW_HOMEWORK_HIDDEN_SCOREBOARD
    | HYDRO_PERM.PERM_CREATE_HOMEWORK
    | HYDRO_PERM.PERM_EDIT_HOMEWORK
    | HYDRO_PERM.PERM_EDIT_HOMEWORK_SELF
    | HYDRO_PERM.PERM_CREATE_TRAINING
    | HYDRO_PERM.PERM_EDIT_TRAINING
    | HYDRO_PERM.PERM_EDIT_TRAINING_SELF
);

const TEAM_ID_RE = /^[a-zA-Z]\w{3,31}$/;
const INVITE_CODE_RE = /^[a-zA-Z0-9]{4,64}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export const TEAM_PRESET_LABELS: Record<TeamPreset, string> = {
    course: '课程教学（仅成员可见 + 自动生成邀请码）',
    team: '集训/出题（私有 + 禁止外部引用防泄题）',
    public: '公开团队（开放浏览与自助练习）',
};

export interface TeamJoinSettings {
    method: 1 | 2;
    role: string;
    group: string;
    expire: null;
    code?: string;
}

export interface TeamWizardInput {
    domainId?: string;
    name?: string;
    preset?: string;
    bulletin?: string;
    enableInviteCode?: boolean;
    inviteCode?: string;
    allowExternalShare?: boolean;
}

export interface TeamCreationPlan {
    domainId: string;
    name: string;
    preset: TeamPreset;
    presetLabel: string;
    bulletin: string;
    /** 为 null 时保留 Hydro 默认的 guest / default 权限（公开团队）。 */
    roles: Record<string, bigint> | null;
    joinSettings: TeamJoinSettings | null;
    share: string;
    isPrivate: boolean;
}

export function validateTeamId(rawId: string): string | null {
    const id = (rawId ?? '').trim();
    if (!id) return '请填写团队 ID。';
    if (rawId !== id) return '团队 ID 首尾不能包含空格。';
    if (id.toLowerCase() === 'system') return '团队 ID 不能使用系统保留名称 system。';
    if (id.length < 4 || id.length > 32) return '团队 ID 长度需为 4~32 个字符。';
    if (!/^[a-zA-Z]/.test(id)) return '团队 ID 必须以英文字母开头，不能以数字或下划线开头。';
    if (!TEAM_ID_RE.test(id)) return '团队 ID 仅支持英文字母、数字和下划线（A-Z、a-z、0-9、_）。';
    return null;
}

export function validateInviteCode(rawCode: string): string | null {
    const code = (rawCode ?? '').trim();
    if (!code) return '请填写邀请码（仅字母和数字，4~64 位）。';
    if (!INVITE_CODE_RE.test(code)) return '邀请码仅支持英文字母和数字，长度需为 4~64 位。';
    return null;
}

export function generateInviteCode(length = 8): string {
    const targetLen = Math.max(4, Math.min(64, Math.floor(length)));
    let result = '';
    for (let i = 0; i < targetLen; i += 1) {
        result += INVITE_ALPHABET[Math.floor(Math.random() * INVITE_ALPHABET.length)];
    }
    return result;
}

function defaultBulletinForPreset(preset: TeamPreset, name: string): string {
    if (preset === 'course') {
        return `### 欢迎加入「${name}」

本团队为课程教学空间，仅面向本班成员开放。

- 请在顶部菜单进入 **题单**、**作业** 与 **比赛** 完成课程练习。
- 如需补交或查看成绩，请留意任课教师通知。`;
    }
    if (preset === 'team') {
        return `### 「${name}」内部空间

本团队为集训队/出题组私有空间，题面与题单默认不对外公开。

- 请妥善保管内部题目与测试数据，避免在赛前外传。`;
    }
    return `### 欢迎来到「${name}」

这是一个开放的专题练习团队，欢迎大家交流讨论、共同进步。`;
}

export function buildTeamCreationPlan(
    input: TeamWizardInput,
): { ok: true; plan: TeamCreationPlan } | { ok: false; error: string; field?: string } {
    const domainIdRaw = typeof input.domainId === 'string' ? input.domainId : '';
    const idError = validateTeamId(domainIdRaw);
    if (idError) {
        return { ok: false, error: idError, field: 'domainId' };
    }
    const domainId = domainIdRaw.trim();

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name) {
        return { ok: false, error: '请填写团队名称。', field: 'name' };
    }
    if (name.length > 64) {
        return { ok: false, error: '团队名称长度不能超过 64 个字符。', field: 'name' };
    }

    const rawPreset = typeof input.preset === 'string' ? input.preset.trim() : 'course';
    if (rawPreset !== 'course' && rawPreset !== 'team' && rawPreset !== 'public') {
        return { ok: false, error: '请选择有效的团队场景预设。', field: 'preset' };
    }
    const preset: TeamPreset = rawPreset;

    const rawBulletin = typeof input.bulletin === 'string' ? input.bulletin.trim() : '';
    const bulletin = rawBulletin || defaultBulletinForPreset(preset, name);

    const enableInviteCode = input.enableInviteCode !== undefined
        ? Boolean(input.enableInviteCode)
        : (preset === 'course');

    let joinSettings: TeamJoinSettings | null = null;
    if (enableInviteCode) {
        const providedCode = typeof input.inviteCode === 'string' ? input.inviteCode.trim() : '';
        const code = providedCode || generateInviteCode(8);
        const codeError = validateInviteCode(code);
        if (codeError) {
            return { ok: false, error: codeError, field: 'inviteCode' };
        }
        const role = preset === 'course'
            ? 'student'
            : (preset === 'team' ? 'member' : 'default');
        joinSettings = {
            method: 2,
            role,
            group: '',
            expire: null,
            code,
        };
    } else if (preset === 'public') {
        joinSettings = {
            method: 1,
            role: 'default',
            group: '',
            expire: null,
        };
    }

    let roles: Record<string, bigint> | null = null;
    let share = '';
    let isPrivate = false;

    if (preset === 'course') {
        // guest 设为 0n 确保外部人员完全不可见；
        // default 与 student 均赋予标准学生权限，保证「花名册同步」导入（join: true 无自定义角色）与「邀请码加入」均立即可用。
        roles = {
            guest: HYDRO_PERM.PERM_NONE,
            default: COURSE_STUDENT_PERM,
            student: COURSE_STUDENT_PERM,
        };
        share = '';
        isPrivate = true;
    } else if (preset === 'team') {
        roles = {
            guest: HYDRO_PERM.PERM_NONE,
            default: TEAM_MEMBER_PERM,
            member: TEAM_MEMBER_PERM,
            setter: TEAM_SETTER_PERM,
        };
        // 严格禁止任何外部团队引用，防私有题泄题。
        share = '';
        isPrivate = true;
    } else {
        roles = null;
        share = input.allowExternalShare ? '*' : '';
        isPrivate = false;
    }

    return {
        ok: true,
        plan: {
            domainId,
            name,
            preset,
            presetLabel: TEAM_PRESET_LABELS[preset],
            bulletin,
            roles,
            joinSettings,
            share,
            isPrivate,
        },
    };
}

export function buildInviteShareText(teamName: string, joinUrl: string, inviteCode: string): string {
    return `请登录 SitOJ 后打开链接加入「${teamName}」团队：${joinUrl} ，团队邀请码：${inviteCode}`;
}
