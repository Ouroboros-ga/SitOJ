const { chromium } = require('playwright');
const { buildSync } = require('esbuild');
const { render } = require('./render.cjs');

async function browserPage(t, h, javaScriptEnabled = true) {
    const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ javaScriptEnabled });
    page.setDefaultTimeout(3500);
    const html = render(h);
    await page.route('**/*', route => route.request().isNavigationRequest()
        ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<main id="panel" class="main">' + html + '</main>' })
        : route.abort());
    page.socket = Promise.withResolvers();
    await page.routeWebSocket('**/record-detail-conn*', ws => page.socket.resolve(ws));
    await page.goto('http://localhost' + h.request.path);
    if (javaScriptEnabled) {
        const bundle = buildSync({ entryPoints: ['src/sitoj-theme/frontend/sitoj-theme.page.ts'],
            outdir: '.', bundle: true, write: false }).outputFiles.find(f => f.path.endsWith('.js'));
        await page.evaluate(ui => { window.UiContext = ui; }, h.UiContext);
        await page.addScriptTag({ content: bundle.text });
    }
    return page;
}
module.exports = { browserPage };
