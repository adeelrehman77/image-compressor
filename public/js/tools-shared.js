window.NexusTools = (function () {
    function toast(message, type = 'info') {
        const root = document.getElementById('toast-root');
        if (!root) return;
        const el = document.createElement('div');
        el.className = `toast toast-${type}`;
        el.setAttribute('role', 'alert');
        el.textContent = message;
        root.appendChild(el);
        setTimeout(() => el.classList.add('toast-out'), 3200);
        setTimeout(() => el.remove(), 3800);
    }

    function formatBytes(bytes) {
        if (!bytes) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
    }

    /**
     * Match size / dimension / percentage tokens for LTR isolation in RTL UI.
     * Examples: "200 KB", "1200 × 600 px", "35 × 45 mm", "−42%", "80%".
     */
    const MEASURE_TOKEN_RE =
        /(?:[+\-−]?\d[\d.,]*\s*(?:KB|MB|GB|B|px|mm|in|%)|\d[\d.,]*\s*[×xX]\s*\d[\d.,]*(?:\s*(?:px|mm|in|بكسل))?|\d+\s*[–-]\s*\d+\s*%)/g;

    function appendMeasuredText(parent, text) {
        if (!parent) return;
        const s = String(text ?? '');
        if (!s) return;
        let last = 0;
        const re = new RegExp(MEASURE_TOKEN_RE.source, 'g');
        let m;
        while ((m = re.exec(s))) {
            if (m.index > last) {
                parent.appendChild(document.createTextNode(s.slice(last, m.index)));
            }
            const bdi = document.createElement('bdi');
            bdi.setAttribute('dir', 'ltr');
            bdi.className = 'num';
            bdi.textContent = m[0];
            parent.appendChild(bdi);
            last = m.index + m[0].length;
        }
        if (last < s.length) {
            parent.appendChild(document.createTextNode(s.slice(last)));
        }
    }

    /** Clear `el` and fill it with text, wrapping measurement tokens in <bdi dir="ltr">. */
    function setMeasuredText(el, text) {
        if (!el) return;
        while (el.firstChild) el.removeChild(el.firstChild);
        appendMeasuredText(el, text);
    }

    /**
     * Render an i18n template into `el` without assigning translated HTML.
     * Placeholders `{name}` are substituted as plain text; measurement tokens
     * in the resolved string are wrapped via setMeasuredText.
     * Pass `ltr: { name: true }` (or `vars.name = { ltr: true, value }`) to force
     * an entire placeholder value into one <bdi> before measure scanning.
     */
    function renderText(el, key, vars, fallback) {
        if (!el) return;
        let template = '';
        if (window.__NEXUS_TF) template = window.__NEXUS_TF(key) || '';
        if (!template) template = fallback || key || '';
        template = String(template);
        const ltrMap = (vars && vars.__ltr) || (vars && vars.ltr) || {};
        const parts = template.split(/(\{[\w]+\})/g);
        const frag = document.createDocumentFragment();
        parts.forEach((part) => {
            const m = part.match(/^\{([\w]+)\}$/);
            if (!m) {
                if (part) appendMeasuredText(frag, part);
                return;
            }
            const name = m[1];
            let value = vars && vars[name];
            let forceLtr = !!ltrMap[name];
            if (value && typeof value === 'object' && 'value' in value) {
                forceLtr = forceLtr || !!value.ltr;
                value = value.value;
            }
            const text = value == null ? '' : String(value);
            if (!text) return;
            if (forceLtr) {
                const bdi = document.createElement('bdi');
                bdi.setAttribute('dir', 'ltr');
                bdi.className = 'num';
                bdi.textContent = text;
                frag.appendChild(bdi);
            } else {
                appendMeasuredText(frag, text);
            }
        });
        while (el.firstChild) el.removeChild(el.firstChild);
        el.appendChild(frag);
    }

    /** Icon buttons for reorderable file lists (PDF merge, Images to PDF). */
    function buildFileListActions(actionsEl, { index, total, name }) {
        if (!actionsEl) return;
        const tf = (k, vars, fb) => {
            const s = window.__NEXUS_TF ? window.__NEXUS_TF(k, vars) : '';
            return s || fb || k;
        };
        const mk = (iconId, attr, label, disabled) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn-ghost tool-file-actions__btn';
            btn.setAttribute(attr, String(index));
            btn.setAttribute('aria-label', label);
            btn.title = label;
            if (disabled) btn.disabled = true;
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', 'icon');
            svg.setAttribute('aria-hidden', 'true');
            const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
            use.setAttribute('href', `/icons/sprite.svg#${iconId}`);
            svg.appendChild(use);
            btn.appendChild(svg);
            return btn;
        };
        const fileName = name == null ? '' : String(name);
        actionsEl.appendChild(mk('arrow-up', 'data-up', tf('fileMoveUp', null, 'Move up'), index === 0));
        actionsEl.appendChild(
            mk('arrow-down', 'data-down', tf('fileMoveDown', null, 'Move down'), index === total - 1)
        );
        actionsEl.appendChild(
            mk('x', 'data-rm', tf('fileRemoveNamed', { name: fileName }, `Remove ${fileName}`), false)
        );
    }

    function appVersion() {
        return (
            document.documentElement.dataset.appVersion ||
            document.getElementById('app-version')?.textContent?.match(/v([\d.]+)/)?.[1] ||
            '20260626.1936'
        );
    }

    function resolveAsset(src) {
        if (!src || /^(https?:|\/)/.test(src)) return src;
        const normalized = src.replace(/^\.\//, '');
        // Always site-root absolute so /, /ar/, /tools/*, and /ar/tools/* all resolve.
        return `/${normalized}`;
    }

    function assetPrefix() {
        return '/';
    }

    function assetUrl(src) {
        const resolved = resolveAsset(src);
        if (!resolved || resolved.includes('?')) return resolved;
        return `${resolved}?v=${appVersion()}`;
    }

    const TRACK_ALLOWED_KEYS = {
        tool_id: 1,
        preset: 1,
        verdict: 1,
        failed_checks: 1,
        unverified_checks: 1,
        source: 1,
        file_ext: 1,
        size_bucket: 1,
        ui_lang: 1,
    };

    function uiLang() {
        const lang = (document.documentElement.getAttribute('lang') || 'en').toLowerCase();
        return lang.startsWith('ar') ? 'ar' : 'en';
    }

    function truncateParam(value) {
        const s = String(value == null ? '' : value);
        return s.length > 100 ? s.slice(0, 100) : s;
    }

    function fileExtFromName(filename) {
        const name = String(filename || '');
        const m = name.match(/\.([a-z0-9]+)$/i);
        return m ? m[1].toLowerCase() : '';
    }

    function sizeBucket(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n < 0) return '';
        if (n < 100 * 1024) return '<100KB';
        if (n < 200 * 1024) return '100-200KB';
        if (n < 500 * 1024) return '200-500KB';
        if (n < 1024 * 1024) return '500KB-1MB';
        if (n < 5 * 1024 * 1024) return '1-5MB';
        return '>5MB';
    }

    /** Privacy-safe GTM dataLayer push — only allowlisted keys; never file names or image data. */
    function track(eventName, params) {
        try {
            if (!eventName) return;
            const out = { event: String(eventName), ui_lang: uiLang() };
            const src = params && typeof params === 'object' ? params : {};
            Object.keys(src).forEach((key) => {
                if (!TRACK_ALLOWED_KEYS[key] || key === 'ui_lang') return;
                const val = src[key];
                if (val == null || val === '') return;
                out[key] = truncateParam(val);
            });
            window.dataLayer = window.dataLayer || [];
            window.dataLayer.push(out);
        } catch (_) {
            /* tracking must never break a tool */
        }
    }

    function trackDownload(filename, toolId = 'unknown', byteSize) {
        const params = {
            tool_id: toolId || 'unknown',
            file_ext: fileExtFromName(filename),
        };
        const bucket = sizeBucket(byteSize);
        if (bucket) params.size_bucket = bucket;
        track('tool_conversion', params);
        try {
            window.__nexusShowPwaPrompt?.();
        } catch (_) {
            /* ignore */
        }
    }

    function downloadBlob(blob, filename, toolId = 'unknown') {
        trackDownload(filename, toolId, blob && blob.size);

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    const TOOL_SCRIPTS = {
        'passport-studio': [
            'js/nexus-engines.js',
            'js/passport-framing.js',
            'js/tools/photo-bg-analyze.js',
            'js/passport-studio.js',
        ],
        'images-to-pdf': 'js/tools/images-to-pdf.js',
        'pdf-suite': ['js/tools/pdf-suite.js', 'js/tools/pdf-to-images.js', 'js/tools/pdf-to-md.js'],
        svg: 'js/tools/svg-optimizer.js',
        'heic-converter': 'js/tools/heic-converter.js',
        'format-converter': 'js/tools/format-converter.js',
        'image-cropper': 'js/tools/image-cropper.js',
        'collage-maker': 'js/tools/collage-maker.js',
        'remove-bg': ['js/nexus-engines.js', 'js/tools/remove-bg.js'],
        'photo-checker': [
            'js/nexus-engines.js',
            'js/tools/photo-bg-analyze.js',
            'js/tools/photo-checker.js',
        ],
        redactor: 'js/tools/document-redactor.js',
        'ai-upscaler': 'js/tools/ai-upscaler.js',
    };
    let exifViewerPromise = null;
    const loadedTools = new Set();
    const scriptPromises = {};

    function runWhenReady(fn) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', fn);
        } else {
            fn();
        }
    }

    function loadScript(src) {
        if (scriptPromises[src]) return scriptPromises[src];
        let existing = document.querySelector(`script[data-nexus-src="${src}"]`);
        if (existing?.dataset.ready === '1') return Promise.resolve();
        // Stale/failed or in-flight without a tracked promise — drop and reload cleanly.
        if (existing) {
            existing.remove();
            existing = null;
        }

        const url = assetUrl(src);
        scriptPromises[src] = new Promise((resolve, reject) => {
            function attempt(targetUrl, isRetry) {
                const s = document.createElement('script');
                s.src = targetUrl;
                s.dataset.nexusSrc = src;
                s.onload = () => {
                    s.dataset.ready = '1';
                    resolve();
                };
                s.onerror = () => {
                    s.remove();
                    if (!isRetry) {
                        const retryUrl = `${url}${url.includes('?') ? '&' : '?'}retry=1`;
                        setTimeout(() => attempt(retryUrl, true), 1000);
                        return;
                    }
                    delete scriptPromises[src];
                    reject(new Error(`Failed to load ${src}`));
                };
                document.body.appendChild(s);
            }
            attempt(url, false);
        });
        return scriptPromises[src];
    }

    function loadExternalScript(src) {
        const key = `ext:${src}`;
        if (scriptPromises[key]) return scriptPromises[key];
        scriptPromises[key] = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = src;
            s.crossOrigin = 'anonymous';
            s.onload = () => resolve();
            s.onerror = () => {
                delete scriptPromises[key];
                s.remove();
                reject(new Error(`Failed to load ${src}`));
            };
            document.body.appendChild(s);
        });
        return scriptPromises[key];
    }

    function loadExternalStylesheet(href) {
        if (document.querySelector(`link[data-nexus-href="${href}"]`)) return Promise.resolve();
        return new Promise((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = href;
            link.dataset.nexusHref = href;
            link.onload = () => resolve();
            link.onerror = () => reject(new Error(`Failed to load ${href}`));
            document.head.appendChild(link);
        });
    }

    let cropperPromise = null;

    async function ensureCropper() {
        if (typeof Cropper !== 'undefined') return;
        if (!cropperPromise) {
            cropperPromise = (async () => {
                await loadExternalStylesheet(
                    'https://cdn.jsdelivr.net/npm/cropperjs@1.6.2/dist/cropper.min.css'
                );
                await loadExternalScript(
                    'https://cdn.jsdelivr.net/npm/cropperjs@1.6.2/dist/cropper.min.js'
                );
            })();
        }
        await cropperPromise;
    }

    let pdfJsPromise = null;

    function loadPdfJs() {
        if (pdfJsPromise) return pdfJsPromise;
        pdfJsPromise = (async () => {
            const pdfjs = await import(
                'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs'
            );
            pdfjs.GlobalWorkerOptions.workerSrc =
                'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs';
            return pdfjs;
        })();
        return pdfJsPromise;
    }

    function parsePdfPageRange(spec, pageCount) {
        const pages = new Set();
        const parts = String(spec || '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        for (const part of parts) {
            if (part.includes('-')) {
                const [a, b] = part.split('-').map((n) => parseInt(n.trim(), 10));
                if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
                const lo = Math.min(a, b);
                const hi = Math.max(a, b);
                for (let i = lo; i <= hi; i++) {
                    if (i >= 1 && i <= pageCount) pages.add(i);
                }
            } else {
                const n = parseInt(part, 10);
                if (n >= 1 && n <= pageCount) pages.add(n);
            }
        }
        return [...pages].sort((a, b) => a - b);
    }

    async function renderPdfPageCanvas(page, scale) {
        const viewport = page.getViewport({ scale: scale || 2 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;
        return canvas;
    }

    let tesseractPromise = null;

    function loadTesseract() {
        if (tesseractPromise) return tesseractPromise;
        // CDN ESM build exports { default: { createWorker, ... } } — not named exports.
        tesseractPromise = import(
            'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.esm.min.js'
        )
            .then((mod) => {
                const api = mod?.createWorker ? mod : mod?.default;
                if (typeof api?.createWorker !== 'function') {
                    throw new Error('Tesseract.js loaded but createWorker is unavailable');
                }
                return api;
            })
            .catch((err) => {
                tesseractPromise = null;
                throw err;
            });
        return tesseractPromise;
    }

    async function createTesseractWorker(langs, onProgress) {
        const langKey = Array.isArray(langs) ? langs.join('+') : String(langs || 'eng');
        const langList = langKey.split('+').filter(Boolean);
        const { createWorker } = await loadTesseract();
        const options = {
            workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
            logger: (m) => {
                if (m.status === 'recognizing text' && typeof onProgress === 'function') {
                    onProgress(m.progress || 0);
                }
            },
        };
        if (langList.length === 1) {
            const singlePaths = {
                eng: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int',
                ara: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/ara/4.0.0_best_int',
            };
            if (singlePaths[langList[0]]) options.langPath = singlePaths[langList[0]];
        }
        return createWorker(langKey, 1, options);
    }

    const PDF_SUITE_TABS = { merge: 1, split: 1, 'to-images': 1, 'to-md': 1 };

    function parsePdfSuiteSubTab() {
        const raw = (location.hash || '').replace(/^#/, '').trim();
        if (!raw.startsWith('pdf-suite/')) return null;
        const sub = raw.slice('pdf-suite/'.length).split('/')[0];
        return PDF_SUITE_TABS[sub] ? sub : null;
    }

    function syncPdfSuiteHash(subTab) {
        const tab = PDF_SUITE_TABS[subTab] ? subTab : 'merge';
        const hash = tab === 'merge' ? '#pdf-suite' : `#pdf-suite/${tab}`;
        if (location.hash !== hash) {
            history.replaceState(null, '', location.pathname + location.search + hash);
        }
    }

    async function ensureTool(toolId) {
        const entry = TOOL_SCRIPTS[toolId];
        if (!entry || loadedTools.has(toolId)) return;
        const sources = Array.isArray(entry) ? entry : [entry];
        for (const src of sources) {
            await loadScript(src);
        }
        loadedTools.add(toolId);
    }

    async function ensureExifViewer() {
        if (window.NexusExif?.showExif) return;
        if (!exifViewerPromise) {
            exifViewerPromise = loadScript('js/exif-viewer.js');
        }
        await exifViewerPromise;
    }

    let jsZipPromise = null;

    function loadJsZip() {
        if (typeof JSZip !== 'undefined') return Promise.resolve(JSZip);
        if (jsZipPromise) return jsZipPromise;
        jsZipPromise = loadScript('vendor/jszip.min.js').then(() => JSZip);
        return jsZipPromise;
    }

    let pdfLibPromise = null;

    function loadPdfLib() {
        if (typeof PDFLib !== 'undefined') return Promise.resolve(PDFLib);
        if (pdfLibPromise) return pdfLibPromise;
        pdfLibPromise = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = assetUrl('vendor/pdf-lib.min.js');
            s.async = true;
            s.onload = () => resolve(window.PDFLib);
            s.onerror = () => {
                pdfLibPromise = null;
                s.remove();
                reject(new Error('Could not load PDF library'));
            };
            document.head.appendChild(s);
        });
        return pdfLibPromise;
    }

    async function requirePdfLib() {
        return loadPdfLib();
    }

    function reportError(err, context) {
        window.NexusSentry?.captureException(err, context);
    }

    const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1']);
    let heicModulePromise = null;

    async function sniffImageFormat(file) {
        if (!file || !file.size) return 'unknown';
        const buf = await file.slice(0, 12).arrayBuffer();
        const b = new Uint8Array(buf);
        if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
        if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
        if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) {
            const tag = String.fromCharCode(b[8], b[9], b[10], b[11]);
            if (tag === 'WEBP') return 'webp';
        }
        if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
            const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
            if (HEIC_BRANDS.has(brand)) return 'heic';
            if (brand === 'avif' || brand === 'avis') return 'avif';
        }
        return 'unknown';
    }

    function loadHeicTo() {
        if (heicModulePromise) return heicModulePromise;
        const abs = new URL(assetUrl('vendor/heic-to-csp.min.js'), window.location.href).href;
        heicModulePromise = import(abs).catch((err) => {
            heicModulePromise = null;
            throw new Error(
                'Failed to load HEIC converter library.'
                + (err?.message ? ` (${err.message})` : '')
            );
        });
        return heicModulePromise;
    }

    async function convertHeicToJpegFile(file) {
        const { heicTo } = await loadHeicTo();
        const blob = await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 });
        const base = (file.name || 'photo').replace(/\.(heic|heif)$/i, '').replace(/\.[^.]+$/, '') || 'photo';
        const jpegName = /\.jpe?g$/i.test(file.name || '') ? file.name : `${base}.jpg`;
        return new File([blob], jpegName, { type: 'image/jpeg', lastModified: file.lastModified || Date.now() });
    }

    function isExpectedImageError(err) {
        const msg = (err?.message || String(err)).toLowerCase();
        const name = (err?.name || '').toLowerCase();
        return name === 'notreadableerror'
            || msg.includes('notreadableerror')
            || msg.includes('could not be read')
            || msg.includes('permission problems')
            || msg.includes('decode')
            || msg.includes('could not be decoded')
            || msg.includes('invalid')
            || msg.includes('format')
            || msg.includes('image load failed');
    }

    function bindDropZone(dropZone, fileInput, onFiles) {
        if (!dropZone || typeof onFiles !== 'function') return;

        const prevent = (e) => {
            e.preventDefault();
            e.stopPropagation();
        };

        let dragDepth = 0;

        const setDragActive = (active) => {
            dropZone.classList.toggle('drag-active', active);
        };

        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((ev) => {
            dropZone.addEventListener(ev, prevent);
        });

        dropZone.addEventListener('dragenter', () => {
            dragDepth += 1;
            setDragActive(true);
        });
        dropZone.addEventListener('dragover', () => setDragActive(true));
        dropZone.addEventListener('dragleave', () => {
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) setDragActive(false);
        });
        dropZone.addEventListener('drop', (e) => {
            dragDepth = 0;
            setDragActive(false);
            const files = e.dataTransfer?.files;
            if (files?.length) onFiles(files);
        });

        if (fileInput) {
            dropZone.addEventListener('click', (e) => {
                if (e.target.closest('label, button, a, input')) return;
                fileInput.click();
            });
            dropZone.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    fileInput.click();
                }
            });
        }
    }

    const MOBILE_SETTINGS_MQ = window.matchMedia('(max-width: 780px)');

    function getSettingsCardParts(card) {
        const body = card.querySelector('.settings-card__body') || card.querySelector('.settings-card-body');
        let toggle = card.querySelector('[data-settings-toggle]');
        if (!toggle) {
            toggle = card.querySelector('.settings-card__toggle');
        }
        if (!toggle) {
            const legacyHeader = card.querySelector('.settings-card-header');
            const bemHeader = card.querySelector('.settings-card__header');
            const header = legacyHeader || bemHeader;
            if (header) {
                toggle =
                    header.matches('button, [data-settings-toggle]')
                        ? header
                        : header.querySelector('button.settings-card__toggle, .settings-card__toggle, button');
            }
        }
        const header =
            toggle?.closest('.settings-card__header, .settings-card-header') ||
            card.querySelector('.settings-card__header, .settings-card-header') ||
            toggle;
        return { toggle, body, header };
    }

    function updateSettingsCardIcon(card, toggle, expanded) {
        const chevron = toggle?.querySelector('.settings-chevron') || card.querySelector('.settings-chevron');
        if (chevron) {
            chevron.classList.toggle('is-open', expanded);
            return;
        }
        const iconBtn =
            toggle?.classList?.contains('settings-card__toggle')
                ? toggle
                : card.querySelector('.settings-card__toggle');
        if (iconBtn) {
            iconBtn.textContent = expanded ? '▲' : '▼';
        }
    }

    function setSettingsCardExpanded(card, expanded) {
        const { toggle, body, header } = getSettingsCardParts(card);
        if (!body) return;
        const ariaHost = header || toggle;
        if (ariaHost) ariaHost.setAttribute('aria-expanded', String(expanded));
        if (toggle && toggle !== ariaHost) toggle.setAttribute('aria-expanded', String(expanded));
        body.classList.toggle('is-collapsed', !expanded);
        updateSettingsCardIcon(card, toggle, expanded);
    }

    function expandSettingsCard(target) {
        const card = typeof target === 'string'
            ? (document.getElementById(target)?.closest('[data-settings-card]') || document.getElementById(target))
            : (target?.closest?.('[data-settings-card]') || target);
        if (!card) return;
        setSettingsCardExpanded(card, true);
    }

    function applySettingsCardDefaults() {
        const mobile = MOBILE_SETTINGS_MQ.matches;
        document.querySelectorAll('[data-settings-card]').forEach((card) => {
            if (card.id === 'compress-quick-presets-card' || card.hasAttribute('data-always-open')) {
                setSettingsCardExpanded(card, true);
                return;
            }
            const { toggle } = getSettingsCardParts(card);
            let expanded;
            if (card.hasAttribute('data-default-collapsed-mobile')) {
                expanded = !mobile;
            } else if (card.hasAttribute('data-default-open')) {
                expanded = true;
            } else if (toggle) {
                expanded = toggle.getAttribute('aria-expanded') === 'true';
            } else {
                expanded = !card.querySelector('.settings-card__body.is-collapsed, .settings-card-body.is-collapsed');
            }
            setSettingsCardExpanded(card, expanded);
        });
    }

    function bindSettingsCardToggle(el) {
        if (!el || el.dataset.settingsBound === '1') return;
        el.dataset.settingsBound = '1';
        el.addEventListener('click', () => {
            const card = el.closest('[data-settings-card]');
            if (!card) return;
            const { toggle, header } = getSettingsCardParts(card);
            const ariaHost = header || toggle || el;
            const expanded = ariaHost.getAttribute('aria-expanded') === 'true';
            setSettingsCardExpanded(card, !expanded);
        });
    }

    function initSettingsCards() {
        applySettingsCardDefaults();
        MOBILE_SETTINGS_MQ.addEventListener('change', applySettingsCardDefaults);

        document.querySelectorAll('[data-settings-toggle]').forEach(bindSettingsCardToggle);
        document.querySelectorAll('.settings-card__toggle').forEach((btn) => {
            if (!btn.closest('[data-settings-card]')) return;
            bindSettingsCardToggle(btn);
        });
        document.querySelectorAll('.settings-card-header, .settings-card__header').forEach((header) => {
            if (!header.closest('[data-settings-card]')) return;
            if (header.matches('button, [data-settings-toggle]')) {
                bindSettingsCardToggle(header);
                return;
            }
            const innerToggle = header.querySelector('.settings-card__toggle, button');
            if (innerToggle) bindSettingsCardToggle(innerToggle);
        });
    }

    runWhenReady(initSettingsCards);

    /** Wrap measurement tokens in static (non-data-i18n) UI copy once at boot. */
    function wrapStaticMeasures() {
        document
            .querySelectorAll(
                '.passport-for-row__spec, #pc-req-size, #pc-req-filesize, #pc-req-format, .visual-choice-grid__spec'
            )
            .forEach((el) => {
                if (el.dataset.i18n || el.dataset.measuresWrapped === '1') return;
                setMeasuredText(el, el.textContent);
                el.dataset.measuresWrapped = '1';
            });
    }
    runWhenReady(wrapStaticMeasures);

    return {
        toast,
        formatBytes,
        appendMeasuredText,
        setMeasuredText,
        renderText,
        buildFileListActions,
        track,
        trackDownload,
        downloadBlob,
        fileExtFromName,
        sizeBucket,
        appVersion,
        assetUrl,
        resolveAsset,
        assetPrefix,
        requirePdfLib,
        loadPdfLib,
        loadJsZip,
        loadScript,
        runWhenReady,
        ensureTool,
        ensureExifViewer,
        reportError,
        sniffImageFormat,
        loadHeicTo,
        convertHeicToJpegFile,
        isExpectedImageError,
        bindDropZone,
        initSettingsCards,
        expandSettingsCard,
        ensureCropper,
        loadPdfJs,
        parsePdfPageRange,
        renderPdfPageCanvas,
        loadTesseract,
        createTesseractWorker,
        parsePdfSuiteSubTab,
        syncPdfSuiteHash,
        loadExternalScript,
        loadExternalStylesheet,
    };
})();
