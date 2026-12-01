/**
 * Photo-desk site header: All tools / Tools disclosure menu + in-app navigation.
 */
(function () {
    'use strict';

    var menus = [];

    function locale() {
        return window.__NEXUS_LOCALE === 'ar' ? 'ar' : 'en';
    }

    function pathFor(toolId) {
        if (window.__NEXUS_TOOL_ROUTES && typeof window.__NEXUS_TOOL_ROUTES.pathFor === 'function') {
            return window.__NEXUS_TOOL_ROUTES.pathFor(toolId, locale());
        }
        if (toolId === 'compress') return locale() === 'ar' ? '/ar/' : '/';
        var map = {
            'images-to-pdf': 'images-to-pdf',
            'pdf-suite': 'pdf-merge',
            svg: 'svg-optimizer',
            'passport-studio': 'passport-photo',
            'photo-checker': 'photo-checker',
            redactor: 'document-redactor',
            'ai-upscaler': 'ai-upscaler',
            'heic-converter': 'heic-converter',
            'format-converter': 'format-converter',
            'image-cropper': 'image-cropper',
            'collage-maker': 'collage-maker',
            'remove-bg': 'remove-background',
        };
        var slug = map[toolId];
        if (!slug) return locale() === 'ar' ? '/ar/' : '/';
        return locale() === 'ar' ? '/ar/tools/' + slug + '/' : '/tools/' + slug + '/';
    }

    function currentToolId() {
        if (window.__NEXUS_ACTIVE_TOOL) return window.__NEXUS_ACTIVE_TOOL;
        if (window.__NEXUS_INITIAL_TOOL) return window.__NEXUS_INITIAL_TOOL;
        var active = document.querySelector('.tool-panel:not(.is-hidden)[data-tool-panel]');
        if (active) return active.getAttribute('data-tool-panel');
        return 'compress';
    }

    function markCurrent() {
        var id = currentToolId();
        document.querySelectorAll('[data-tools-menu] [data-tool], .site-header__link[data-tool]').forEach(function (el) {
            if (el.getAttribute('data-tool') === id) {
                el.setAttribute('aria-current', 'page');
            } else {
                el.removeAttribute('aria-current');
            }
        });
    }

    function closeAll(returnFocusBtn) {
        menus.forEach(function (m) {
            m.open = false;
            if (m.btn) m.btn.setAttribute('aria-expanded', 'false');
            if (m.panel) {
                m.panel.hidden = true;
                m.panel.classList.remove('is-open');
            }
        });
        if (returnFocusBtn) returnFocusBtn.focus();
    }

    function setOpen(menu, open) {
        if (open) {
            menus.forEach(function (m) {
                if (m === menu) return;
                m.open = false;
                if (m.btn) m.btn.setAttribute('aria-expanded', 'false');
                if (m.panel) {
                    m.panel.hidden = true;
                    m.panel.classList.remove('is-open');
                }
            });
        }
        menu.open = !!open;
        if (menu.btn) menu.btn.setAttribute('aria-expanded', menu.open ? 'true' : 'false');
        if (menu.panel) {
            menu.panel.hidden = !menu.open;
            menu.panel.classList.toggle('is-open', menu.open);
        }
    }

    function anyOpen() {
        return menus.some(function (m) { return m.open; });
    }

    function navigateTool(toolId, href, event) {
        if (typeof window.__NEXUS_NAVIGATE_TOOL === 'function') {
            try {
                var ok = window.__NEXUS_NAVIGATE_TOOL(toolId);
                if (ok !== false) {
                    if (event) event.preventDefault();
                    try {
                        history.pushState({ tool: toolId }, '', href);
                    } catch (e) { /* ignore */ }
                    markCurrent();
                    closeAll(null);
                    return true;
                }
            } catch (e) { /* fall through */ }
        }
        closeAll(null);
        return false;
    }

    function onDocKey(e) {
        if (!anyOpen()) return;
        if (e.key === 'Escape') {
            e.preventDefault();
            var openMenu = menus.find(function (m) { return m.open; });
            closeAll(openMenu && openMenu.btn);
        }
    }

    function onDocClick(e) {
        if (!anyOpen()) return;
        var inside = menus.some(function (m) {
            return m.root && m.root.contains(e.target);
        });
        if (!inside) closeAll(null);
    }

    function bindCardPresets() {
        var btn = document.getElementById('uae-card-presets');
        if (!btn || btn.dataset.bound) return;
        btn.dataset.bound = '1';
        btn.addEventListener('click', function () {
            if (typeof window.__NEXUS_APPLY_COMPRESSION_VALUES === 'function') {
                window.__NEXUS_APPLY_COMPRESSION_VALUES('emirates-id');
            }
            var settings =
                document.getElementById('settings-panel') ||
                document.querySelector('.settings-col, .compress-settings, aside.settings-card, .app-grid .side-col');
            if (settings && settings.scrollIntoView) {
                settings.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }
        });
    }

    function rewriteMenuHrefs() {
        document.querySelectorAll('a[data-tool]').forEach(function (a) {
            var toolId = a.getAttribute('data-tool');
            if (!toolId) return;
            a.setAttribute('href', pathFor(toolId));
        });
        var home = document.querySelector('[data-locale-home]');
        if (home) home.setAttribute('href', pathFor('compress'));
    }

    function initMenu(root) {
        var btn = root.querySelector('.site-header__menu-btn');
        var panel = root.querySelector('.tools-menu__panel');
        if (!btn || !panel) return;
        var menu = { root: root, btn: btn, panel: panel, open: false };
        menus.push(menu);
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            setOpen(menu, !menu.open);
        });
    }

    function init() {
        document.querySelectorAll('[data-tools-menu]').forEach(initMenu);
        document.addEventListener('keydown', onDocKey);
        document.addEventListener('click', onDocClick);

        rewriteMenuHrefs();

        document.querySelectorAll('a[data-tool]').forEach(function (a) {
            a.addEventListener('click', function (e) {
                var toolId = a.getAttribute('data-tool');
                if (!toolId) return;
                var href = a.getAttribute('href') || pathFor(toolId);
                navigateTool(toolId, href, e);
            });
        });

        markCurrent();
        bindCardPresets();
        window.addEventListener('popstate', markCurrent);
        document.addEventListener('nexus:tool-change', markCurrent);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.__NEXUS_MARK_HEADER_TOOL = markCurrent;
})();
