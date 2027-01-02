import {
    ContestModel, DomainModel, Handler, PERM, PRIV, PermissionError, ProblemModel, RecordModel, ValidationError,
} from 'hydrooj';
import type { Context } from 'hydrooj';
import { codeScope, readSharing, safeSource, type Sharing } from './practice';
import { cleanQuery } from './url-safe';

type EventDoc = NonNullable<Awaited<ReturnType<typeof ContestModel.get>>>;
type RecordDoc = NonNullable<Awaited<ReturnType<typeof RecordModel.get>>>;
type RecordPage = Handler & { rdoc: RecordDoc };
const sharedText = new WeakMap<Handler, string>();

export function policyOf(h: Handler) {
    return readSharing((h.domain as { sitojSharing?: Sharing }).sitojSharing);
}

export function scopeFor(h: Handler, event?: EventDoc) {
    const source = safeSource(h.domain._id, event);
    const extended = !!event && event.penaltySince && event.endAt > event.penaltySince;
    const policy = policyOf(h);
    if (source === 'contest' && (!event?.allowViewCode || ContestModel.isLocked(event)
        || event.keepScoreboardHidden)) policy.contest = false;
    return codeScope(source, policy, !!event && ContestModel.isDone(event), !!extended);
}

export class SharingHandler extends Handler {
    async prepare() {
        this.checkPriv(PRIV.PRIV_USER_PROFILE);
        this.checkPerm(PERM.PERM_EDIT_DOMAIN);
    }

    async get() {
        this.response.template = 'sitoj_sharing.html';
        this.response.body = { sharing: policyOf(this), saved: this.request.query.saved === '1' };
    }

    async post() {
        const fields = this.request.body;
        if (fields.confirm !== 'save') throw new ValidationError('confirm');
        const sitojSharing = readSharing({
            enabled: fields.enabled === 'on',
            homework: fields.homework === 'after',
            contest: fields.contest === 'after',
        });
        await DomainModel.edit(this.domain._id, { sitojSharing } as Parameters<typeof DomainModel.edit>[1]);
        this.response.redirect = this.url('sitoj_sharing', { query: cleanQuery({ saved: 1 }) });
    }
}

// Never change user permissions. An administrator's existing read rights and the
// author's own records stay with Hydro, as do all problem/contest access checks.
function privileged(h: Pick<Handler, 'user'>) {
    return h.user.hasPriv(PRIV.PRIV_READ_RECORD_CODE)
        || (h.user.hasPerm(PERM.PERM_EDIT_DOMAIN) && h.user.hasPerm(PERM.PERM_READ_RECORD_CODE));
}

// A delegated instructor can already have Hydro's read-all permission without
// being a team administrator. Only keep it for the activity they manage.
export function canReviewCode(h: Pick<Handler, 'user'>, event?: EventDoc, mixed = false) {
    if (privileged(h) || (event && h.user.own(event))) return true;
    if (mixed || !h.user.hasPriv(PRIV.PRIV_USER_PROFILE) || !h.user.hasPerm(PERM.PERM_READ_RECORD_CODE)) return false;
    return h.user.hasPerm(!event ? PERM.PERM_EDIT_PROBLEM
        : event.rule === 'homework' ? PERM.PERM_EDIT_HOMEWORK : PERM.PERM_EDIT_CONTEST);
}
export function canSeeEventCode(h: Handler, event: EventDoc) {
    return ContestModel.canShowRecord.call(h, event, false)
        && h.user.hasPerm(event.rule === 'homework' ? PERM.PERM_VIEW_HOMEWORK : PERM.PERM_VIEW_CONTEST)
        && (!event.assign?.length || event.assign.some(group => h.user.group?.includes(group)))
        && !ContestModel.isLocked(event) && (event.rule === 'homework' || event.allowViewCode);
}

async function prepareRecord(h: RecordPage) {
    const r = h.rdoc;
    if (!r || r.uid === h.user._id || privileged(h)) return;
    // Trial runs and data generation are private synthetic records in Hydro.
    if (r.contest && String(r.contest).startsWith('0'.repeat(23))) throw new PermissionError(PERM.PERM_READ_RECORD_CODE);
    const event = r.contest ? await ContestModel.get(r.domainId, r.contest) : undefined;
    if ((!r.contest || event) && canReviewCode(h, event || undefined)) return;
    const scope = scopeFor(h, event || undefined);
    const member = !r.contest && r.domainId === 'system'
        || scope.open && (await DomainModel.getMultiUserInDomain(r.domainId, {
            uid: { $in: [r.uid, h.user._id] }, join: true,
        }).project({ uid: 1 }).limit(2).toArray()).length === 2;
    const eligible = r.domainId === h.domain._id && h.user.hasPriv(PRIV.PRIV_USER_PROFILE) && member && scope.open
        && (!r.contest || (event && canSeeEventCode(h, event)))
        && !r.hackTarget && h.user.hasPerm(PERM.PERM_VIEW_RECORD);
    if (!eligible) {
        // Block downloads before the native handler can sign a link. Keep
        // ordinary verdicts visible, including records loaded from history.
        if (h.args.download || h.args.rev) throw new PermissionError(PERM.PERM_READ_RECORD_CODE);
        h.rdoc = { ...r, code: '', files: {}, compilerTexts: [] };
        return;
    }
    if (!h.args.rev && !h.args.download && r.code) sharedText.set(h, r.code);
}

export function installSharing(ctx: Context) {
    ctx.Route('sitoj_sharing', '/domain/code-sharing', SharingHandler);
    ctx.on('handler/before/RecordDetail#get', prepareRecord);
    ctx.on('handler/after/RecordDetail#get', (h: Handler) => {
        const text = sharedText.get(h);
        const { rdoc, pdoc, tdoc } = h.response.body || {};
        if (!text || !rdoc || !pdoc) return;
        // A participant can see an event-only problem through that event,
        // even when it is not listed in the practice library.
        const enrolled = tdoc?.docId && rdoc.contest && String(tdoc.docId) === String(rdoc.contest)
            && tdoc.pids?.includes(pdoc.docId) && (h as Handler & { tsdoc?: { attend?: number } }).tsdoc?.attend;
        if (!enrolled && !ProblemModel.canViewBy(pdoc, h.user)) return;
        // Only return source text after Hydro has authorized the record.
        // File attachments, compiler messages and revisions are never added.
        if (!rdoc.code) {
            h.response.body.rdoc = { ...rdoc, code: text };
            h.UiContext.sitSharedText = true;
        }
    });
    // Live updates need verdicts, not another student's code. The initial
    // detail request above remains the single place to open peer code.
    ctx.on('handler/create/ws', (h) => {
        if (h.constructor.name !== 'RecordDetailConnectionHandler' || !('sendUpdate' in h)) return;
        const connection = h as typeof h & { sendUpdate: (r: RecordDoc) => Promise<void> };
        const send = connection.sendUpdate.bind(connection);
        connection.sendUpdate = (r) => send(r.uid === h.user._id || privileged(h) ? r : { ...r, code: '', files: {}, compilerTexts: [] });
    });
}
