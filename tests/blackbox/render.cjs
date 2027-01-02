const nj = require('nunjucks');
const path = require('node:path');
const { api } = require('./hydro.cjs');

// Render actual page content and forms without global navigation and sidebars.
const templates = path.join(path.dirname(require.resolve('@hydrooj/ui-default/package.json')), 'templates');
const imports = require('node:fs').readFileSync(path.join(templates, 'layout/html5.html'), 'utf8')
    .split('<!DOCTYPE')[0];
function render(h, template = h.response.template, data = h.response.body) {
    require('@hydrooj/ui-default/backendlib/template');
    const markdown = require('@hydrooj/ui-default/backendlib/markdown');
    const env = new nj.Environment([
        { getSource(name) {
            if (name === 'layout/basic.html') return { src: imports + '{% block content %}{% endblock %}', path: name };
            if (name === 'layout/home_base.html') return { src: imports + '{% block home_content %}{% endblock %}', path: name };
            if (name === 'partials/problem_sidebar.html') return { src: ' ', path: name };
            return null;
        } },
        new nj.FileSystemLoader(['sitoj-theme', 'sitoj-tools'].map(id => path.resolve(__dirname, '../../src', id, 'templates'))),
        new nj.FileSystemLoader(templates),
    ], { autoescape: true });
    env.addFilter('markdown', text => markdown.render(text));
    env.addFilter('assign', (value, data) => Object.assign(value, data));
    env.addFilter('bitand', (value, mask) => value & mask);
    env.addFilter('json', value => JSON.stringify(value));
    return env.render(template, { handler: h, url: h.url.bind(h), PRIV: api.PRIV, PERM: api.PERM,
        avatarUrl: api.avatar, perm: api.PERM, priv: api.PRIV, UserContext: h.user, model: global.Hydro.model, utils: { status: api }, UiContext: h.UiContext, _: s => s, ...data });
}
module.exports = { render };
