(function () {
    const META = window.__NEXUS_TOOL_META || {};
    const TAGLINES = META.taglines || {};

    /** Hash SPA shares one URL with / — FAQPage must live on /guides/ only (see scripts/seo-faq-policy.js). */
    function stripFaqJsonLdFromHashDocument() {
        document.querySelectorAll('script[type="application/ld+json"]').forEach(function (script) {
            if (/FAQPage/.test(script.textContent || '')) {
                script.remove();
            }
        });
    }
    stripFaqJsonLdFromHashDocument();

    let internalNav = false;
    let activateGen = 0;

    function hashToTool(hash) {
        const main = hash.includes('/') ? hash.split('/')[0] : hash;
        if (main === 'photo-studio' || main === 'passport-studio') return 'passport-studio';
        if (
            main === 'images-to-pdf' ||
            main === 'pdf-suite' ||
            main === 'svg' ||
            main === 'heic-converter' ||
            main === 'format-converter' ||
            main === 'image-cropper' ||
            main === 'collage-maker' ||
            main === 'remove-bg' ||
            main === 'photo-checker' ||
            main === 'redactor' ||
            main === 'ai-upscaler'
        ) {
            return main;
        }
        return TAGLINES[main] ? main : null;
    }

    function parseToolFromLocation() {
        if (window.__NEXUS_INITIAL_TOOL && TAGLINES[window.__NEXUS_INITIAL_TOOL]) {
            return window.__NEXUS_INITIAL_TOOL;
        }
        const fromPath = window.__NEXUS_TOOL_ROUTES?.parsePathname?.(location.pathname);
        if (fromPath) return fromPath;
        const hash = (location.hash || '').replace(/^#/, '').trim();
        const main = hash.includes('/') ? hash.split('/')[0] : hash;
        return hashToTool(main) || 'compress';
    }

    function parseTool() {
        return parseToolFromLocation();
    }

    function publicHash(tool) {
        return tool === 'passport-studio' ? 'photo-studio' : tool;
    }

    function syncUrl(tool) {
        internalNav = true;
        try {
            const locale = window.__NEXUS_LOCALE || 'en';
            const search = location.search || '';
            if (tool === 'compress') {
                history.replaceState(null, '', (locale === 'ar' ? '/ar/' : '/') + search);
                return;
            }
            if (tool === 'pdf-suite') {
                const base = window.__NEXUS_TOOL_ROUTES?.pathFor?.(tool, locale) || '/tools/pdf-merge/';
                const sub = window.NexusTools?.parsePdfSuiteSubTab?.();
                const hash = sub && sub !== 'merge' ? `#pdf-suite/${sub}` : '';
                history.replaceState(null, '', base + search + hash);
                return;
            }
            if (window.__NEXUS_TOOL_ROUTES?.pathFor) {
                history.replaceState(null, '', window.__NEXUS_TOOL_ROUTES.pathFor(tool, locale) + search);
                return;
            }
            const hash = `#${publicHash(tool)}`;
            if (location.hash !== hash) location.hash = publicHash(tool);
        } finally {
            internalNav = false;
        }
    }

    async function prepareTool(tool) {
        if (tool === 'compress') return;
        try {
            await window.NexusTools?.ensureTool?.(tool);
            if (tool === 'photo-checker') {
                await window.__NEXUS_PHOTO_CHECKER_ACTIVATE?.();
            }
            if (tool === 'ai-upscaler') {
                await window.__NEXUS_UPSCALER_ACTIVATE?.();
            }
            if (tool === 'remove-bg') {
                await window.__NEXUS_REMOVE_BG_ACTIVATE?.();
            }
            if (tool === 'images-to-pdf' || tool === 'pdf-suite') {
                await window.NexusTools?.loadPdfLib?.();
            }
        } catch (err) {
            const msg =
                window.__NEXUS_T?.('toolLoadFailed') ||
                'This tool failed to load. Check your connection and refresh the page.';
            window.NexusTools?.toast?.(msg, 'error');
            throw err;
        }
    }

    function shouldPreloadToolsIdle() {
        // Disabled: idle-preloading tool scripts caused multi-second desktop TBT in Lighthouse.
        return false;
    }

    function preloadToolsIdle() {
        if (!shouldPreloadToolsIdle()) return;
    }

    function bindHeaderHeight() {
        const header = document.querySelector('.site-header');
        if (!header) return;
        const sync = () => {
            document.documentElement.style.setProperty('--site-header-height', `${header.offsetHeight}px`);
        };
        sync();
        if (typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(sync).observe(header);
        } else {
            window.addEventListener('resize', sync);
        }
    }

    function updateDocumentMeta(tool) {
        window.__NEXUS_TOOL_SHELL?.applyHeadMeta?.(tool);
    }

    function updateSeoContent(tool) {
        /* applied via applyToolState in setTool */
    }

    function updateAriaTabs(tool) {
        /* applied via applyToolState in setTool */
    }

    function scrollActiveTabIntoView(tool) {
        const tab = document.querySelector(`.tool-nav-link[data-tool="${tool}"]`);
        tab?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    }

    function setTool(id) {
        const tool = TAGLINES[id] ? id : 'compress';
        window.__NEXUS_TOOL_SHELL?.applyToolState?.(tool);
        window.NexusSentry?.setTool(tool);
        scrollActiveTabIntoView(tool);
        if (tool === 'pdf-suite') {
            const sub = window.NexusTools?.parsePdfSuiteSubTab?.();
            if (sub) window.__NEXUS_PDF_SUITE_ACTIVATE?.(sub);
        }
    }

    async function activateTool(tool) {
        const gen = ++activateGen;
        await prepareTool(tool);
        if (gen !== activateGen) return;
        setTool(tool);
        syncUrl(tool);
    }

    function clearToolLoadError() {
        document.getElementById('tool-load-error')?.remove();
    }

    function showToolLoadError() {
        const appMain = document.querySelector('.app-main');
        if (!appMain) return;
        clearToolLoadError();
        const t = (key, fallback) => window.__NEXUS_T?.(key) || fallback;
        const wrap = document.createElement('div');
        wrap.id = 'tool-load-error';
        wrap.className = 'tool-page max-width-wrap empty-state-friendly';
        wrap.setAttribute('role', 'alert');

        const title = document.createElement('p');
        title.className = 'empty-state-friendly__title';
        title.textContent = t('toolLoadErrorTitle', 'Could not load this tool');

        const hint = document.createElement('p');
        hint.className = 'empty-state-friendly__hint';
        hint.textContent = t('toolLoadErrorHint', 'Check your connection and reload the page.');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-primary';
        btn.textContent = t('toolLoadErrorReload', 'Reload');
        btn.addEventListener('click', () => location.reload());

        wrap.append(title, hint, btn);
        appMain.prepend(wrap);
    }

    async function navigateToTool(tool, opts = {}) {
        const appMain = document.querySelector('.app-main');
        appMain?.classList.add('tool-switching');
        clearToolLoadError();
        try {
            await activateTool(tool);
            window.scrollTo(0, 0);
            // Focus title only on in-app switches — never on initial boot or hash/popstate restore.
            if (opts.focusTitle) {
                window.__NEXUS_TOOL_SHELL?.focusToolTitle?.(tool);
            }
        } catch (err) {
            showToolLoadError();
            if (navigator.onLine !== false) {
                window.NexusSentry?.captureException?.(err, { tool: 'router', action: 'navigate', target: tool });
            }
        } finally {
            appMain?.classList.remove('tool-switching');
        }
    }

    async function onNavClick(e) {
        const link = e.target.closest('.tool-nav-link');
        if (!link) return;
        e.preventDefault();
        await navigateToTool(link.dataset.tool || 'compress', { focusTitle: true });
    }

    function bindRouter() {
        if (window.__nexusToolRouterBound) return;
        window.__nexusToolRouterBound = true;

        if (window.__nexusShellHashSync) {
            window.removeEventListener('hashchange', window.__nexusShellHashSync);
        }

        /* Legacy hidden tablist (ids for aria-controls) + any remaining tool-nav-link */
        document.querySelector('.tool-tabs')?.addEventListener('click', onNavClick);
        document.querySelector('.site-header-tools')?.addEventListener('click', onNavClick);
        document.querySelector('.seo-tool-chips')?.addEventListener('click', async (e) => {
            const chip = e.target.closest('a[href^="#"]');
            if (!chip) return;
            const hash = chip.getAttribute('href')?.replace(/^#/, '').trim();
            const tool = hash ? hashToTool(hash) : null;
            if (tool) {
                e.preventDefault();
                await navigateToTool(tool, { focusTitle: true });
            }
        });
        document.querySelector('[data-tool-home]')?.addEventListener('click', async (e) => {
            if (location.pathname.endsWith('index.html') || location.pathname.endsWith('/')) {
                e.preventDefault();
                await navigateToTool('compress', { focusTitle: true });
            }
        });
        document.querySelector('.hero-callout')?.addEventListener('click', onNavClick);
        document.querySelector('#panel-compress')?.addEventListener('click', onNavClick);
        // In-app API (header menus, cross-tool handoffs): focus the title.
        window.__NEXUS_NAVIGATE_TOOL = (tool) => navigateToTool(tool, { focusTitle: true });
        window.addEventListener('hashchange', () => {
            if (internalNav) return;
            // Browser back/forward / hash restore — do not steal focus to the title.
            navigateToTool(parseTool(), { focusTitle: false }).catch((err) => {
                window.NexusSentry?.captureException?.(err, { tool: 'router', action: 'hashchange' });
            });
        });
    }

    async function boot() {
        bindHeaderHeight();
        // Initial load / deep link: never focus the title (avoids visible focus box on every page).
        await navigateToTool(parseTool(), { focusTitle: false });
        preloadToolsIdle();
    }

    bindRouter();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            boot().catch((err) => {
                window.NexusSentry?.captureException?.(err, { tool: 'router', action: 'boot' });
            });
        });
    } else {
        boot().catch((err) => {
            window.NexusSentry?.captureException?.(err, { tool: 'router', action: 'boot' });
        });
    }
})();
