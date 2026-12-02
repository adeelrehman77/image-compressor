/**
 * Guide/legal page extras: GTM + optional ad slot.
 * Theme + footer year live in guide-chrome.js for guide pages.
 * Legal pages without guide-chrome still get a light-default theme apply here.
 */
(function () {
    'use strict';

    // Legal pages (about/privacy/…) may still rely on this file alone.
    if (!document.getElementById('theme-toggle')) {
        var theme = 'light';
        try {
            var saved = localStorage.getItem('nexus-theme');
            if (saved === 'dark' || saved === 'light') theme = saved;
        } catch (e) { /* ignore */ }
        document.documentElement.classList.toggle('dark', theme === 'dark');
        document.documentElement.dataset.theme = theme;
    }

    var yearEl = document.getElementById('footer-year');
    if (yearEl && !yearEl.textContent) {
        yearEl.textContent = String(new Date().getFullYear());
    }

    function jsPath(file) {
        var path = location.pathname || '/';
        if (path.includes('/guides/')) return '../js/' + file;
        return 'js/' + file;
    }

    function injectGtm() {
        if (document.querySelector('script[src*="gtm.js"]')) return;
        ['ga-config.js', 'gtm.js'].forEach(function (file) {
            var s = document.createElement('script');
            s.src = jsPath(file);
            s.defer = true;
            document.body.appendChild(s);
        });
    }

    function injectContentAd() {
        if (document.querySelector('[data-nexus-ad]')) return;
        var article = document.querySelector('.guide-page, .docs-page');
        if (!article) return;
        var ad = document.createElement('aside');
        ad.className = 'ad-slot ad-slot--primary max-width-wrap';
        ad.dataset.nexusAd = 'primary';
        ad.setAttribute('aria-label', 'Advertisement');
        var footer = document.querySelector('.site-footer');
        if (footer) footer.before(ad);
        else article.after(ad);
    }

    function loadAds() {
        if (document.querySelector('script[src*="ads.js"]')) return;
        var config = document.createElement('script');
        config.src = jsPath('ads-config.js');
        document.body.appendChild(config);
        config.addEventListener('load', function () {
            var ads = document.createElement('script');
            ads.src = jsPath('ads.js');
            ads.defer = true;
            document.body.appendChild(ads);
        });
    }

    injectGtm();
    injectContentAd();
    loadAds();
})();
