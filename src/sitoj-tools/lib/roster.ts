import { randomBytes } from 'node:crypto';
import { parseCsv, serializeCsv } from './csv';

export interface RosterUserRecord {
    _id: number;
    uname: string;
    mail: string;
    studentId?: string;
}

export interface DomainGroupRecord {
    name: string;
    uids: number[];
}

export interface RosterStore {
    findUserByStudentId(studentId: string): Promise<RosterUserRecord | null>;
    findUserByUsername(uname: string): Promise<RosterUserRecord | null>;
    findUserByEmail(mail: string): Promise<RosterUserRecord | null>;
    createUser(email: string, username: string, password: string): Promise<number>;
    setUserStudentId(uid: number, studentId: string): Promise<void>;
    setUserInDomain(domainId: string, uid: number, params: { join: boolean; displayName: string }): Promise<void>;
    listDomainGroups(domainId: string): Promise<DomainGroupRecord[]>;
    updateDomainGroup(domainId: string, name: string, uids: number[]): Promise<void>;
}

export interface ParsedRosterRow {
    line: number;
    studentId: string;
    name: string;
    group: string;
    displayName: string;
    password: string;
}

export interface RosterParseError {
    line: number;
    studentId: string;
    reason: string;
}

export interface ParsedRosterResult {
    rows: ParsedRosterRow[];
    errors: RosterParseError[];
}

export type RosterActionType = 'create_and_sync' | 'sync_existing' | 'blocked_permission' | 'error';

export interface RosterPlanItem {
    line: number;
    studentId: string;
    name: string;
    group: string;
    targetDisplayName: string;
    password: string;
    action: RosterActionType;
    existingUid?: number;
    existingUname?: string;
    email?: string;
    backfillStudentId?: boolean;
    reason?: string;
}

export interface RosterSyncPlan {
    domainId: string;
    items: RosterPlanItem[];
    summary: {
        total: number;
        toCreate: number;
        toSyncExisting: number;
        blockedPermission: number;
        errors: number;
    };
    canExecute: boolean;
}

export interface PlanRosterOptions {
    domainId: string;
    canCreateSystemUser: boolean;
    emailDomain?: string;
    defaultPassword?: string;
}

export interface CreatedCredential {
    studentId: string;
    username: string;
    email: string;
    displayName: string;
    group: string;
    password: string;
}

export interface RosterExecutionResult {
    created: number;
    syncedExisting: number;
    updatedGroups: string[];
    createdCredentials: CreatedCredential[];
    createdCredentialsCsv: string;
}

const STUDENT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,32}$/;
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

type RosterFieldKey = 'studentId' | 'name' | 'group' | 'displayName' | 'password';

const HEADER_ALIASES: Record<string, RosterFieldKey> = {
    studentid: 'studentId',
    student_id: 'studentId',
    sid: 'studentId',
    学号: 'studentId',
    name: 'name',
    realname: 'name',
    姓名: 'name',
    group: 'group',
    class: 'group',
    用户组: 'group',
    分组: 'group',
    班级: 'group',
    displayname: 'displayName',
    display_name: 'displayName',
    显示名: 'displayName',
    域内显示名: 'displayName',
    团队内显示名: 'displayName',
    座位队名: 'displayName',
    password: 'password',
    pwd: 'password',
    密码: 'password',
    初始密码: 'password',
};

function normalizeHeaderToken(token: string): string {
    return token.trim().toLowerCase().replace(/\s+/g, '');
}

function detectHeaderMapping(firstRow: string[]): Record<number, RosterFieldKey> | null {
    const mapping: Record<number, RosterFieldKey> = {};
    let recognized = 0;
    for (let idx = 0; idx < firstRow.length; idx += 1) {
        const key = HEADER_ALIASES[normalizeHeaderToken(firstRow[idx] ?? '')];
        if (key && !Object.values(mapping).includes(key)) {
            mapping[idx] = key;
            recognized += 1;
        }
    }
    const values = Object.values(mapping);
    if (recognized >= 2 && (values.includes('studentId') || values.includes('name'))) {
        return mapping;
    }
    return null;
}

/**
 * 生成标准花名册 CSV 模板（含 UTF-8 BOM 防 Excel 中文乱码、标准中文表头与示例行）。
 */
export function buildRosterTemplateCsv(): string {
    return serializeCsv(
        ['学号', '姓名', '分组', '团队内显示名', '初始密码'],
        [
            ['20260001', '张三', '1 班', '', ''],
            ['20260002', '李四', '竞赛组', 'A12-图灵打字机', ''],
        ],
        { bom: true },
    );
}

/**
 * 生成 10 位不包含易混淆字符（0/O/1/l/I）的随机初始密码。
 */
export function generateRandomPassword(length = 10): string {
    const bytes = randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i += 1) {
        out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
    }
    return out;
}

/**
 * 解析并校验花名册 CSV，支持中英文表头及无表头固定 5 列格式。
 */
export function parseRosterCsv(raw: string): ParsedRosterResult {
    let table: string[][];
    try {
        table = parseCsv(raw);
    } catch (err) {
        return {
            rows: [],
            errors: [{
                line: 1,
                studentId: '',
                reason: err instanceof Error ? err.message : 'CSV 解析失败',
            }],
        };
    }

    if (table.length === 0) {
        return { rows: [], errors: [] };
    }

    const headerMap = detectHeaderMapping(table[0]);
    const startIndex = headerMap ? 1 : 0;
    const rows: ParsedRosterRow[] = [];
    const errors: RosterParseError[] = [];
    const seenStudentIds = new Set<string>();

    for (let idx = startIndex; idx < table.length; idx += 1) {
        const cols = table[idx];
        if (cols.every((c) => c.trim() === '')) continue;

        const line = idx + 1;
        const record: Record<RosterFieldKey, string> = {
            studentId: '',
            name: '',
            group: '',
            displayName: '',
            password: '',
        };

        if (headerMap) {
            for (const [colIdxStr, fieldKey] of Object.entries(headerMap)) {
                const colIdx = Number(colIdxStr);
                record[fieldKey] = (cols[colIdx] ?? '').trim();
            }
        } else {
            record.studentId = (cols[0] ?? '').trim();
            record.name = (cols[1] ?? '').trim();
            record.group = (cols[2] ?? '').trim();
            record.displayName = (cols[3] ?? '').trim();
            record.password = (cols[4] ?? '').trim();
        }

        if (!record.studentId) {
            errors.push({ line, studentId: '', reason: '缺少必填字段：studentId（学号）' });
            continue;
        }
        if (!STUDENT_ID_PATTERN.test(record.studentId)) {
            errors.push({
                line,
                studentId: record.studentId,
                reason: '学号格式无效（仅支持 1~32 位字母、数字、下划线、横线或点）',
            });
            continue;
        }
        const normalizedSid = record.studentId.toLowerCase();
        if (seenStudentIds.has(normalizedSid)) {
            errors.push({
                line,
                studentId: record.studentId,
                reason: `CSV 中存在重复学号：${record.studentId}`,
            });
            continue;
        }
        seenStudentIds.add(normalizedSid);

        if (!record.name) {
            errors.push({ line, studentId: record.studentId, reason: '缺少必填字段：name（姓名）' });
            continue;
        }
        if (record.password && record.password.length < 6) {
            errors.push({
                line,
                studentId: record.studentId,
                reason: '初始密码长度至少为 6 位',
            });
            continue;
        }

        rows.push({
            line,
            studentId: record.studentId,
            name: record.name,
            group: record.group,
            displayName: record.displayName,
            password: record.password,
        });
    }

    return { rows, errors };
}

/**
 * 执行 Dry-run 预览：比对现有用户与权限，生成不写库的同步计划。
 */
export async function planRosterSync(
    raw: string,
    store: RosterStore,
    options: PlanRosterOptions,
): Promise<RosterSyncPlan> {
    const emailDomain = (options.emailDomain || 'sitoj.local').trim();
    const defaultPassword = (options.defaultPassword ?? '').trim();

    if (defaultPassword && defaultPassword.length < 6) {
        return {
            domainId: options.domainId,
            items: [{
                line: 0,
                studentId: '',
                name: '',
                group: '',
                targetDisplayName: '',
                password: '',
                action: 'error',
                reason: '统一默认初始密码长度至少为 6 位',
            }],
            summary: { total: 1, toCreate: 0, toSyncExisting: 0, blockedPermission: 0, errors: 1 },
            canExecute: false,
        };
    }

    const parsed = parseRosterCsv(raw);
    const items: RosterPlanItem[] = [];

    for (const err of parsed.errors) {
        items.push({
            line: err.line,
            studentId: err.studentId,
            name: '',
            group: '',
            targetDisplayName: '',
            password: '',
            action: 'error',
            reason: err.reason,
        });
    }

    for (const row of parsed.rows) {
        const targetDisplayName = row.displayName || row.name;
        const matchedBySid = await store.findUserByStudentId(row.studentId);
        const matched = matchedBySid ?? await store.findUserByUsername(row.studentId);

        if (matched?.studentId && matched.studentId.toLowerCase() !== row.studentId.toLowerCase()) {
            items.push({
                line: row.line, studentId: row.studentId, name: row.name, group: row.group,
                targetDisplayName, password: '', action: 'error',
                reason: `第 ${row.line} 行学号与已有账号不符，请核对后再同步。`,
            });
            continue;
        }
        if (matched) {
            items.push({
                line: row.line,
                studentId: row.studentId,
                name: row.name,
                group: row.group,
                targetDisplayName,
                password: '',
                action: 'sync_existing',
                existingUid: matched._id,
                existingUname: matched.uname,
                email: matched.mail,
                backfillStudentId: !matched.studentId,
            });
            continue;
        }

        const targetEmail = `${row.studentId}@${emailDomain}`;
        const emailConflict = await store.findUserByEmail(targetEmail);
        if (emailConflict) {
            items.push({
                line: row.line,
                studentId: row.studentId,
                name: row.name,
                group: row.group,
                targetDisplayName,
                password: '',
                action: 'error',
                email: targetEmail,
                reason: `占位邮箱 ${targetEmail} 已被用户 ${emailConflict.uname} 占用`,
            });
            continue;
        }

        if (!options.canCreateSystemUser) {
            items.push({
                line: row.line,
                studentId: row.studentId,
                name: row.name,
                group: row.group,
                targetDisplayName,
                password: '',
                action: 'blocked_permission',
                email: targetEmail,
                reason: '请联系系统管理员创建账号。',
            });
            continue;
        }

        items.push({
            line: row.line,
            studentId: row.studentId,
            name: row.name,
            group: row.group,
            targetDisplayName,
            password: row.password,
            action: 'create_and_sync',
            email: targetEmail,
        });
    }

    items.sort((a, b) => a.line - b.line);

    const summary = {
        total: items.length,
        toCreate: items.filter((i) => i.action === 'create_and_sync').length,
        toSyncExisting: items.filter((i) => i.action === 'sync_existing').length,
        blockedPermission: items.filter((i) => i.action === 'blocked_permission').length,
        errors: items.filter((i) => i.action === 'error').length,
    };

    const canExecute = (summary.toCreate + summary.toSyncExisting) > 0
        && summary.errors === 0
        && summary.blockedPermission === 0;

    return {
        domainId: options.domainId,
        items,
        summary,
        canExecute,
    };
}

/**
 * 执行经 Dry-run 校验通过的花名册同步计划。
 */
export async function executeRosterSync(
    plan: RosterSyncPlan,
    store: RosterStore,
    options: Pick<PlanRosterOptions, 'defaultPassword'> = {},
): Promise<RosterExecutionResult> {
    if (!plan.canExecute) {
        throw new Error('同步计划包含错误或无可执行记录，已拒绝执行');
    }

    const defaultPassword = (options.defaultPassword ?? '').trim();
    const createdCredentials: CreatedCredential[] = [];
    const groupMembersToAdd = new Map<string, number[]>();
    let created = 0;
    let syncedExisting = 0;

    for (const item of plan.items) {
        let uid: number;
        if (item.action === 'create_and_sync') {
            const email = item.email;
            if (!email) throw new Error(`第 ${item.line} 行缺少邮箱`);
            const password = item.password || defaultPassword || generateRandomPassword();
            uid = await store.createUser(email, item.studentId, password);
            created += 1;
            createdCredentials.push({
                studentId: item.studentId,
                username: item.studentId,
                email,
                displayName: item.targetDisplayName,
                group: item.group,
                password,
            });
        } else if (item.action === 'sync_existing' && typeof item.existingUid === 'number') {
            uid = item.existingUid;
            if (item.backfillStudentId) {
                await store.setUserStudentId(uid, item.studentId);
            }
            syncedExisting += 1;
        } else {
            continue;
        }

        // 不传递 role 字段，避免将域管理员/教师意外降权为 default
        await store.setUserInDomain(plan.domainId, uid, {
            join: true,
            displayName: item.targetDisplayName,
        });

        if (item.group) {
            const list = groupMembersToAdd.get(item.group) ?? [];
            list.push(uid);
            groupMembersToAdd.set(item.group, list);
        }
    }

    const updatedGroups: string[] = [];
    if (groupMembersToAdd.size > 0) {
        const existingGroups = await store.listDomainGroups(plan.domainId);
        const groupMap = new Map(existingGroups.map((g) => [g.name, g.uids]));

        for (const [groupName, addedUids] of groupMembersToAdd.entries()) {
            const currentUids = groupMap.get(groupName) ?? [];
            const merged = Array.from(new Set([...currentUids, ...addedUids]));
            await store.updateDomainGroup(plan.domainId, groupName, merged);
            updatedGroups.push(groupName);
        }
    }

    const createdCredentialsCsv = createdCredentials.length > 0
        ? serializeCsv(
            ['学号', '用户名', '邮箱', '团队内显示名', '分组', '初始密码'],
            createdCredentials.map((c) => [c.studentId, c.username, c.email, c.displayName, c.group, c.password]),
            { bom: true },
        )
        : '';

    return {
        created,
        syncedExisting,
        updatedGroups,
        createdCredentials,
        createdCredentialsCsv,
    };
}
