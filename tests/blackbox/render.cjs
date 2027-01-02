const nj = require('nunjucks');
const path = require('node:path');
const { api } = require('./hydro.cjs');

// Render the content block, omitting only the global site shell.
function render(h, template = h.response.template, data = h.response.body) {
    const markdown = require('@hydrooj/ui-default/backendlib/markdown');
    const env = new nj.Environment([
        { getSource(name) {
            if (name === 'layout/basic.html') return { src: '{% block content %}{% endblock %}', path: name };
            return null;
        } },
        new nj.FileSystemLoader(['sitoj-theme', 'sitoj-tools'].map(id => path.resolve(__dirname, '../../src', id, 'templates'))),
    ], { autoescape: true });
    env.addFilter('markdown', text => markdown.render(text));
    env.addFilter('json', value => JSON.stringify(value));
    return env.render(template, { handler: h, url: h.url.bind(h), PRIV: api.PRIV, PERM: api.PERM,
        UiContext: h.UiContext, _: s => s, ...data });
}
module.exports = { render };
