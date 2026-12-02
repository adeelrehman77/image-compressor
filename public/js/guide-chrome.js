/**
 * Guide-page chrome helpers: theme toggle (nexus-theme) + footer year.
 * Tools menu behaviour comes from site-header.js.
 */
(function () {
    'use strict';

    function applyTheme(theme) {
        var dark = theme === 'dark';
        document.documentElement.classList.toggle('dark', dark);
        document.documentElement.dataset.theme = dark ? 'dark' : 'light';
        try {
            localStorage.setItem('nexus-theme', dark ? 'dark' : 'light');
        } catch (e) { /* ignore */ }

        var btn = document.getElementById('theme-toggle');
        if (!btn) return;
        btn.setAttribute('aria-pressed', String(dark));
        var toDark = document.documentElement.lang === 'ar'
            ? 'التبديل إلى الوضع الداكن'
            : 'Switch to dark theme';
        var toLight = document.documentElement.lang === 'ar'
            ? 'التبديل إلى الوضع الفاتح'
            : 'Switch to light theme';
        var label = dark ? toLight : toDark;
        btn.setAttribute('aria-label', label);
        btn.title = label;
        var sun = btn.querySelector('.theme-icon-sun');
        var moon = btn.querySelector('.theme-icon-moon');
        if (sun) sun.classList.toggle('is-hidden', !dark);
        if (moon) moon.classList.toggle('is-hidden', dark);
    }

    function initTheme() {
        var theme = 'light';
        try {
            var saved = localStorage.getItem('nexus-theme');
            if (saved === 'dark' || saved === 'light') theme = saved;
        } catch (e) { /* ignore */ }
        applyTheme(theme);
        var btn = document.getElementById('theme-toggle');
        if (btn && !btn.dataset.bound) {
            btn.dataset.bound = '1';
            btn.addEventListener('click', function () {
                var next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
                applyTheme(next);
            });
        }
    }

    function initFooterYear() {
        var yearEl = document.getElementById('footer-year');
        if (yearEl) yearEl.textContent = String(new Date().getFullYear());
    }

    function boot() {
        initTheme();
        initFooterYear();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
