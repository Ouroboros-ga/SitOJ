import './sitoj-theme.css';
import './portal.css';
import './workspace.css';
import './frame.css';
import './teaching.css';
import './publish.css';
import './records.css';
import './library.css';
import { initFrame } from './frame';
import { initPortal } from './portal';
import { initSitOjFormGuard } from './sitoj-form-guard';
import { initSitOjUxHelper } from './sitoj-ux-helper';

const SITOJ_THEME_COLOR = '#3A4998';
const SITOJ_BRAND_TEXT = 'SitOJ';
const SITOJ_LOGO_ALT = '绍兴理工学院校徽 - SitOJ';
const SITOJ_ASSET_VERSION = '20261218';
const SITOJ_LOGO_URL = `/sitoj-logo.png?v=${SITOJ_ASSET_VERSION}`;

function bustIconCache(): void {
    const iconLinks = document.querySelectorAll<HTMLLinkElement>('link[rel*="icon"]');
    iconLinks.forEach((link) => {
        const href = link.getAttribute('href');
        if (!href || !href.startsWith('/') || href.includes('v=')) return;
        const sep = href.includes('?') ? '&' : '?';
        link.setAttribute('href', `${href}${sep}v=${SITOJ_ASSET_VERSION}`);
    });
}

/**
 * 同步浏览器主题色与图标版本、替换顶栏校徽并在右侧挂载简洁的 SitOJ 品牌标识。
 */
export function initSitOjBranding(): void {
    if (typeof document === 'undefined') return;

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
        themeMeta.setAttribute('content', SITOJ_THEME_COLOR);
    }

    bustIconCache();

    const logoImg = document.querySelector<HTMLImageElement>('.nav__list--main .nav__logo');
    if (!logoImg) return;

    const currentSrc = logoImg.getAttribute('src') || '';
    if (!currentSrc || currentSrc.includes('nav-logo-small_dark.png')) {
        logoImg.setAttribute('src', SITOJ_LOGO_URL);
    }
    if (!logoImg.getAttribute('alt')) {
        logoImg.setAttribute('alt', SITOJ_LOGO_ALT);
    }

    const brandLink = logoImg.closest('a');
    if (!brandLink) return;

    brandLink.classList.add('sitoj-brand-link');
    if (!brandLink.querySelector('.sitoj-brand-name')) {
        const label = document.createElement('span');
        label.className = 'sitoj-brand-name';
        label.textContent = SITOJ_BRAND_TEXT;
        brandLink.appendChild(label);
    }
}

function initSitOjFrontend(): void {
    initSitOjBranding();
    initFrame();
    initSitOjFormGuard();
    initSitOjUxHelper();
    initPortal();
}

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSitOjFrontend, { once: true });
    } else {
        initSitOjFrontend();
    }
    window.addEventListener('vjContentNew', initSitOjFrontend);
}
