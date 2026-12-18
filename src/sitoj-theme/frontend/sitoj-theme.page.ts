import './sitoj-theme.css';

const SITOJ_THEME_COLOR = '#3A4998';
const SITOJ_BRAND_TEXT = 'SitOJ';
const SITOJ_LOGO_ALT = '绍兴理工学院校徽 - SitOJ';

/**
 * 同步浏览器主题色 meta 标签，并在顶栏校徽右侧挂载简洁的 SitOJ 品牌标识。
 */
export function initSitOjBranding(): void {
    if (typeof document === 'undefined') return;

    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
        themeMeta.setAttribute('content', SITOJ_THEME_COLOR);
    }

    const logoImg = document.querySelector<HTMLImageElement>('.nav__list--main .nav__logo');
    if (!logoImg) return;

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

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSitOjBranding, { once: true });
    } else {
        initSitOjBranding();
    }
    window.addEventListener('vjContentNew', initSitOjBranding);
}
