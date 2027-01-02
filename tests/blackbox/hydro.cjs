// A dedicated localhost mongod for every run. Never load the operator's Hydro configuration.
const { MongoMemoryServer } = require('mongodb-memory-server-core');
const { MongoClient } = require('mongodb');
const assert = require('node:assert/strict');
const { before, after } = require('node:test');
require('@hydrooj/register');
const routes = new Map();
let mongo, client, hydro, mixin;
const api = {};
after(async () => {
    await client?.close();
    await mongo?.stop();
});
before(async () => {
    assert.equal(require('hydrooj/package.json').version, '5.1.5');
    assert.equal(require('@hydrooj/ui-default/package.json').version, '4.59.2');
    mongo = await MongoMemoryServer.create({ binary: { version: '8.0.16' }, instance: { ip: '127.0.0.1' } });
    client = await MongoClient.connect(mongo.getUri());
    require('hydrooj/src/init');
    const { MongoService } = require('hydrooj/src/service/db');
    // Use the actual service's index creation, collections and ranked cursors, without its config loader.
    const db = Object.assign(Object.create(MongoService.prototype), { db: client.db('acceptance'), config: {}, client });
    app.provide('db', db);
    hydro = require('hydrooj');
    Object.assign(api, hydro);
    require('hydrooj/src/service/bus').apply(app);
    app.plugin(require('hydrooj/src/context').ApiMixin);
    app.inject(['$api'], ctx => { ctx.plugin(hydro.SystemModel); });
    await new Promise(resolve => app.inject(['model:system'], () => { resolve(); }));
    const { SystemModel: system, DomainModel: domains, UserModel: users, PRIV } = hydro;
    await system.set('server.login', true);
    await system.set('default.priv', PRIV.PRIV_USER_PROFILE);
    await system.set('session.keys', [require('node:crypto').randomUUID()]);
    for (const name of ['user', 'domain', 'opcount']) await require('hydrooj/src/model/' + name).apply(app);
    await users.create('guest@example.org', 'guest', 'local-only', 0, undefined, PRIV.PRIV_REGISTER_USER);
    await users.create('teacher@example.org', 'teacher', 'local-only', 2);
    for (const id of ['system', 'alpha', 'beta']) await domains.add(id, 2, id, '');
    await domains.addRole('alpha', 'guest', 0n);
    app.plugin(require('hydrooj/src/lib/i18n').I18nService);
    app.plugin(hydro.SettingService);
    app.plugin(hydro.SettingModel.SettingModelService);
    await new Promise(resolve => app.inject(['setting', 'model:setting'], () => { resolve(); }));
    const ctx = {
        Connection(name, path, Handler) { routes.set(path, { name, Handler }); },
        db, on: app.on.bind(app), injectUI() {}, inject() {},
        Route(name, path, Handler) { routes.set(path, { name, Handler }); },
    };
    // Register Hydro's real permission, pagination and rate-limit mixins without opening an HTTP listener.
    const server = {
        addHandlerLayer() {}, setDefaultContext() {}, addServerLayer() {}, addWSLayer() {}, addLayer() {},
        handlerMixin(methods) { mixin = methods; }, httpHandlerMixin() {}, wsHandlerMixin() {},
    };
    await require('hydrooj/src/service/server').apply({
        plugin() {}, i18n: app.i18n,
        inject: (_, setup) => setup({ server, on() {}, plugin() {}, inject() {} }),
    });
    assert.ok(mixin?.limitRate);
    await require('hydrooj/src/handler/user').apply({ ...ctx, oauth: { provide() {} } });
    for (const name of ['record', 'problem', 'training', 'home', 'discussion']) await require('hydrooj/src/handler/' + name).apply(ctx);
    await require('hydrooj/src/handler/contest').apply({
        ...ctx, worker: { addHandler() {} }, plugin: plugin => app.plugin(plugin),
        inject: (deps, apply) => new Promise(resolve => app.inject(deps, services => {
            apply({ Route: ctx.Route, scoreboard: services.scoreboard });
            resolve();
        })),
    });
    await require('../../src/sitoj-theme/index.ts').apply(ctx);
    await require('../../src/sitoj-tools/index.ts').apply(ctx);
});

async function request(path, { domainId = 'alpha', uid = 2, body, query = {}, params = {}, json = false, ip = '127.0.0.1' } = {}) {
    const { Handler = hydro.Handler } = routes.get(path) || {};
    const domain = await hydro.DomainModel.get(domainId);
    const user = await (await hydro.UserModel.getById(domainId, uid)).private();
    const h = new Handler({ session: {}, HydroContext: {
        args: { ...params, ...query, ...body, domainId }, request: { path, params, query, json, body: body || {}, ip, method: body ? 'post' : 'get', headers: {} },
        response: { body: {} }, UiContext: {},
    } }, app.extend({ domain }));
    return Object.assign(h, {
        user, domain, translate: key => key,
        renderHTML(template, data) {
            try { return require('./render.cjs').render(h, template, data); }
            catch (e) { console.error(e.message); throw e; }
        },
        checkPerm: mixin.checkPerm, checkPriv: mixin.checkPriv,
        limitRate: mixin.limitRate, paginate: mixin.paginate,
        url(name, args = {}) {
            const target = args.domainId || domainId;
            const prefix = target === 'system' ? '' : '/d/' + target;
            const route = [...routes].find(([, route]) => route.name === name)?.[0];
            const suffix = new URLSearchParams(args.query).toString();
            const path = route?.replace(/:(\w+)/g, (_, field) => encodeURIComponent(args[field]));
            return prefix + (path || '/' + ({ homepage: '', user_register: 'register' }[name] ?? name)) + (suffix ? '?' + suffix : '');
        },
    });
}

async function visit(path, options) {
    assert.ok(routes.has(path), path);
    const h = await request(path, options);
    if (!h.noCheckPermView && !h.user.hasPriv(hydro.PRIV.PRIV_VIEW_ALL_DOMAIN)) h.checkPerm(hydro.PERM.PERM_VIEW);
    await h.prepare?.(h.args);
    await h[h.request.method](h.args);
    return h;
}
// A real write rejection in the disposable database, without replacing any Hydro methods.
async function blockPublication(domainId, docId) {
    const validate = validator => client.db('acceptance').command({ collMod: 'document', validator });
    await validate({ $nor: [{ domainId, docId, hidden: false }] });
    return () => validate({});
}
module.exports = { api, blockPublication, request, visit, event: (...args) => app.serial(...args) };
