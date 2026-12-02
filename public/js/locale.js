/** Locale + theme bootstrap — run synchronously in <head> before paint. */
(function () {
    'use strict';

    var path = location.pathname || '/';
    var isAr =
        window.__NEXUS_GUIDE_LOCALE === 'ar' ||
        path === '/ar' ||
        path === '/ar/' ||
        path.indexOf('/ar/') === 0 ||
        (/\/guides\//.test(path) && /-ar(?:\.html)?\/?$/.test(path));

    window.__NEXUS_LOCALE = isAr ? 'ar' : 'en';
    window.__NEXUS_LOCALE_BASE = isAr ? '/ar' : '';
    window.__NEXUS_SITE_ROOT = isAr ? '/ar/' : '/';
    /** Prefix unused for dynamic loads (tools-shared uses root-absolute /js /vendor). Kept for legacy sync scripts. */
    window.__NEXUS_ASSET_PREFIX = path.includes('/tools/') ? '/' : isAr ? '../' : '';

    var root = document.documentElement;
    root.lang = isAr ? 'ar' : 'en';
    root.dir = isAr ? 'rtl' : 'ltr';
    root.dataset.locale = window.__NEXUS_LOCALE;

    /* Theme: light default; respect saved preference only (no prefers-color-scheme). */
    var theme = 'light';
    try {
        var saved = localStorage.getItem('nexus-theme');
        if (saved === 'dark' || saved === 'light') theme = saved;
    } catch (e) { /* ignore */ }
    root.classList.toggle('dark', theme === 'dark');
    root.dataset.theme = theme;
})();
