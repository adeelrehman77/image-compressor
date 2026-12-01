(function () {
    'use strict';

    var locale = window.__NEXUS_LOCALE || 'en';
    var strings = window.__NEXUS_I18N?.[locale] || window.__NEXUS_I18N?.en || {};
    var siteUrl = 'https://compress.funadventure.ae';

    function t(key) {
        return strings[key] ?? window.__NEXUS_I18N?.en?.[key] ?? '';
    }

    function tFmt(key, vars) {
        var s = t(key);
        if (!vars || !s) return s;
        Object.keys(vars).forEach(function (k) {
            s = s.split('{' + k + '}').join(String(vars[k]));
        });
        return s;
    }

    var TOOL_TAB_SHORT_MQ = window.matchMedia('(max-width: 600px)');

    function applyToolTabShortLabels() {
        document.querySelectorAll('.tool-tab__label[data-i18n][data-i18n-short]').forEach(function (el) {
            var key = TOOL_TAB_SHORT_MQ.matches && el.dataset.i18nShort ? el.dataset.i18nShort : el.dataset.i18n;
            var val = t(key);
            if (val) el.textContent = val;
        });
    }

    var ALLOWED_I18N_HTML = { A: 1, STRONG: 1, EM: 1, BR: 1, BDI: 1 };

    function isSafeHref(href) {
        if (!href) return false;
        if (/^https:\/\//i.test(href)) return true;
        if (href.charAt(0) === '/' && href.charAt(1) !== '/') return true;
        return false;
    }

    /** Allow only a/strong/em/br/bdi; on <a> keep only safe relative or https href. */
    function sanitizeI18nHtml(html) {
        var doc = new DOMParser().parseFromString('<div>' + String(html || '') + '</div>', 'text/html');
        var root = doc.body.firstChild;
        if (!root) return '';

        function clean(node) {
            var children = Array.prototype.slice.call(node.childNodes);
            children.forEach(function (child) {
                if (child.nodeType === 3) return;
                if (child.nodeType !== 1) {
                    child.remove();
                    return;
                }
                var tag = child.tagName;
                if (!ALLOWED_I18N_HTML[tag]) {
                    while (child.firstChild) node.insertBefore(child.firstChild, child);
                    child.remove();
                    return;
                }
                if (tag === 'A') {
                    var href = child.getAttribute('href') || '';
                    Array.prototype.slice.call(child.attributes).forEach(function (attr) {
                        child.removeAttribute(attr.name);
                    });
                    if (isSafeHref(href)) child.setAttribute('href', href);
                } else if (tag === 'BDI') {
                    var dir = child.getAttribute('dir');
                    Array.prototype.slice.call(child.attributes).forEach(function (attr) {
                        child.removeAttribute(attr.name);
                    });
                    if (dir === 'ltr' || dir === 'rtl' || dir === 'auto') {
                        child.setAttribute('dir', dir);
                    }
                } else if (tag !== 'BR') {
                    Array.prototype.slice.call(child.attributes).forEach(function (attr) {
                        child.removeAttribute(attr.name);
                    });
                } else {
                    Array.prototype.slice.call(child.attributes).forEach(function (attr) {
                        child.removeAttribute(attr.name);
                    });
                }
                clean(child);
            });
        }

        clean(root);
        return root.innerHTML;
    }

    function applyI18n() {
        document.querySelectorAll('[data-i18n]').forEach(function (el) {
            if (el.dataset.i18nShort) return;
            var key = el.dataset.i18n;
            var val = t(key);
            if (!val) return;
            if (el.dataset.i18nAttr) {
                el.setAttribute(el.dataset.i18nAttr, val);
            } else if (window.NexusTools && window.NexusTools.setMeasuredText) {
                window.NexusTools.setMeasuredText(el, val);
            } else {
                el.textContent = val;
            }
            if (el.dataset.i18nAttrAria) {
                var ariaVal = t(el.dataset.i18nAttrAria);
                if (ariaVal) el.setAttribute('aria-label', ariaVal);
            }
        });
        applyToolTabShortLabels();

        document.querySelectorAll('[data-i18n-html]').forEach(function (el) {
            var key = el.dataset.i18nHtml;
            var val = t(key);
            if (val) el.innerHTML = sanitizeI18nHtml(val);
        });
    }

    function localePath(targetLocale) {
        var tool = window.__NEXUS_TOOL_SHELL?.parseTool?.() || 'compress';
        if (window.__NEXUS_TOOL_ROUTES?.pathFor) {
            return window.__NEXUS_TOOL_ROUTES.pathFor(tool, targetLocale);
        }
        var hash = location.hash || '';
        if (targetLocale === 'ar') return '/ar/' + hash;
        return '/' + hash;
    }

    function bindLangSwitch() {
        document.querySelectorAll('[data-locale-link]').forEach(function (link) {
            var target = link.dataset.localeLink;
            link.href = localePath(target);
            link.classList.toggle('is-active', target === locale);
            if (target === locale) link.setAttribute('aria-current', 'true');
            else link.removeAttribute('aria-current');
        });
    }

    function patchMeta() {
        if (locale !== 'ar') return;
        var ogLocale = document.querySelector('meta[property="og:locale"]');
        if (ogLocale) ogLocale.setAttribute('content', 'ar_AE');
    }

    function bindLocaleLinks() {
        document.querySelectorAll('[data-locale-href-en]').forEach(function (link) {
            var en = link.dataset.localeHrefEn;
            var ar = link.dataset.localeHrefAr;
            if (locale === 'ar' && ar) link.href = ar;
            else if (en) link.href = en;
        });
    }

    window.__NEXUS_T = t;
    window.__NEXUS_TF = tFmt;
    window.__NEXUS_APPLY_I18N = applyI18n;
    window.__NEXUS_SANITIZE_I18N_HTML = sanitizeI18nHtml;

    applyI18n();
    bindLangSwitch();
    bindLocaleLinks();
    patchMeta();

    if (TOOL_TAB_SHORT_MQ.addEventListener) {
        TOOL_TAB_SHORT_MQ.addEventListener('change', applyToolTabShortLabels);
    } else {
        TOOL_TAB_SHORT_MQ.addListener(applyToolTabShortLabels);
    }

    document.addEventListener('DOMContentLoaded', function () {
        applyI18n();
        bindLangSwitch();
        bindLocaleLinks();
        if (window.NexusPassportStudio?.updatePassportWarnings) {
            window.NexusPassportStudio.updatePassportWarnings();
        }
        if (window.__NEXUS_TOOL_SHELL?.applyToolState && window.__NEXUS_TOOL_SHELL?.parseTool) {
            window.__NEXUS_TOOL_SHELL.applyToolState(window.__NEXUS_TOOL_SHELL.parseTool());
        }
    });
})();
