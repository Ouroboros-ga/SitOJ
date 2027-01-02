import { DomainModel, UserModel } from 'hydrooj';
import { syncJoinGroupAfterMutation } from './teacher-core';
import type { DomainJoinSettingsLike } from './teams-core';

type UserModelWithDelete = typeof UserModel & {
    delGroup?: (domainId: string, name: string) => Promise<unknown>;
};

const domainGroupLocks = new Map<string, Promise<unknown>>();

/**
 * 按 domainId 串行化进程内分组读写操作，避免整数组覆盖写入触发 Lost Update 竞态。
 */
export async function withDomainGroupLock<T>(domainId: string, task: () => Promise<T>): Promise<T> {
    const key = String(domainId || 'system').toLowerCase();
    const prev = domainGroupLocks.get(key) || Promise.resolve();
    const run = prev.then(task, task);
    const tail = run.then(() => undefined, () => undefined);
    domainGroupLocks.set(key, tail);
    try {
        return await run;
    } finally {
        if (domainGroupLocks.get(key) === tail) {
            domainGroupLocks.delete(key);
        }
    }
}

/**
 * 按 HydroOJ 5.1.5 语义删除分组：优先调用 UserModel.delGroup，缺省时用 updateGroup(domainId, name, []) 兜底。
 */
export async function deleteDomainGroup(domainId: string, groupName: string): Promise<void> {
    const um = UserModel as UserModelWithDelete;
    if (typeof um.delGroup === 'function') {
        await um.delGroup(domainId, groupName);
    } else {
        await UserModel.updateGroup(domainId, groupName, []);
    }
}

/**
 * 分组重命名或删除（含清空最后一名成员导致空组移除）后，同步更新或清空 domain._join.group。
 */
export async function syncDomainJoinGroup(
    domainId: string,
    mutation: { type: 'rename'; oldName: string; newName: string } | { type: 'delete'; name: string },
): Promise<boolean> {
    const freshDomain = await DomainModel.get(domainId);
    if (!freshDomain) return false;
    const currentJoin = (freshDomain as { _join?: DomainJoinSettingsLike | null })._join ?? null;
    const synced = syncJoinGroupAfterMutation(currentJoin, mutation);
    if (!synced.changed) return false;
    await DomainModel.edit(domainId, { _join: synced._join } as Parameters<typeof DomainModel.edit>[1]);
    return true;
}
