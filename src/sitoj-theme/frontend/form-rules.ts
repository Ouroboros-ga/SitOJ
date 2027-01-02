export interface FormFieldSnapshot {
    name: string;
    type: string;
    tagName: string;
    value: string;
    required?: boolean;
    disabled?: boolean;
    readOnly?: boolean;
    hidden?: boolean;
    min?: string;
    max?: string;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    label?: string;
    dataPickDate?: boolean;
    dataPickTime?: boolean;
    dataJson?: boolean;
    dataYaml?: boolean;
    fileCount?: number;
    checked?: boolean;
}

export interface FormValidationContext {
    pageName: string;
    formAction?: string;
    fields: FormFieldSnapshot[];
    submitterName?: string;
    submitterValue?: string;
}

export interface FormValidationIssue {
    fieldName: string;
    message: string;
}

export interface ParsedHydroError {
    summary: string;
    fieldErrors: FormValidationIssue[];
    errorName?: string;
}

const USERNAME_RE = /^(?:.{3,31}|[\u4E00-\u9FA5]{2})$/;
const EMAIL_RE = /^[\w.+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const DOMAIN_ID_RE = /^[a-zA-Z]\w{3,31}$/;
const PROBLEM_ID_STR_RE = /^(?:[a-z0-9]{1,10}-)?[a-z][a-z0-9]*$/i;
const PROBLEM_ID_NUM_RE = /^[0-9]+$/;
const INT_RE = /^[+-]?[0-9]+$/;
const UNSIGNED_INT_RE = /^(?:-0|\+?[0-9]+)$/;
const POSITIVE_INT_RE = /^\+?[1-9][0-9]*$/;
const DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const TIME_RE = /^(\d{1,2}):(\d{2})$/;

const FIELD_LABELS: Record<string, string> = {
    title: '标题',
    content: '内容',
    description: '详细说明',
    rule: '赛制',
    pids: '题目列表',
    pid: '题号',
    difficulty: '难度',
    beginAtDate: '开始日期',
    beginAtTime: '开始时间',
    endAtDate: '截止日期',
    endAtTime: '截止时间',
    penaltySinceDate: '截止日期',
    penaltySinceTime: '截止时间',
    duration: '比赛时长',
    extensionDays: '补交宽限天数',
    penaltyRules: '补交扣分规则',
    lock: '封榜时长',
    lockAt: '封榜时长',
    contestDuration: '个人作答时长',
    maintainer: '维护者',
    assign: '指定分组或成员',
    code: '邀请码/代码',
    langs: '语言限制',
    id: '团队 ID',
    name: '名称',
    bulletin: '团队公告',
    pin: '置顶权重',
    dag: '题单章节 JSON',
    uname: '用户名',
    mail: '邮箱',
    password: '密码',
    current: '当前密码',
    verifyPassword: '确认密码',
    lang: '编程语言',
    file: '上传文件',
};

const ERROR_FIELD_ALIAS: Record<string, string> = {
    endAtDate: 'penaltySinceDate',
    endAtTime: 'penaltySinceTime',
    lockAt: 'lock',
};

const HYDRO_ERROR_FALLBACKS: Record<string, string> = {
    UserNotFoundError: '用户不存在，请检查用户名或邮箱是否正确。',
    InvalidPasswordError: '密码错误，请重新输入。',
    VerifyPasswordError: '两次输入的密码不一致，请重新确认。',
    UserAlreadyExistError: '该邮箱或用户名已被注册。',
    DomainAlreadyExistError: '该团队 ID 已存在，请更换其他 ID。',
    ProblemAlreadyExistError: '该题号已存在，请更换其他题号。',
    ProblemNotFoundError: '指定的题目不存在或无权访问，请检查题号列表。',
    ContestNotFoundError: '指定的比赛或作业不存在。',
    CsrfTokenError: '页面安全校验失败（可能会话或来源地址异常），请刷新页面后重试。',
    PermissionError: '暂无访问权限，请联系团队管理员。',
    PrivilegeError: '当前账号暂无权限，请联系管理员。',
    InvalidJoinInvitationCodeError: '邀请码无效或已过期，请联系团队管理员。',
    FileTooLargeError: '上传的文件过大，请检查大小限制后重试。',
    InvalidOperationError: '当前状态不允许执行此操作。',
    BuiltinLoginError: '系统当前已禁用内置账号密码登录。',
    BlacklistedError: '该邮箱域名或内容已被系统限制。',
};

// Hydro reports its own operation limits as HTTP 403. Proxies may return 429.
export function rateLimitHint(status: number, error?: unknown): string | undefined {
    const detail = error && typeof error === 'object' ? error as { name?: unknown; message?: unknown } : undefined;
    const message = typeof error === 'string' ? error : detail?.message;
    if (status === 429 || detail?.name === 'OpcountExceededError'
        || (typeof message === 'string' && message.startsWith('Too frequent operations'))) {
        return '操作过于频繁，请稍后重试。';
    }
    return undefined;
}

function cleanLabel(field: FormFieldSnapshot | undefined, fallbackName: string): string {
    const raw = (field?.label ?? '').replace(/\s+/g, ' ').trim();
    if (raw) return raw;
    return FIELD_LABELS[fallbackName] ?? fallbackName;
}

function splitCommaList(val: string): string[] {
    return val
        .replace(/，/g, ',')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

export function validateTitle(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请填写标题。';
    if (val.length > 64) return '标题长度不能超过 64 个字符。';
    return null;
}

export function validateContent(val: string, maxLen = 65535, label = '内容'): string | null {
    const trimmed = val.trim();
    if (!trimmed) return `请填写${label}。`;
    if (trimmed.length > maxLen) return `${label}长度不能超过 ${maxLen} 个字符。`;
    return null;
}

export function validateUsername(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请填写用户名。';
    if (!USERNAME_RE.test(trimmed)) {
        return '用户名需为 3~31 个字符，或 2 个汉字。';
    }
    return null;
}

export function validateEmail(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请填写邮箱地址。';
    if (!EMAIL_RE.test(trimmed)) {
        return '请输入有效的邮箱地址（例如 user@example.com）。';
    }
    return null;
}

export function validatePassword(val: string): string | null {
    if (!val) return '请填写密码。';
    if (val.length < 6) return '密码长度至少为 6 位。';
    if (val.length > 255) return '密码长度不能超过 255 位。';
    return null;
}

export function validateDomainId(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请填写团队 ID。';
    if (val !== trimmed) return '团队 ID 首尾不能包含空格。';
    if (trimmed.length < 4 || trimmed.length > 32) {
        return '团队 ID 长度需为 4~32 个字符。';
    }
    if (!/^[a-zA-Z]/.test(trimmed)) {
        return '团队 ID 必须以英文字母开头，不能以数字或下划线开头。';
    }
    if (!DOMAIN_ID_RE.test(trimmed)) {
        return '团队 ID 仅支持英文字母、数字和下划线（A-Z、a-z、0-9、_）。';
    }
    return null;
}

export function validateProblemId(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (PROBLEM_ID_NUM_RE.test(trimmed)) {
        return Number.isSafeInteger(Number(trimmed)) ? null : '题号数字超出有效范围。';
    }
    if (!PROBLEM_ID_STR_RE.test(trimmed)) {
        return '题号格式无效（支持数字或如 P1001、abc-a 等字母数字组合）。';
    }
    return null;
}

export function validateInt(val: string): string | null {
    const trimmed = val.trim();
    if (!INT_RE.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
        return '请输入有效的整数。';
    }
    return null;
}

export function validateUnsignedInt(val: string): string | null {
    const trimmed = val.trim();
    if (!UNSIGNED_INT_RE.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
        return '请输入大于或等于 0 的整数。';
    }
    return null;
}

export function validatePositiveInt(val: string, max?: number): string | null {
    const trimmed = val.trim();
    const num = Number(trimmed);
    if (!POSITIVE_INT_RE.test(trimmed) || !Number.isSafeInteger(num)) {
        return '请输入大于 0 的整数。';
    }
    if (max !== undefined && num > max) {
        return `请输入 1~${max} 之间的整数。`;
    }
    return null;
}

export function validateFloat(
    val: string,
    opts?: { min?: number; gt?: number; max?: number },
): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请输入有效的数字。';
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return '请输入有效的数字。';
    if (opts?.gt !== undefined && !(num > opts.gt)) {
        return `数值必须大于 ${opts.gt}。`;
    }
    if (opts?.min !== undefined && num < opts.min) {
        return `数值不能小于 ${opts.min}。`;
    }
    if (opts?.max !== undefined && num > opts.max) {
        return `数值不能大于 ${opts.max}。`;
    }
    return null;
}

export function validateDate(val: string): string | null {
    const trimmed = val.trim();
    const m = DATE_RE.exec(trimmed);
    if (!m) return '请输入有效日期，格式为 YYYY-MM-DD（如 2026-12-22）。';
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
        return '请输入真实有效的日历日期（月份 1~12，日期 1~31）。';
    }
    const dt = new Date(Date.UTC(year, month - 1, day));
    if (
        dt.getUTCFullYear() !== year
        || dt.getUTCMonth() !== month - 1
        || dt.getUTCDate() !== day
    ) {
        return '请输入真实有效的日历日期（例如不存在 2 月 30 日）。';
    }
    return null;
}

export function validateTime(val: string): string | null {
    const trimmed = val.trim();
    const m = TIME_RE.exec(trimmed);
    if (!m) return '请输入有效时间，格式为 HH:MM（如 09:00）。';
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return '请输入有效时间（小时 00~23，分钟 00~59）。';
    }
    return null;
}

export function parseDateTimeMs(dateStr: string, timeStr: string): number | null {
    if (validateDate(dateStr) !== null || validateTime(timeStr) !== null) return null;
    const dm = DATE_RE.exec(dateStr.trim());
    const tm = TIME_RE.exec(timeStr.trim());
    if (!dm || !tm) return null;
    return Date.UTC(
        Number(dm[1]),
        Number(dm[2]) - 1,
        Number(dm[3]),
        Number(tm[1]),
        Number(tm[2]),
    );
}

export function validateNumericArray(val: string): string | null {
    const items = splitCommaList(val);
    if (items.length === 0) return null;
    for (const item of items) {
        const num = Number(item);
        if (!Number.isFinite(num) || !INT_RE.test(item)) {
            return `包含无效数字「${item}」，请使用逗号分隔的数字 UID。`;
        }
    }
    return null;
}

export function validateProblemIdList(val: string): string | null {
    const items = splitCommaList(val);
    if (items.length === 0) {
        return '请至少填写一个题目编号，多个题号用逗号分隔。';
    }
    for (const item of items) {
        const num = Number(item);
        const isPosInt = POSITIVE_INT_RE.test(item) && Number.isSafeInteger(num);
        const isStrPid = PROBLEM_ID_STR_RE.test(item);
        if (!isPosInt && !isStrPid) {
            return `题目编号「${item}」格式无效，请使用逗号分隔的有效题号。`;
        }
    }
    return null;
}

export function validateJsonText(val: string): string | null {
    try {
        JSON.parse(val);
        return null;
    } catch (err) {
        const detail = err instanceof Error ? err.message : '语法错误';
        return `JSON 格式错误：${detail}`;
    }
}

export function validateTrainingDag(val: string): string | null {
    const trimmed = val.trim();
    if (!trimmed) return '请填写题单章节（JSON）。';
    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch (err) {
        const detail = err instanceof Error ? err.message : '语法错误';
        return `题单章节 JSON 格式错误：${detail}`;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
        return '题单章节必须是非空的 JSON 数组。';
    }
    let totalPids = 0;
    for (const node of parsed) {
        if (node && typeof node === 'object' && Array.isArray((node as { pids?: unknown }).pids)) {
            totalPids += (node as { pids: unknown[] }).pids.length;
        }
    }
    if (totalPids === 0) {
        return '请至少在题单章节中指定一道题目（pids 不能为空）。';
    }
    return null;
}

function isLoginForm(ctx: FormValidationContext): boolean {
    if (ctx.pageName === 'user_login') return true;
    const action = (ctx.formAction ?? '').trim();
    if (!action) return false;
    try {
        const path = action.split('?')[0].split('#')[0];
        return path === '/login' || path.endsWith('/login');
    } catch {
        return false;
    }
}

function isValidHttpUrl(val: string): boolean {
    try {
        const u = new URL(val.trim());
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
        return false;
    }
}

function addIssue(issues: FormValidationIssue[], seen: Set<string>, fieldName: string, message: string | null): void {
    if (!message || seen.has(fieldName)) return;
    seen.add(fieldName);
    issues.push({ fieldName, message });
}

export function validateFormFields(ctx: FormValidationContext): FormValidationIssue[] {
    if (ctx.submitterValue === 'delete') return [];

    const activeFields = ctx.fields.filter((f) => !f.disabled && f.name);
    const byName = new Map<string, FormFieldSnapshot>();
    for (const f of activeFields) {
        if (!byName.has(f.name)) byName.set(f.name, f);
    }

    const issues: FormValidationIssue[] = [];
    const seen = new Set<string>();
    const add = (name: string, msg: string | null) => addIssue(issues, seen, name, msg);

    // 第一层：通用 HTML 与 HydroOJ 控件属性约束
    for (const field of activeFields) {
        const label = cleanLabel(field, field.name);
        const type = field.type.toLowerCase();
        const tag = field.tagName.toLowerCase();
        const rawVal = field.value ?? '';
        const trimmed = rawVal.trim();

        if (field.required) {
            if (type === 'checkbox') {
                if (!field.checked) add(field.name, `请勾选「${label}」。`);
            } else if (type === 'file') {
                if ((field.fileCount ?? 0) === 0) add(field.name, `请选择「${label}」。`);
            } else if (tag === 'select') {
                if (!trimmed) add(field.name, `请选择「${label}」。`);
            } else if (!trimmed) {
                add(field.name, `请填写「${label}」。`);
            }
        }

        if (!trimmed) continue;

        if (type === 'email') {
            add(field.name, validateEmail(trimmed));
        } else if (type === 'url' && !isValidHttpUrl(trimmed)) {
            add(field.name, `「${label}」需为有效的 http/https 链接。`);
        } else if (type === 'number') {
            const num = Number(trimmed);
            if (!Number.isFinite(num)) {
                add(field.name, `「${label}」必须为有效数字。`);
            } else {
                if (field.min !== undefined && field.min !== '' && Number.isFinite(Number(field.min)) && num < Number(field.min)) {
                    add(field.name, `「${label}」不能小于 ${field.min}。`);
                }
                if (field.max !== undefined && field.max !== '' && Number.isFinite(Number(field.max)) && num > Number(field.max)) {
                    add(field.name, `「${label}」不能大于 ${field.max}。`);
                }
            }
        }

        if (typeof field.minLength === 'number' && field.minLength > 0 && rawVal.length < field.minLength) {
            add(field.name, `「${label}」长度至少为 ${field.minLength} 个字符。`);
        }
        if (typeof field.maxLength === 'number' && field.maxLength > 0 && rawVal.length > field.maxLength) {
            add(field.name, `「${label}」长度不能超过 ${field.maxLength} 个字符。`);
        }
        if (field.pattern) {
            try {
                const re = new RegExp(`^(?:${field.pattern})$`);
                if (!re.test(rawVal)) {
                    add(field.name, `「${label}」格式不符合要求。`);
                }
            } catch {
                // 忽略无效 pattern
            }
        }
        if (field.dataPickDate) add(field.name, validateDate(trimmed));
        if (field.dataPickTime) add(field.name, validateTime(trimmed));
        if (field.dataJson) add(field.name, validateJsonText(trimmed));
    }

    // 第二层：HydroOJ 页面级与跨字段业务校验规则
    const page = ctx.pageName;
    const valOf = (name: string): string => byName.get(name)?.value ?? '';
    const hasField = (name: string): boolean => byName.has(name);

    if (page === 'contest_create' || page === 'contest_edit') {
        if (hasField('rule') && !valOf('rule').trim()) add('rule', '请选择比赛赛制。');
        if (hasField('title')) add('title', validateTitle(valOf('title')));
        if (hasField('beginAtDate')) {
            const d = valOf('beginAtDate').trim();
            add('beginAtDate', d ? validateDate(d) : '请填写开始日期。');
        }
        if (hasField('beginAtTime')) {
            const t = valOf('beginAtTime').trim();
            add('beginAtTime', t ? validateTime(t) : '请填写开始时间。');
        }
        if (hasField('duration')) {
            const d = valOf('duration').trim();
            add('duration', d ? validateFloat(d, { gt: 0 }) : '请填写比赛时长（小时）。');
        }
        if (hasField('pids')) add('pids', validateProblemIdList(valOf('pids')));
        if (hasField('content')) add('content', validateContent(valOf('content'), 65535, '比赛说明'));
        if (hasField('maintainer') && valOf('maintainer').trim()) {
            add('maintainer', validateNumericArray(valOf('maintainer')));
        }
        const lockVal = valOf('lock').trim();
        if (hasField('lock') && lockVal) {
            add('lock', validateUnsignedInt(lockVal));
        }
        const contestDurationVal = valOf('contestDuration').trim();
        if (hasField('contestDuration') && contestDurationVal) {
            add('contestDuration', validateFloat(contestDurationVal, { gt: 0 }));
        }
        if (
            hasField('lock')
            && hasField('contestDuration')
            && Number(lockVal) > 0
            && Number(contestDurationVal) > 0
        ) {
            add('lock', '封榜时长与弹性赛制个人时长不能同时设置。');
        }
        if (valOf('permission') === 'assign' && hasField('assign') && !valOf('assign').trim()) {
            add('assign', '请填写允许参赛的分组或用户编号。');
        }
    } else if (page === 'homework_create' || page === 'homework_edit') {
        if (hasField('title')) add('title', validateTitle(valOf('title')));
        if (hasField('beginAtDate')) {
            const d = valOf('beginAtDate').trim();
            add('beginAtDate', d ? validateDate(d) : '请填写开始日期。');
        }
        if (hasField('beginAtTime')) {
            const t = valOf('beginAtTime').trim();
            add('beginAtTime', t ? validateTime(t) : '请填写开始时间。');
        }
        if (hasField('penaltySinceDate')) {
            const d = valOf('penaltySinceDate').trim();
            add('penaltySinceDate', d ? validateDate(d) : '请填写截止日期。');
        }
        if (hasField('penaltySinceTime')) {
            const t = valOf('penaltySinceTime').trim();
            add('penaltySinceTime', t ? validateTime(t) : '请填写截止时间。');
        }
        if (
            hasField('beginAtDate')
            && hasField('beginAtTime')
            && hasField('penaltySinceDate')
            && hasField('penaltySinceTime')
        ) {
            const startMs = parseDateTimeMs(valOf('beginAtDate'), valOf('beginAtTime'));
            const endMs = parseDateTimeMs(valOf('penaltySinceDate'), valOf('penaltySinceTime'));
            if (startMs !== null && endMs !== null && endMs <= startMs) {
                add('penaltySinceDate', '截止时间须晚于开始时间。');
            }
        }
        if (hasField('extensionDays')) {
            const ext = valOf('extensionDays').trim();
            add('extensionDays', ext ? validateFloat(ext, { min: 0 }) : '请填写补交宽限天数（无宽限请填 0）。');
        }
        if (hasField('penaltyRules')) {
            add('penaltyRules', validateContent(valOf('penaltyRules'), 65535, '补交扣分规则'));
        }
        if (hasField('pids')) add('pids', validateProblemIdList(valOf('pids')));
        if (hasField('content')) add('content', validateContent(valOf('content'), 65535, '作业说明'));
        if (hasField('maintainer') && valOf('maintainer').trim()) {
            add('maintainer', validateNumericArray(valOf('maintainer')));
        }
    } else if (page === 'problem_create' || page === 'problem_edit') {
        if (hasField('title')) add('title', validateTitle(valOf('title')));
        if (hasField('pid') && valOf('pid').trim()) {
            add('pid', validateProblemId(valOf('pid')));
        }
        if (hasField('difficulty') && valOf('difficulty').trim()) {
            add('difficulty', validatePositiveInt(valOf('difficulty'), 10));
        }
        if (hasField('content')) {
            add('content', validateContent(valOf('content'), 65535, '题目内容'));
        }
    } else if (page === 'domain_create') {
        if (hasField('id')) add('id', validateDomainId(valOf('id')));
        if (hasField('name')) add('name', validateTitle(valOf('name')));
        if (hasField('bulletin')) add('bulletin', validateContent(valOf('bulletin'), 65535, '团队公告'));
    } else if (page === 'training_create' || page === 'training_edit') {
        if (hasField('title')) add('title', validateTitle(valOf('title')));
        if (hasField('pin') && valOf('pin').trim()) {
            add('pin', validateUnsignedInt(valOf('pin')));
        }
        if (hasField('content')) {
            add('content', validateContent(valOf('content'), 500, '题单简介'));
        }
        if (hasField('description')) {
            add('description', validateContent(valOf('description'), 65535, '题单描述'));
        }
        if (hasField('dag')) {
            add('dag', validateTrainingDag(valOf('dag')));
        }
    } else if (page === 'discussion_create' || page === 'discussion_edit') {
        if (hasField('title')) add('title', validateTitle(valOf('title')));
        if (hasField('content')) add('content', validateContent(valOf('content'), 65535, '讨论内容'));
    } else if (
        page === 'discussion_detail'
        || ctx.submitterValue === 'reply'
        || ctx.submitterValue === 'tail_reply'
    ) {
        if (hasField('content')) add('content', validateContent(valOf('content'), 65535, '回复内容'));
    } else if (isLoginForm(ctx)) {
        if (hasField('uname') && !valOf('uname').trim()) {
            add('uname', '请填写学号、用户名或邮箱。');
        }
        if (hasField('password')) {
            add('password', validatePassword(valOf('password')));
        }
    } else if (page === 'user_register') {
        const isSingleStep = hasField('uname') && hasField('password');
        if (isSingleStep) {
            add('uname', validateUsername(valOf('uname')));
            add('password', validatePassword(valOf('password')));
            if (hasField('verifyPassword')) {
                const vp = valOf('verifyPassword');
                if (!vp) add('verifyPassword', '请再次输入密码以确认。');
                else if (vp !== valOf('password')) add('verifyPassword', '两次输入的密码不一致，请重新输入。');
            }
            const sid = valOf('studentId').trim();
            if (hasField('studentId') && sid && !/^[A-Za-z0-9_.-]{1,32}$/.test(sid)) {
                add('studentId', '学号仅支持 1~32 位字母、数字、下划线、横线或点。');
            }
            if (hasField('mail') && valOf('mail').trim()) {
                add('mail', validateEmail(valOf('mail')));
            }
        } else if (hasField('mail')) {
            add('mail', validateEmail(valOf('mail')));
        }
    } else if (page === 'user_lostpass') {
        if (hasField('mail')) add('mail', validateEmail(valOf('mail')));
    } else if (page === 'user_register_with_code') {
        const unameField = byName.get('uname');
        if (unameField && !unameField.readOnly) {
            add('uname', validateUsername(unameField.value));
        }
        if (hasField('password')) add('password', validatePassword(valOf('password')));
        if (hasField('verifyPassword')) {
            const vp = valOf('verifyPassword');
            if (!vp) add('verifyPassword', '请再次输入密码以确认。');
            else if (vp !== valOf('password')) add('verifyPassword', '两次输入的密码不一致，请重新输入。');
        }
    } else if (page === 'user_lostpass_with_code') {
        if (hasField('password')) add('password', validatePassword(valOf('password')));
        if (hasField('verifyPassword')) {
            const vp = valOf('verifyPassword');
            if (!vp) add('verifyPassword', '请再次输入密码以确认。');
            else if (vp !== valOf('password')) add('verifyPassword', '两次输入的密码不一致，请重新输入。');
        }
    } else if (page === 'home_security') {
        if (hasField('password') && hasField('verifyPassword')) {
            if (hasField('current') && !valOf('current')) {
                add('current', '请填写当前密码。');
            }
            add('password', validatePassword(valOf('password')));
            const vp = valOf('verifyPassword');
            if (!vp) add('verifyPassword', '请再次输入新密码以确认。');
            else if (vp !== valOf('password')) add('verifyPassword', '两次输入的新密码不一致。');
        }
        if (hasField('mail')) {
            add('mail', validateEmail(valOf('mail')));
        }
    } else if (
        page === 'problem_submit'
        || page === 'contest_detail_problem_submit'
        || page === 'homework_detail_problem_submit'
    ) {
        if (hasField('lang') && !valOf('lang').trim()) {
            add('lang', '请选择编程语言。');
        }
        const codeField = byName.get('code');
        const fileField = byName.get('file');
        const hasCode = Boolean(codeField && codeField.value.trim().length > 0);
        const hasFile = Boolean(fileField && (fileField.fileCount ?? 0) > 0);
        if (codeField && !hasCode && !hasFile) {
            add('code', '请粘贴提交代码，或选择要上传的代码文件。');
        }
    } else if (page === 'domain_join') {
        if (hasField('code') && !valOf('code').trim()) {
            add('code', '请填写团队邀请码。');
        }
    }

    return issues;
}

export function validateSingleField(
    ctx: FormValidationContext,
    fieldName: string,
): FormValidationIssue[] {
    return validateFormFields(ctx).filter((issue) => issue.fieldName === fieldName);
}

function formatTemplate(template: string, params: unknown[]): string {
    return template.replace(/\{(\d+)\}/g, (match, indexStr) => {
        const idx = Number(indexStr);
        if (idx >= 0 && idx < params.length && params[idx] !== undefined && params[idx] !== null) {
            return String(params[idx]);
        }
        return match;
    });
}

function mapServerField(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) return '';
    return ERROR_FIELD_ALIAS[name] ?? name;
}

function mapBusinessErrorField(
    errorName: string | undefined,
    availableFieldNames?: string[],
): string | null {
    if (!errorName) return null;
    const has = (name: string): boolean => !availableFieldNames || availableFieldNames.includes(name);
    let candidate: string | null = null;
    switch (errorName) {
    case 'InvalidPasswordError':
        if (availableFieldNames && availableFieldNames.includes('current') && !availableFieldNames.includes('uname')) {
            candidate = 'current';
        } else {
            candidate = 'password';
        }
        break;
    case 'UserNotFoundError':
        if (availableFieldNames && availableFieldNames.includes('mail') && !availableFieldNames.includes('uname')) {
            candidate = 'mail';
        } else {
            candidate = 'uname';
        }
        break;
    case 'VerifyPasswordError':
        candidate = 'verifyPassword';
        break;
    case 'UserAlreadyExistError':
        if (availableFieldNames && availableFieldNames.includes('mail')) {
            candidate = 'mail';
        } else if (availableFieldNames && availableFieldNames.includes('uname')) {
            candidate = 'uname';
        } else {
            candidate = 'mail';
        }
        break;
    case 'DomainAlreadyExistError':
        candidate = 'id';
        break;
    case 'ProblemAlreadyExistError':
        candidate = 'pid';
        break;
    case 'ProblemNotFoundError':
        candidate = 'pids';
        break;
    case 'InvalidJoinInvitationCodeError':
        candidate = 'code';
        break;
    case 'FileTooLargeError':
        candidate = 'file';
        break;
    default:
        return null;
    }
    if (candidate && has(candidate)) return candidate;
    return null;
}

export function parseHydroErrorPayload(
    payload: unknown,
    locales?: Record<string, string>,
    availableFieldNames?: string[],
): ParsedHydroError {
    if (!payload) {
        return { summary: '提交失败，请检查填写内容后重试。', fieldErrors: [] };
    }
    if (typeof payload === 'string') {
        const text = payload.trim();
        return {
            summary: text || '提交失败，请检查填写内容后重试。',
            fieldErrors: [],
        };
    }
    if (typeof payload !== 'object') {
        return { summary: '提交失败，请检查填写内容后重试。', fieldErrors: [] };
    }

    const record = payload as {
        name?: unknown;
        params?: unknown;
        error?: {
            name?: unknown;
            message?: unknown;
            params?: unknown;
        } | string;
        message?: unknown;
    };

    const err = record.error ?? record;
    const limit = rateLimitHint(0, err);
    if (limit) return { summary: limit, fieldErrors: [], errorName: 'OpcountExceededError' };
    if (typeof err === 'string') {
        const translated = locales?.[err] || err;
        return { summary: translated, fieldErrors: [] };
    }

    const errorName = typeof err.name === 'string' ? err.name : undefined;
    const rawMessage = typeof err.message === 'string' ? err.message : '';
    const rawParams = Array.isArray(err.params) ? err.params : [];

    // ValidationError：提取具体出错字段供页内高亮定位
    if (errorName === 'ValidationError') {
        const f1 = mapServerField(rawParams[0]);
        const f2 = mapServerField(rawParams[1]);
        const reason = typeof rawParams[2] === 'string' ? rawParams[2].trim() : '';
        const fieldErrors: FormValidationIssue[] = [];

        if (f1 && f2) {
            const l1 = FIELD_LABELS[f1] ?? f1;
            const l2 = FIELD_LABELS[f2] ?? f2;
            const msg = reason
                ? `「${l1}」或「${l2}」校验失败：${reason}`
                : `「${l1}」或「${l2}」格式不正确或相互冲突，请检查后重试。`;
            if (!availableFieldNames || availableFieldNames.includes(f1)) {
                fieldErrors.push({ fieldName: f1, message: msg });
            }
            if (!availableFieldNames || availableFieldNames.includes(f2)) {
                fieldErrors.push({ fieldName: f2, message: msg });
            }
            return { summary: msg, fieldErrors, errorName };
        }
        if (f1) {
            const l1 = FIELD_LABELS[f1] ?? f1;
            const msg = reason
                ? `「${l1}」校验失败：${reason}`
                : `「${l1}」填写有误或不符合要求，请修改后重试。`;
            if (!availableFieldNames || availableFieldNames.includes(f1)) {
                fieldErrors.push({ fieldName: f1, message: msg });
            }
            return { summary: msg, fieldErrors, errorName };
        }
    }

    let summary = '';
    if (rawMessage && locales?.[rawMessage]) {
        summary = formatTemplate(locales[rawMessage], rawParams);
    } else if (errorName && HYDRO_ERROR_FALLBACKS[errorName]) {
        summary = HYDRO_ERROR_FALLBACKS[errorName];
    } else if (rawMessage) {
        summary = rawParams.length > 0 ? formatTemplate(rawMessage, rawParams) : rawMessage;
        if (summary === rawMessage && rawParams.length > 0) {
            summary = `${rawMessage} (${rawParams.filter((p) => p !== null && p !== undefined).join(', ')})`;
        }
    } else if (errorName) {
        summary = '请核对填写内容后重试。';
    } else {
        summary = '提交失败，请检查填写内容后重试。';
    }

    const mappedField = mapBusinessErrorField(errorName, availableFieldNames);
    const fieldErrors = mappedField ? [{ fieldName: mappedField, message: summary }] : [];

    return { summary, fieldErrors, errorName };
}
