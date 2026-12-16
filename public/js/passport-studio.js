(function () {
    const SHEET_W = 1800;
    const SHEET_H = 1200;
    const SHEET_DPI = 300;
    const BORDER_COLOR = '#E0E0E0';
    const MIN_QUALITY = 0.35;
    const QUALITY_STEP = 0.05;

    const mmToPxPrint = (mm) => Math.round((mm / 25.4) * SHEET_DPI);
    const A4_W = Math.round((210 / 25.4) * SHEET_DPI);
    const A4_H = Math.round((297 / 25.4) * SHEET_DPI);
    const PRINT_LAYOUTS = {
        '4x6-4': { sheetW: SHEET_W, sheetH: SHEET_H, cols: 2, rows: 2, label: '4×6 in — 4 photos' },
        '4x6-6': { sheetW: SHEET_W, sheetH: SHEET_H, cols: 3, rows: 2, label: '4×6 in — 6 photos' },
        'a4-8': { sheetW: A4_W, sheetH: A4_H, cols: 2, rows: 4, label: 'A4 — 8 photos' },
        'a4-12': { sheetW: A4_W, sheetH: A4_H, cols: 3, rows: 4, label: 'A4 — 12 photos' },
    };

    function tf(key, vars, fallback) {
        var s = window.__NEXUS_TF ? window.__NEXUS_TF(key, vars) : '';
        if (s) return s;
        if (fallback != null) return fallback;
        return window.__NEXUS_T?.(key) || key;
    }

    const PRESET_REGION = {
        'india-passport-seva': 'india',
        'india-oci-vfs': 'india',
        'uae-emirates': 'uae',
        'saudi-iqama': 'saudi',
    };

    const mmToPx = (mm) => Math.round((mm / 25.4) * SHEET_DPI);

    // Portrait presets require white BG by default. No headShare in existing config → 75%.
    const PRESET_CONFIG = {
        'india-passport-seva': {
            aspect: 7 / 9,
            aspectKey: '7-9',
            portrait: true,
            whiteBgDefault: true,
            export: { w: 630, h: 810, mime: 'image/jpeg', maxBytes: 240 * 1024 },
            print: { photoW: mmToPx(35), photoH: mmToPx(45), cols: 4, rows: 2 },
        },
        'india-oci-vfs': {
            aspect: 1,
            aspectKey: '1-1',
            portrait: true,
            whiteBgDefault: true,
            export: { w: 600, h: 600, mime: 'image/jpeg', maxBytes: 250 * 1024 },
            print: { photoW: 600, photoH: 600, cols: 3, rows: 2 },
        },
        'uae-emirates': {
            aspect: 35 / 45,
            aspectKey: '35-45',
            portrait: true,
            whiteBgDefault: true,
            // ICA / Emirates ID portals: 200 KB
            export: { w: mmToPx(35), h: mmToPx(45), mime: 'image/jpeg', maxBytes: 200 * 1024 },
            print: { photoW: mmToPx(35), photoH: mmToPx(45), cols: 4, rows: 2 },
        },
        'saudi-iqama': {
            aspect: 40 / 60,
            aspectKey: '40-60',
            portrait: true,
            whiteBgDefault: true,
            headShare: 0.75,
            // Absher / Jawazat: 4×6 cm; no published KB limit
            export: { w: mmToPx(40), h: mmToPx(60), mime: 'image/jpeg', maxBytes: null },
            print: { photoW: mmToPx(40), photoH: mmToPx(60), cols: 3, rows: 2 },
        },
    };

    /** Phase 5 "Photo for" rows — portrait presets only, in display order. */
    const PHOTO_FOR = [
        { id: 'uae-emirates', nameKey: 'passportForUae', nameFallback: 'UAE Emirates ID / ICA', dims: '35 × 45 mm' },
        {
            id: 'saudi-iqama',
            nameKey: 'passportForSaudiIqama',
            nameFallback: 'Saudi iqama (Absher)',
            dims: '40 × 60 mm',
        },
        { id: 'india-passport-seva', nameKey: 'passportForIndiaSeva', nameFallback: 'India passport (Seva)' },
        { id: 'india-oci-vfs', nameKey: 'passportForIndiaOci', nameFallback: 'India OCI / VFS' },
    ];
    const DEFAULT_PRESET_ID = 'uae-emirates';
    const PRESET_PREF_KEY = 'nexus-passport-preset';
    const ZOOM_STEP = 0.1;
    const VERDICT_DELAY_MS = 450;

    function readPreferredPresetId() {
        try {
            const stored = localStorage.getItem(PRESET_PREF_KEY);
            if (stored && PRESET_CONFIG[stored]) return stored;
        } catch {
            /* ignore */
        }
        return DEFAULT_PRESET_ID;
    }

    function persistPreferredPresetId(presetId) {
        if (!presetId || !PRESET_CONFIG[presetId]) return;
        try {
            localStorage.setItem(PRESET_PREF_KEY, presetId);
        } catch {
            /* ignore */
        }
    }

    function specLine(presetId) {
        const preset = PRESET_CONFIG[presetId];
        if (!preset) return '';
        const entry = PHOTO_FOR.find((p) => p.id === presetId);
        const dims = entry?.dims || `${preset.export.w} × ${preset.export.h} px`;
        if (!preset.export.maxBytes) {
            return tf('passportSpecLineNoKb', { dims }, `${dims} · JPEG`);
        }
        const kb = Math.round(preset.export.maxBytes / 1024);
        return tf('passportSpecLine', { dims, kb }, `${dims} · JPEG · up to ${kb} KB`);
    }

    /** "{n} thing(s) to fix" — same plural rules as the Photo Checker. */
    function thingsToFix(count) {
        const n = Number(count) || 0;
        const loc = (window.__NEXUS_LOCALE || document.documentElement.getAttribute('lang') || 'en')
            .toLowerCase()
            .startsWith('ar')
            ? 'ar'
            : 'en';
        const fallback = `${n} thing${n === 1 ? '' : 's'} to fix`;
        try {
            const cat = new Intl.PluralRules(loc).select(n);
            if (loc === 'ar') {
                const key =
                    {
                        zero: 'pcThingsToFixZero',
                        one: 'pcThingsToFixOne',
                        two: 'pcThingsToFixTwo',
                        few: 'pcThingsToFixFew',
                        many: 'pcThingsToFixMany',
                        other: 'pcThingsToFixOther',
                    }[cat] || 'pcThingsToFixOther';
                return tf(key, { count: n }, fallback);
            }
            return cat === 'one'
                ? tf('pcThingsToFixOne', { count: n }, fallback)
                : tf('pcThingsToFixOther', { count: n }, fallback);
        } catch {
            return fallback;
        }
    }

    function prefersReducedMotion() {
        return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    }

    function spriteIcon(id, cls) {
        return `<svg class="icon ${cls}" aria-hidden="true"><use href="/icons/sprite.svg#${id}"></use></svg>`;
    }

    const state = {
        sourceBitmap: null,
        bitmap: null,
        objectUrl: null,
        presetId: '',
        zoom: 1,
        panX: 0,
        panY: 0,
        dragging: false,
        dragStart: null,
        croppedPortrait: null,
        whiteBackground: true,
        whiteBgFailed: false,
        whiteBgBusy: false,
        frameMessage: '',
        lastExportMeta: null,
        whiteBgGen: 0,
        userAdjustedFraming: false,
        /** Face box (in state.bitmap pixels) from the last auto-fit; drives the head-size label. */
        faceBox: null,
        lastClamp: null,
        /** White background requested but the AI model is not cached — waiting for consent. */
        bgConsentPending: false,
        verdictGen: 0,
        verdictTimer: null,
    };

    const els = {};
    const Framing = () => window.NexusPassportFraming;

    function getPreset() {
        return PRESET_CONFIG[state.presetId] || null;
    }

    function setStatus(msg) {
        if (els.status) els.status.textContent = msg || '';
    }

    function setFrameMessage(msg) {
        state.frameMessage = msg || '';
        const el = document.getElementById('passport-frame-msg');
        if (el) {
            el.textContent = state.frameMessage;
            el.classList.toggle('is-hidden', !state.frameMessage);
        }
    }

    // Largest output across all presets (digital + print) is india-passport-seva at 630x810 px.
    // A typical portrait crop uses ~45% of source height (zoom up to ~2.2x), so:
    // - Normal devices: 810 * 2.22 ≈ 1800 px long side (1800x1350 on 4:3, plenty for 630x810).
    // - Low-spec devices: 1280 px long side (still > 810 px minimum for any preset export).
    const PASSPORT_MAX_INPUT_SIDE = 1800;
    const PASSPORT_LOW_SPEC_MAX_INPUT_SIDE = 1280;

    function setWhiteBgError(msg, opts = {}) {
        const el = document.getElementById('passport-white-bg-error');
        if (el) {
            el.textContent = msg || '';
            el.classList.toggle('is-hidden', !msg);
        }
        document.getElementById('passport-bg-retry-btn')?.classList.toggle('is-hidden', !msg);
        document
            .getElementById('passport-bg-continue-btn')
            ?.classList.toggle('is-hidden', !(msg && opts.showContinue));
    }

    /** Success / "kept as is" line under the white background switch. */
    function setBgResult(kind) {
        const el = document.getElementById('passport-bg-result');
        if (!el) return;
        const text =
            kind === 'done'
                ? tf('passportBgDone', null, 'The background is now white.')
                : kind === 'off'
                  ? tf('passportBgOffKept', null, 'The background was left as in your photo.')
                  : '';
        el.textContent = text;
        el.classList.toggle('is-hidden', !text);
        el.classList.toggle('passport-bg-result--success', kind === 'done');
    }

    function showBgConsent(show) {
        state.bgConsentPending = !!show;
        document.getElementById('passport-bg-consent')?.classList.toggle('is-hidden', !show);
    }

    function isBgModelCached() {
        return !!window.NexusTools?.isBgModelCached?.();
    }

    async function verifyBgModelCached() {
        if (window.NexusTools?.verifyBgModelCached) {
            return !!(await window.NexusTools.verifyBgModelCached());
        }
        return isBgModelCached();
    }

    let pendingFailedAction = null;

    function syncExportPrintBusy(label) {
        const busy = !!state.whiteBgBusy;
        if (els.exportBtn) els.exportBtn.disabled = busy;
        if (els.printBtn) els.printBtn.disabled = busy;
        if (els.printSheetBtn) els.printSheetBtn.disabled = busy;
        const reason = document.getElementById('passport-export-busy-reason');
        if (reason) {
            const text = busy ? label || reason.textContent || '' : '';
            reason.textContent = text;
            reason.classList.toggle('is-hidden', !busy || !text);
        }
    }

    function showExportWhiteWarn(action) {
        pendingFailedAction = action || null;
        document.getElementById('passport-export-warn')?.classList.toggle('is-hidden', !action);
    }

    function setBgProgress(visible, pct, label) {
        const wrap = document.getElementById('passport-bg-progress');
        const bar = document.getElementById('passport-bg-bar');
        const status = document.getElementById('passport-bg-status');
        wrap?.classList.toggle('is-hidden', !visible);
        if (bar && pct != null) bar.style.width = `${Math.round(pct)}%`;
        if (status && label) status.textContent = label;
        syncExportPrintBusy(visible ? label : '');
    }

    function clearBitmap() {
        state.whiteBgGen += 1;
        if (state.whiteBgBusy) {
            window.NexusTools?.cancelBackgroundRemoval?.();
        }
        state.whiteBgBusy = false;
        state.sourceBitmap?.close?.();
        if (state.bitmap && state.bitmap !== state.sourceBitmap) {
            state.bitmap.close?.();
        }
        state.sourceBitmap = null;
        state.bitmap = null;
        if (state.objectUrl) {
            URL.revokeObjectURL(state.objectUrl);
            state.objectUrl = null;
        }
        state.croppedPortrait = null;
        state.whiteBgFailed = false;
        state.userAdjustedFraming = false;
        state.faceBox = null;
        state.lastClamp = null;
        clearTimeout(state.verdictTimer);
        state.verdictGen += 1;
        setWhiteBgError('');
        setBgResult(null);
        showBgConsent(false);
        showExportWhiteWarn(null);
        setFrameMessage('');
        setBgProgress(false);
        syncExportPrintBusy();
        clearPrecheck();
        updateHeadPct();
        updateDownloadButton(null, null);
    }

    function releaseCanvas(canvas) {
        if (!canvas) return;
        try {
            canvas.width = 0;
            canvas.height = 0;
        } catch {
            /* ignore */
        }
    }

    function updatePassportWarnings() {
        const select = els.presetSelect;
        const warnings = els.warnings;
        if (!select || !warnings) return;

        const region = PRESET_REGION[select.value];
        // UAE "Smart Portal Target…" copy removed in Phase 4b — only India warning remains.
        const warningKey = region === 'india' ? 'passportWarningIndia' : '';
        const warningText = warningKey ? tf(warningKey, null, '') : '';
        if (!region || !warningText) {
            warnings.classList.add('is-hidden');
            warnings.textContent = '';
            warnings.removeAttribute('data-region');
            return;
        }

        warnings.textContent = warningText;
        warnings.dataset.region = region;
        warnings.classList.remove('is-hidden');
    }

    function applyAspectUI(preset) {
        const key = preset?.aspectKey || '7-9';
        els.previewWrap?.setAttribute('data-aspect', key);
        els.previewStage?.setAttribute('data-aspect', key);
    }

    function syncWhiteBgUI() {
        const preset = getPreset();
        const row = document.getElementById('passport-white-bg-row');
        const toggle = document.getElementById('passport-white-bg');
        const show = !!(preset && preset.portrait && preset.whiteBgDefault !== false);
        row?.classList.toggle('is-hidden', !show);
        if (toggle) {
            toggle.setAttribute('role', 'switch');
            if (show) toggle.checked = !!state.whiteBackground;
            toggle.setAttribute('aria-checked', String(!!toggle.checked));
        }
    }

    function applyClampToState(destW, destH) {
        const bmp = state.bitmap;
        const framing = Framing();
        if (!bmp || !framing) return null;
        const clamped = framing.clampCoverTransform({
            srcW: bmp.width,
            srcH: bmp.height,
            destW,
            destH,
            zoom: state.zoom,
            panX: state.panX,
            panY: state.panY,
            whiteBackground: !!state.whiteBackground,
        });
        state.zoom = clamped.zoom;
        state.panX = clamped.panX;
        state.panY = clamped.panY;
        state.lastClamp = { drawH: clamped.drawH, destH };
        if (els.zoom) els.zoom.value = String(clamped.zoom);
        return clamped;
    }

    /** Crown-to-chin share of the frame, from the framing transform (not a fresh detection). */
    function updateHeadPct() {
        const label = document.getElementById('passport-head-pct');
        const box = state.faceBox;
        const c = state.lastClamp;
        const bmp = state.bitmap;
        let pct = null;
        if (box && c && bmp && bmp.height && c.destH) {
            // face-api box ≈ eyebrows→chin; crown ≈ top − 0.5×height (same estimate as the framing maths).
            const crownToChin = 1.5 * box.height;
            pct = Math.round(((crownToChin * (c.drawH / bmp.height)) / c.destH) * 100);
        }
        if (label) {
            label.textContent =
                pct == null
                    ? tf('passportHeadPctNone', null, 'Head size')
                    : tf('passportHeadPct', { pct }, `Head size ${pct}%`);
            if (pct == null) label.removeAttribute('data-state');
            else label.dataset.state = pct >= 70 && pct <= 80 ? 'ok' : 'off';
        }
        updateZoomButtons();
        return pct;
    }

    function updateZoomButtons() {
        const min = parseFloat(els.zoom?.min) || 1;
        const max = parseFloat(els.zoom?.max) || 3;
        const has = !!state.bitmap;
        if (els.zoomMinus) els.zoomMinus.disabled = !has || state.zoom <= min + 0.001;
        if (els.zoomPlus) els.zoomPlus.disabled = !has || state.zoom >= max - 0.001;
        if (els.autofitBtn) els.autofitBtn.disabled = !has;
    }

    function drawCropToContext(ctx, bitmap, destW, destH) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, destW, destH);
        const clamped = applyClampToState(destW, destH);
        if (!clamped) return;
        ctx.drawImage(bitmap, clamped.x, clamped.y, clamped.drawW, clamped.drawH);
    }

    function renderPreview() {
        const preset = getPreset();
        if (!preset || !state.bitmap || !els.previewCanvas || !els.previewWrap) return;

        const rect = els.previewWrap.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const cw = Math.max(1, Math.round(rect.width * dpr));
        const ch = Math.max(1, Math.round(rect.height * dpr));
        const canvas = els.previewCanvas;
        canvas.width = cw;
        canvas.height = ch;
        const ctx = canvas.getContext('2d');
        drawCropToContext(ctx, state.bitmap, cw, ch);
        updateHeadPct();
    }

    async function canvasToBlob(canvas, mime, quality) {
        if (canvas.convertToBlob) {
            return canvas.convertToBlob({ type: mime, quality });
        }
        return new Promise((resolve, reject) => {
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Export failed'))), mime, quality);
        });
    }

    async function compressCanvasToLimit(canvas, mime, maxBytes) {
        let best = null;
        for (let q = 0.92; q >= MIN_QUALITY - 0.001; q -= QUALITY_STEP) {
            const rounded = Math.round(q * 100) / 100;
            const blob = await canvasToBlob(canvas, mime, rounded);
            if (!best || blob.size < best.size) best = blob;
            if (blob.size <= maxBytes) return blob;
        }
        return best;
    }

    function ensureExportReady() {
        if (getPreset() && state.bitmap) return true;
        const msg = tf(
            'passportNeedPhotoAndPreset',
            null,
            'Load a photo and select a preset first.'
        );
        setStatus(msg);
        window.NexusTools?.toast?.(msg, 'warn');
        return false;
    }

    function makeExportCanvas(w, h) {
        // Prefer HTMLCanvasElement so face-api / getImageData work for pre-checks.
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        return canvas;
    }

    async function renderExportCanvas() {
        if (!ensureExportReady()) return null;
        const preset = getPreset();
        const { w, h } = preset.export;
        const canvas = makeExportCanvas(w, h);
        // Pre-check reads pixels via getImageData — opt into the frequent-read path.
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        drawCropToContext(ctx, state.bitmap, w, h);
        return { canvas, w, h, mime: preset.export.mime, maxBytes: preset.export.maxBytes };
    }

    /**
     * @param {{ allowOversize?: boolean }} [opts] — allowOversize returns the smallest encode even if it
     * exceeds the portal limit (the verdict card already tells the user, "Download anyway" proceeds).
     */
    async function renderDigitalExport(opts = {}) {
        const rendered = await renderExportCanvas();
        if (!rendered) return null;
        const { canvas, mime, maxBytes, w, h } = rendered;
        try {
            let blob = await canvasToBlob(canvas, mime, 0.92);
            if (maxBytes && blob.size > maxBytes) {
                blob = await compressCanvasToLimit(canvas, mime, maxBytes);
            }
            if (maxBytes && blob.size > maxBytes && !opts.allowOversize) {
                throw new Error(
                    `Could not compress below ${Math.round(maxBytes / 1024)} KB — try a simpler background.`
                );
            }
            state.lastExportMeta = { w, h, mime, size: blob.size };
            return blob;
        } finally {
            releaseCanvas(canvas);
        }
    }

    async function refreshCroppedPortrait(opts = {}) {
        const blob = await renderDigitalExport(opts);
        if (!blob) return null;
        state.croppedPortrait = blob;
        return state.croppedPortrait;
    }

    function downloadBlob(blob, filename, toolId = 'passport-studio') {
        window.NexusTools.downloadBlob(blob, filename, toolId || 'passport-studio');
    }

    function clearPrecheck() {
        const el = document.getElementById('passport-precheck');
        if (el) {
            el.innerHTML = '';
            el.removeAttribute('aria-busy');
            el.classList.add('is-hidden');
        }
    }

    function showPrecheckChecking() {
        const el = document.getElementById('passport-precheck');
        if (!el) return;
        el.classList.remove('is-hidden');
        el.setAttribute('aria-busy', 'true');
        // Keep the previous verdict on screen while re-checking; only show text on first run.
        if (!el.firstChild) {
            el.className = 'passport-precheck';
            const p = document.createElement('p');
            p.className = 'passport-precheck__verdict';
            p.textContent = tf('passportPrecheckChecking', null, 'Checking your photo…');
            el.appendChild(p);
        }
    }

    function renderPrecheck(result) {
        const el = document.getElementById('passport-precheck');
        if (!el) return;
        el.classList.remove('is-hidden');
        el.removeAttribute('aria-busy');
        el.className = `passport-precheck ${result.ok ? 'passport-precheck--ok' : 'passport-precheck--fix'}`;
        el.innerHTML = '';
        const verdict = document.createElement('p');
        verdict.className = 'passport-precheck__verdict';
        verdict.innerHTML = result.ok
            ? spriteIcon('check-circle', 'icon--success')
            : spriteIcon('alert-triangle', 'icon--warn');
        verdict.appendChild(document.createTextNode(` ${result.verdict}`));
        el.appendChild(verdict);
        if (result.issues?.length) {
            const ul = document.createElement('ul');
            ul.className = 'passport-precheck__list';
            result.issues.forEach((line) => {
                const li = document.createElement('li');
                li.className = 'passport-precheck__issue';
                li.innerHTML = `${spriteIcon('alert-triangle', 'icon--warn')}<span class="passport-precheck__issue-text"></span>`;
                const text = li.querySelector('.passport-precheck__issue-text');
                if (text) text.textContent = line;
                ul.appendChild(li);
            });
            el.appendChild(ul);
        }
        if (result.notes?.length) {
            const notes = document.createElement('ul');
            notes.className = 'passport-precheck__list passport-precheck__notes';
            result.notes.forEach((line) => {
                const li = document.createElement('li');
                li.className = 'passport-precheck__note';
                li.textContent = line;
                notes.appendChild(li);
            });
            el.appendChild(notes);
        }
    }

    function updateDownloadButton(blob, ok) {
        const btn = els.exportBtn;
        if (!btn) return;
        if (!blob) {
            const label = tf('passportDownloadDigital', null, 'Download photo');
            if (window.NexusTools.setMeasuredText) window.NexusTools.setMeasuredText(btn, label);
            else btn.textContent = label;
            btn.classList.add('btn-primary');
            btn.classList.remove('btn-secondary');
            return;
        }
        const size = Math.round(blob.size / 1024);
        const key = ok === false ? 'passportDownloadAnyway' : 'passportDownloadPhoto';
        const fallback =
            ok === false ? `Download anyway (${size} KB)` : `Download photo (${size} KB)`;
        window.NexusTools.renderText(btn, key, { size }, fallback);
        btn.classList.toggle('btn-primary', ok !== false);
        btn.classList.toggle('btn-secondary', ok === false);
    }

    /**
     * Pre-download checks on the rendered export canvas.
     * Background via NexusPhotoBgAnalyze; face size uses crown-to-chin share
     * (face-api box ≈ eyebrows→chin; crown ≈ top − 0.5×height). Centering /
     * size thresholds match Photo Checker where applicable.
     */
    async function runPreDownloadChecks(blob, opts = {}) {
        const rendered = await renderExportCanvas();
        if (!rendered) return null;
        const { canvas, w, h, maxBytes } = rendered;
        const issues = [];
        try {
            const detection = await window.NexusTools.detectAllFaces(canvas);
            let faceBox = null;
            if (!detection.length) {
                issues.push(
                    tf('passportPrecheckNoFace', null, 'No face detected in the export crop.')
                );
            } else if (detection.length > 1) {
                issues.push(
                    tf(
                        'passportPrecheckMultiFace',
                        null,
                        'More than one face in the export — use a photo with only you.'
                    )
                );
            } else {
                faceBox = detection[0].detection.box;
                const crownY = faceBox.y - 0.5 * faceBox.height;
                const chinY = faceBox.y + faceBox.height;
                const headShare = (chinY - crownY) / h;
                if (headShare < 0.7 || headShare > 0.8) {
                    issues.push(
                        tf(
                            'passportPrecheckFaceSize',
                            { pct: Math.round(headShare * 100) },
                            `Face height is ${Math.round(headShare * 100)}% of the photo (aim for 70–80%).`
                        )
                    );
                }
                const pc = window.NexusPhotoChecker;
                const centered = pc
                    ? pc.isFaceCentered(faceBox, w)
                    : Math.abs(faceBox.x + faceBox.width / 2 - w / 2) / w <= 0.15;
                if (!centered) {
                    issues.push(
                        tf(
                            'passportPrecheckCentered',
                            null,
                            'Face is not centred — drag the preview to centre it.'
                        )
                    );
                }

                const analyze = window.NexusPhotoBgAnalyze?.analyzeBackground;
                if (analyze) {
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    const imageData = ctx.getImageData(0, 0, w, h);
                    const bg = analyze(imageData, faceBox);
                    if (bg.status === 'warn') {
                        issues.push(
                            bg.warnKind === 'dark'
                                ? tf(
                                      'pcWarnBackgroundDark',
                                      null,
                                      'Background appears dark or coloured — use a plain white background'
                                  )
                                : tf(
                                      'pcWarnBackground',
                                      null,
                                      'Background may not be white — UAE portals require a plain white or off-white background'
                                  )
                        );
                    } else if (bg.status === 'skip') {
                        issues.push(
                            tf(
                                'passportPrecheckBgSkip',
                                null,
                                'Could not verify the background — try again after the model loads.'
                            )
                        );
                    }
                }
            }

            const checkBlob = blob || (await canvasToBlob(canvas, 'image/jpeg', 0.92));
            let fileSizeNote = '';
            if (maxBytes && checkBlob.size > maxBytes) {
                issues.push(
                    tf(
                        'passportPrecheckFileSize',
                        { kb: Math.round(checkBlob.size / 1024), limit: Math.round(maxBytes / 1024) },
                        `File is ${Math.round(checkBlob.size / 1024)} KB — exceeds the ${Math.round(maxBytes / 1024)} KB limit.`
                    )
                );
            } else if (!maxBytes && checkBlob) {
                // Informational only — Absher does not publish a KB limit (not a fail).
                fileSizeNote = tf(
                    'passportPrecheckFileSizeInfo',
                    { kb: Math.round(checkBlob.size / 1024) },
                    `File size: ${Math.round(checkBlob.size / 1024)} KB (no published Absher limit).`
                );
            }

            const ok = issues.length === 0;
            const notes = fileSizeNote ? [fileSizeNote] : [];
            const result = {
                ok,
                verdict: ok
                    ? tf('passportPrecheckReady', null, 'Ready to upload')
                    : thingsToFix(issues.length),
                issues,
                notes,
            };
            if (!opts.isStale?.()) renderPrecheck(result);
            return result;
        } finally {
            releaseCanvas(canvas);
        }
    }

    /** Debounced re-check of the current crop: updates the verdict card and the Download label. */
    function scheduleVerdict(delay = VERDICT_DELAY_MS) {
        clearTimeout(state.verdictTimer);
        state.verdictGen += 1;
        if (!state.bitmap || !getPreset()) return;
        showPrecheckChecking();
        state.verdictTimer = setTimeout(() => {
            refreshVerdict().catch((err) => console.warn('[passport-studio] verdict failed:', err));
        }, delay);
    }

    async function refreshVerdict() {
        clearTimeout(state.verdictTimer);
        const gen = ++state.verdictGen;
        if (!state.bitmap || !getPreset()) return null;
        // The white-background pass reschedules this when it finishes.
        if (state.whiteBgBusy) return null;
        const isStale = () => gen !== state.verdictGen;
        showPrecheckChecking();
        let blob = null;
        try {
            blob = await renderDigitalExport({ allowOversize: true });
        } catch (err) {
            console.warn('[passport-studio] export for verdict failed:', err);
        }
        if (isStale()) return null;
        if (blob) state.croppedPortrait = blob;
        let result = null;
        try {
            result = await runPreDownloadChecks(blob, { isStale });
        } catch (err) {
            console.warn('[passport-studio] precheck failed:', err);
        }
        if (isStale()) return null;
        updateDownloadButton(blob, result ? result.ok : null);
        return result;
    }

    /** Pan/zoom/auto-fit/background changed — drop cached exports and re-check shortly. */
    function onFramingChanged() {
        state.croppedPortrait = null;
        scheduleVerdict();
    }

    async function ensureCroppedPortrait() {
        return state.croppedPortrait || (await refreshCroppedPortrait({ allowOversize: true }));
    }

    function getPrintSelection() {
        const checked = document.querySelector('input[name="passport-print-layout"]:checked');
        const raw = checked?.value || document.getElementById('passport-print-layout')?.value || '4x6-4';
        const layoutKey = PRINT_LAYOUTS[raw] ? raw : '4x6-4';
        return {
            layoutKey,
            layout: PRINT_LAYOUTS[layoutKey],
            cropMarks: !!document.getElementById('passport-crop-marks')?.checked,
        };
    }

    function drawPrintSheet(portraitBitmap, preset, layout, showCropMarks) {
        const { photoW, photoH } = preset.print;
        const { sheetW, sheetH, cols, rows } = layout;
        const sheet = makeExportCanvas(sheetW, sheetH);
        const ctx = sheet.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, sheetW, sheetH);

        const gridW = cols * photoW;
        const gridH = rows * photoH;
        const offsetX = Math.round((sheetW - gridW) / 2);
        const offsetY = Math.round((sheetH - gridH) / 2);

        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < cols; col++) {
                const x = offsetX + col * photoW;
                const y = offsetY + row * photoH;
                ctx.drawImage(portraitBitmap, x, y, photoW, photoH);
                ctx.strokeStyle = BORDER_COLOR;
                ctx.lineWidth = 1;
                ctx.strokeRect(x + 0.5, y + 0.5, photoW - 1, photoH - 1);
                if (showCropMarks) {
                    const mark = 12;
                    ctx.strokeStyle = '#888';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(x - mark, y);
                    ctx.lineTo(x, y);
                    ctx.moveTo(x, y - mark);
                    ctx.lineTo(x, y);
                    ctx.moveTo(x + photoW, y);
                    ctx.lineTo(x + photoW + mark, y);
                    ctx.moveTo(x + photoW, y - mark);
                    ctx.lineTo(x + photoW, y);
                    ctx.moveTo(x - mark, y + photoH);
                    ctx.lineTo(x, y + photoH);
                    ctx.moveTo(x, y + photoH);
                    ctx.lineTo(x, y + photoH + mark);
                    ctx.moveTo(x + photoW, y + photoH);
                    ctx.lineTo(x + photoW + mark, y + photoH);
                    ctx.moveTo(x + photoW, y + photoH);
                    ctx.lineTo(x + photoW, y + photoH + mark);
                    ctx.stroke();
                }
            }
        }
        return sheet;
    }

    function blobToDataUrl(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error || new Error('Could not read photo'));
            reader.readAsDataURL(blob);
        });
    }

    /** "Save as JPEG": download the selected sheet layout at 300 DPI. */
    async function generatePrintSheet() {
        if (!ensureExportReady()) return;

        const preset = getPreset();
        const { layoutKey, layout, cropMarks } = getPrintSelection();
        const portrait = await ensureCroppedPortrait();
        if (!portrait) return;
        const portraitBitmap = await decodeBitmap(portrait);

        let sheet = null;
        try {
            sheet = drawPrintSheet(portraitBitmap, preset, layout, cropMarks);
            const blob = await canvasToBlob(sheet, 'image/jpeg', 0.95);
            downloadBlob(blob, `passport-print-sheet-${layoutKey}-${state.presetId}.jpg`, 'passport-studio');
            setStatus(
                tf(
                    'passportStatusPrintReady',
                    { count: layout.cols * layout.rows, dpi: SHEET_DPI, w: layout.sheetW, h: layout.sheetH },
                    `Print sheet ready — ${layout.cols * layout.rows} photos at ${SHEET_DPI} DPI (${layout.sheetW}×${layout.sheetH} px).`
                )
            );
        } finally {
            portraitBitmap.close();
            releaseCanvas(sheet);
        }
    }

    async function printPhotoSheet() {
        if (!ensureExportReady()) return;

        const preset = getPreset();
        const { layout, cropMarks } = getPrintSelection();
        const { photoW, photoH } = preset.print;
        const { sheetW, sheetH, cols, rows } = layout;

        const portrait = await ensureCroppedPortrait();
        if (!portrait) return;
        const dataUrl = await blobToDataUrl(portrait);

        const frame = document.getElementById('print-frame');
        if (!frame) return;

        const cropClass = cropMarks ? ' show-crop-marks' : '';
        frame.innerHTML = `
            <div class="print-photo-sheet">
                ${Array.from({ length: cols * rows })
                    .map(
                        () =>
                            `<div class="print-photo-cell${cropClass}">
                        <img src="${dataUrl}" width="${Math.round((photoW / SHEET_DPI) * 96)}" height="${Math.round((photoH / SHEET_DPI) * 96)}" alt="Passport photo">
                    </div>`
                    )
                    .join('')}
            </div>`;
        try {
            window.print();
        } catch (printErr) {
            if (isPrintUnsupportedError(printErr)) {
                const msg = tf(
                    'passportPrintUnavailable',
                    null,
                    'Printing isn’t available in this browser. Download the sheet instead, then print from Photos or Files.'
                );
                setStatus(msg);
                window.NexusTools?.toast?.(msg, 'warn');
                frame.innerHTML = '';
                return;
            }
            throw printErr;
        }
        setTimeout(() => {
            frame.innerHTML = '';
        }, 500);

        setStatus(
            tf(
                'passportStatusPrintReady',
                { count: cols * rows, dpi: SHEET_DPI, w: sheetW, h: sheetH },
                `Print sheet ready — ${cols * rows} photos.`
            )
        );
    }

    function setPrintPanelOpen(open) {
        const panel = document.getElementById('passport-print-panel');
        const toggle = document.getElementById('passport-print-toggle');
        panel?.classList.toggle('is-hidden', !open);
        toggle?.setAttribute('aria-expanded', String(!!open));
        toggle?.classList.toggle('is-open', !!open);
        if (open) {
            panel?.scrollIntoView({
                behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                block: 'nearest',
            });
        }
    }

    function syncPrintLayoutUI() {
        document.querySelectorAll('input[name="passport-print-layout"]').forEach((input) => {
            input.closest('label')?.classList.toggle('is-selected', input.checked);
        });
    }

    function clearPassportPhoto() {
        clearBitmap();
        resetTransform();
        releaseCanvas(els.previewCanvas);
        setPrintPanelOpen(false);
        showEditor(false);
        setStatus(tf('passportStatusCleared', null, 'Photo cleared. Choose another portrait when ready.'));
    }

    function showEditor(show) {
        els.dropZone?.classList.toggle('is-hidden', show);
        els.editor?.classList.toggle('is-hidden', !show);
        document.querySelector('.passport-maker-layout')?.classList.toggle('has-photo', show);
        // New layout: anything that only makes sense with a photo loaded.
        document.querySelectorAll('[data-passport-requires-photo]').forEach((el) => {
            el.classList.toggle('is-hidden', !show);
        });
        // Legacy Phase 4 sidebar cards (ignored if the markup no longer has them).
        const cropCard = document.getElementById('passport-sidebar-crop');
        const exportCard = document.getElementById('passport-sidebar-export');
        cropCard?.classList.toggle('is-hidden', !show);
        exportCard?.classList.toggle('is-hidden', !show);
        if (show) {
            window.NexusTools?.expandSettingsCard?.(cropCard);
            window.NexusTools?.expandSettingsCard?.(exportCard);
            els.biometricOverlay?.classList.remove('is-hidden');
            requestAnimationFrame(renderPreview);
            requestAnimationFrame(() => {
                els.previewStage?.scrollIntoView({
                    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                    block: 'nearest',
                });
            });
        }
        updateZoomButtons();
    }

    function resetTransform() {
        state.zoom = 1;
        state.panX = 0;
        state.panY = 0;
        if (els.zoom) els.zoom.value = '1';
    }

    function isDecodeError(err) {
        const name = err?.name || '';
        const msg = String(err?.message || err || '');
        return (
            name === 'InvalidStateError' ||
            name === 'EncodingError' ||
            /could not be decoded|decode|EncodingError|InvalidStateError/i.test(msg)
        );
    }

    function isPrintUnsupportedError(err) {
        const msg = String(err?.message || err || '');
        return /webkit\.messageHandlers\.print|print\.postMessage|printing is not available/i.test(msg);
    }

    async function decodeBitmap(source) {
        try {
            return await createImageBitmap(source);
        } catch (primary) {
            if (!(source instanceof Blob)) throw primary;
            const url = URL.createObjectURL(source);
            try {
                const img = await new Promise((resolve, reject) => {
                    const el = new Image();
                    el.onload = () => resolve(el);
                    el.onerror = () => reject(primary);
                    el.src = url;
                });
                return await createImageBitmap(img);
            } finally {
                URL.revokeObjectURL(url);
            }
        }
    }

    function eyeMidXFromLandmarks(landmarks) {
        try {
            const left = landmarks.getLeftEye();
            const right = landmarks.getRightEye();
            const lx = left.reduce((s, p) => s + p.x, 0) / left.length;
            const rx = right.reduce((s, p) => s + p.x, 0) / right.length;
            return (lx + rx) / 2;
        } catch {
            return null;
        }
    }

    async function autoFrameFromFace() {
        const preset = getPreset();
        const bmp = state.bitmap;
        const framing = Framing();
        if (!preset || !bmp || !framing) return;

        const face = await window.NexusTools.detectFace(bmp);
        // Photo was replaced / cleared while detecting.
        if (state.bitmap !== bmp) return;
        if (!face) {
            state.faceBox = null;
            setFrameMessage(
                tf(
                    'passportNoFace',
                    null,
                    "We couldn't find a face. Position your face inside the guide manually."
                )
            );
            return;
        }
        if (face.multiple) {
            state.faceBox = null;
            setFrameMessage(
                tf(
                    'passportMultiFace',
                    null,
                    'We found more than one face. Use a photo with only you in it.'
                )
            );
            return;
        }

        const box = face.box;
        state.faceBox = { x: box.x, y: box.y, width: box.width, height: box.height };
        let eyeMid =
            face.landmarks != null ? eyeMidXFromLandmarks(face.landmarks) : null;
        if (eyeMid == null) eyeMid = box.x + box.width / 2;

        const destW = preset.export.w;
        const destH = preset.export.h;
        // No headShare in existing PRESET_CONFIG — default 75% (UAE 70–80% band).
        const framed = framing.computeAutoFrame({
            srcW: bmp.width,
            srcH: bmp.height,
            destW,
            destH,
            faceBox: { x: box.x, y: box.y, width: box.width, height: box.height },
            eyeMidX: eyeMid,
            headShare: preset.headShare != null ? preset.headShare : 0.75,
            crownInset: 0.09,
            whiteBackground: !!state.whiteBackground,
        });

        state.zoom = framed.zoom;
        state.panX = framed.panX;
        state.panY = framed.panY;
        if (els.zoom) els.zoom.value = String(framed.zoom);

        if (framed.insufficientHeadroom && !state.whiteBackground) {
            setFrameMessage(
                tf(
                    'passportInsufficientHeadroom',
                    null,
                    "There isn't enough space above your head in this photo. Turn on White background or use a photo with more space above you."
                )
            );
        } else {
            setFrameMessage('');
        }
    }

    /**
     * @param {boolean} enabled
     * @param {{ consented?: boolean }} [opts] — consented: the user pressed "Download and make it white"
     * (or "Try again"), so the AI model may be fetched even if it is not cached yet.
     */
    async function applyWhiteBackground(enabled, opts = {}) {
        if (enabled && state.whiteBgBusy && state.whiteBackground) return;
        const gen = ++state.whiteBgGen;
        state.whiteBackground = !!enabled;
        syncWhiteBgUI();
        setBgResult(null);
        if (!state.sourceBitmap) return;

        if (!enabled) {
            if (state.whiteBgBusy) {
                window.NexusTools?.cancelBackgroundRemoval?.();
            }
            showBgConsent(false);
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = state.sourceBitmap;
            state.whiteBgFailed = false;
            setWhiteBgError('');
            showExportWhiteWarn(null);
            setBgProgress(false);
            state.whiteBgBusy = false;
            syncExportPrintBusy();
            await autoFrameFromFace();
            if (gen !== state.whiteBgGen) return;
            renderPreview();
            setBgResult('off');
            onFramingChanged();
            return;
        }

        // Never pull the ~55 MB model without the user's say-so.
        if (!opts.consented && !(await verifyBgModelCached())) {
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = state.sourceBitmap;
            state.whiteBgBusy = false;
            syncExportPrintBusy();
            setWhiteBgError('');
            setBgProgress(false);
            showBgConsent(true);
            await autoFrameFromFace();
            if (gen !== state.whiteBgGen) return;
            renderPreview();
            onFramingChanged();
            return;
        }

        showBgConsent(false);
        showExportWhiteWarn(null);
        state.whiteBgBusy = true;
        setWhiteBgError('');
        setBgProgress(true, 5, tf('passportBgMaking', { n: 5 }, 'Making the background white… 5%'));
        const bgStart = Date.now();
        try {
            const lowSpec = !!window.NexusTools?.isLowSpecDevice?.();
            const maxInputSide = lowSpec
                ? PASSPORT_LOW_SPEC_MAX_INPUT_SIDE
                : PASSPORT_MAX_INPUT_SIDE;
            const inputBitmap = await createImageBitmap(state.sourceBitmap);

            const cutout = await window.NexusTools.removeBackground(inputBitmap, {
                featherPx: 0,
                maxInputSide,
                opaque: true,
                onProgress: (p) => {
                    if (gen !== state.whiteBgGen) return;
                    if (p.phase === 'compute' && !p.pct) {
                        setBgProgress(
                            true,
                            60,
                            lowSpec
                                ? tf(
                                      'passportBgProcessingSlow',
                                      null,
                                      'Removing background… This can take up to 3 minutes on this phone'
                                  )
                                : tf('passportBgProcessing', null, 'Removing background…')
                        );
                        return;
                    }
                    const pct =
                        p.phase === 'download'
                            ? 10 + (p.pct || 0) * 0.5
                            : p.phase === 'compute'
                              ? 60 + (p.pct || 0) * 0.35
                              : p.pct || 20;
                    const n = Math.min(99, Math.round(pct));
                    setBgProgress(
                        true,
                        pct,
                        tf('passportBgMaking', { n }, `Making the background white… ${n}%`)
                    );
                },
            });
            if (gen !== state.whiteBgGen || !state.whiteBackground) return;
            const composited = await window.NexusTools.compositeOnWhiteFullRes(
                state.sourceBitmap,
                cutout,
                2
            );
            if (gen !== state.whiteBgGen || !state.whiteBackground) {
                composited.close?.();
                return;
            }
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = composited;
            state.whiteBgFailed = false;
            setWhiteBgError('');
            setBgProgress(false);
            if (!state.userAdjustedFraming) {
                await autoFrameFromFace();
                if (gen !== state.whiteBgGen) return;
            }
            renderPreview();
            setBgResult('done');
            // Release the busy flag before scheduling so refreshVerdict is not skipped.
            state.whiteBgBusy = false;
            syncExportPrintBusy();
            onFramingChanged();
        } catch (err) {
            if (gen !== state.whiteBgGen || err?.bgCancelled) return;
            console.error('[passport-studio] white bg failed:', err);
            const sentryCtx = err?.sentryContext
                ? { tool: 'passport-studio', action: 'white-background', ...err.sentryContext }
                : {
                      tool: 'passport-studio',
                      action: 'white-background',
                      phase: err?.bgPhase || 'processing',
                      elapsedMs: err?.elapsedMs ?? Date.now() - bgStart,
                  };
            window.NexusSentry?.captureException?.(err, sentryCtx);
            state.whiteBgFailed = true;
            // Keep switch ON so the user can retry; fall back to original pixels.
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = state.sourceBitmap;
            {
                const raw = String(err?.message || err || '');
                const isTimedOut = !!(err?.bgTimedOut || /processing timed out/i.test(raw));
                const isNetwork =
                    !isTimedOut &&
                    /network|fetch|Failed to fetch|Load failed|offline|stalled|timed out|abort/i.test(
                        raw
                    );
                const dlState = window.NexusTools?.getBgModelDownloadState?.() || {};
                const bytesDone = err?.bytesDone ?? dlState.bytesDone ?? 0;
                const bytesTotal = err?.bytesTotal ?? dlState.bytesTotal ?? 0;
                if (isTimedOut) {
                    setWhiteBgError(
                        tf(
                            'passportBgTimeoutError',
                            null,
                            'This device is too slow for the automatic white background.'
                        ),
                        { showContinue: true }
                    );
                } else if (
                    isNetwork &&
                    bytesDone > 0 &&
                    bytesTotal > 0 &&
                    window.NexusTools?.renderText &&
                    window.NexusTools?.formatBytes
                ) {
                    const saved = window.NexusTools.formatBytes(bytesDone);
                    const total = window.NexusTools.formatBytes(bytesTotal);
                    setWhiteBgError(
                        tf(
                            'passportWhiteBgSavedError',
                            { saved, total },
                            `Couldn't make the background white. Saved ${saved} of ${total} on this device. Try again to continue.`
                        )
                    );
                    const errEl = document.getElementById('passport-white-bg-error');
                    if (errEl) {
                        window.NexusTools.renderText(
                            errEl,
                            'passportWhiteBgSavedError',
                            { saved, total, ltr: { saved: true, total: true } },
                            `Couldn't make the background white. Saved ${saved} of ${total} on this device. Try again to continue.`
                        );
                    }
                } else {
                    setWhiteBgError(
                        isNetwork
                            ? tf(
                                  'passportWhiteBgError',
                                  null,
                                  "Couldn't make the background white. Check your connection and try again."
                              )
                            : tf('passportBgFail', null, "Couldn't make the background white.")
                    );
                }
            }
            setBgProgress(false);
            state.whiteBgBusy = false;
            syncExportPrintBusy();
            if (!state.userAdjustedFraming) {
                await autoFrameFromFace();
                if (gen !== state.whiteBgGen) return;
            }
            renderPreview();
            onFramingChanged();
        } finally {
            if (gen === state.whiteBgGen) {
                state.whiteBgBusy = false;
                syncExportPrintBusy();
            }
        }
    }

    async function onPhotoSelected(file, opts = {}) {
        if (!file) return;
        if (!state.presetId || !PRESET_CONFIG[state.presetId]) {
            selectPreset(readPreferredPresetId(), { force: true, silent: true });
        }

        clearBitmap();
        state.objectUrl = URL.createObjectURL(file);
        try {
            state.sourceBitmap = await decodeBitmap(file);
            state.bitmap = state.sourceBitmap;
        } catch (err) {
            clearBitmap();
            const msg = tf(
                'passportDecodeFailed',
                null,
                'This photo could not be decoded. Try a JPEG or PNG export from your camera roll.'
            );
            setStatus(msg);
            window.NexusTools?.toast?.(msg, 'error');
            if (!isDecodeError(err)) {
                window.NexusSentry?.captureException?.(err, { tool: 'passport-studio', action: 'decode' });
            }
            return;
        }

        const preset = getPreset();
        const wantWhite =
            opts.whiteBackground != null
                ? !!opts.whiteBackground
                : !!(preset && preset.whiteBgDefault);
        state.whiteBackground = wantWhite && !!(preset && preset.portrait);
        syncWhiteBgUI();

        resetTransform();
        showEditor(true);
        setStatus(
            tf(
                'passportStatusLoaded',
                { name: file.name },
                `${file.name} loaded — drag to position it, then download.`
            )
        );
        renderPreview();

        const cachedModel = await verifyBgModelCached();
        if (cachedModel) {
            // Model already on this device: preload silently and run white background if requested.
            if (state.whiteBackground) {
                if (opts.runPrecheck) {
                    await applyWhiteBackground(true);
                } else {
                    applyWhiteBackground(true).catch((err) =>
                        console.warn('[passport-studio] white bg:', err)
                    );
                    await autoFrameFromFace();
                    renderPreview();
                }
            } else {
                window.NexusTools?.ensureBgModel?.().catch(() => {});
                await autoFrameFromFace();
                renderPreview();
            }
        } else {
            // Model not cached: ask for consent as soon as a portrait photo is loaded, never auto-download.
            showBgConsent(!!(preset && preset.portrait));
            await autoFrameFromFace();
            renderPreview();
        }

        if (opts.openPrintPanel) setPrintPanelOpen(true);

        if (opts.runPrecheck) {
            await refreshVerdict();
        } else {
            scheduleVerdict();
        }
    }

    function setDropZoneLocked(_locked) {
        // Upload is never locked — always keep the drop zone interactive.
        if (!els.dropZone) return;
        els.dropZone.classList.remove('passport-drop-zone--locked');
        const hint = document.getElementById('passport-drop-locked-hint');
        if (hint) hint.classList.add('is-hidden');
        els.dropZone.setAttribute('tabindex', '0');
        els.dropZone.setAttribute(
            'aria-label',
            tf('passportAriaReady', null, 'Upload passport portrait')
        );
    }

    function syncPassportPresetButtons() {
        const val = els.presetSelect?.value || '';
        document.querySelectorAll('[data-passport-preset]').forEach((btn) => {
            btn.classList.toggle('is-active', btn.dataset.passportPreset === val);
        });
    }

    function onPresetChange(opts = {}) {
        state.presetId = els.presetSelect?.value || '';
        updatePassportWarnings();
        syncPassportPresetButtons();
        const preset = getPreset();
        applyAspectUI(preset);

        if (preset && preset.portrait) {
            // With a photo loaded, keep the user's white-background choice (it matches the pixels on screen).
            state.whiteBackground =
                opts.whiteBackground != null
                    ? !!opts.whiteBackground
                    : state.sourceBitmap
                      ? state.whiteBackground
                      : !!preset.whiteBgDefault;
        } else {
            state.whiteBackground = false;
        }
        syncWhiteBgUI();
        syncPhotoForUI();
        setDropZoneLocked(false);
        if (state.presetId) persistPreferredPresetId(state.presetId);

        if (state.presetId && !opts.silent) {
            const labels = {
                'india-passport-seva': tf('passportPresetToastIndiaSeva', null, 'India Passport Seva'),
                'india-oci-vfs': tf('passportPresetToastIndiaOci', null, 'India OCI / VFS'),
                'uae-emirates': tf('passportPresetToastUae', null, 'UAE Emirates ID'),
                'saudi-iqama': tf('passportPresetToastSaudiIqama', null, 'Saudi iqama (Absher)'),
            };
            window.NexusTools?.toast?.(
                tf(
                    'passportPresetToastReady',
                    { preset: labels[state.presetId] || 'Preset' },
                    `${labels[state.presetId] || 'Preset'} ready — upload your portrait.`
                ),
                'info'
            );
        }

        if (state.presetId === 'india-passport-seva' && preset) {
            const ratio = preset.export.w / preset.export.h;
            if (Math.abs(ratio - 7 / 9) > 0.001) {
                console.warn('Passport Seva aspect validation failed');
            }
        }

        state.croppedPortrait = null;
        resetTransform();
        if (state.bitmap) {
            autoFrameFromFace().then(() => {
                renderPreview();
                onFramingChanged();
            });
        }
        window.__NEXUS_SYNC_UAE_BUTTONS?.();
        syncPhotoForUI();
    }

    function selectPreset(presetId, opts = {}) {
        if (!els.presetSelect) return;
        if (state.presetId === presetId && !opts.force) return;
        els.presetSelect.value = presetId;
        onPresetChange(opts);
    }

    function clearPreset(opts = {}) {
        // Never leave the studio without a preset — restore Emirates ID default.
        selectPreset(DEFAULT_PRESET_ID, { force: true, silent: opts.silent ?? true });
    }

    function getActivePresetId() {
        return state.presetId || '';
    }

    function onPanStart(clientX, clientY) {
        if (!state.bitmap) return;
        state.dragging = true;
        state.dragStart = { x: clientX, y: clientY, panX: state.panX, panY: state.panY };
        els.previewWrap?.classList.add('is-dragging');
    }

    function onPanMove(clientX, clientY) {
        if (!state.dragging || !state.dragStart) return;
        const scale =
            (els.previewWrap?.getBoundingClientRect().width || 1) / (getPreset()?.export.w || 630);
        state.panX = state.dragStart.panX + (clientX - state.dragStart.x) / scale;
        state.panY = state.dragStart.panY + (clientY - state.dragStart.y) / scale;
        const preset = getPreset();
        if (preset) applyClampToState(preset.export.w, preset.export.h);
        state.croppedPortrait = null;
        renderPreview();
    }

    function onPanEnd() {
        const wasDragging = state.dragging;
        state.dragging = false;
        state.dragStart = null;
        els.previewWrap?.classList.remove('is-dragging');
        if (wasDragging) {
            state.userAdjustedFraming = true;
            onFramingChanged();
        }
    }

    /** Set zoom from the slider / ± buttons, clamp, redraw, re-check. */
    function setZoom(value) {
        state.userAdjustedFraming = true;
        const min = parseFloat(els.zoom?.min) || 1;
        const max = parseFloat(els.zoom?.max) || 3;
        state.zoom = Math.min(max, Math.max(min, Number(value) || 1));
        const preset = getPreset();
        if (preset) applyClampToState(preset.export.w, preset.export.h);
        renderPreview();
        onFramingChanged();
    }

    async function autoFitAgain() {
        if (!state.bitmap) return;
        state.userAdjustedFraming = true;
        if (els.autofitBtn) els.autofitBtn.disabled = true;
        try {
            await autoFrameFromFace();
            renderPreview();
            onFramingChanged();
        } finally {
            updateZoomButtons();
        }
    }

    /** "Photo for" rows: build them if the markup is empty, fill spec lines, keep selection in sync. */
    function renderPhotoForRows() {
        const group = document.getElementById('passport-photo-for');
        if (!group) return;
        if (!group.querySelector('input[type="radio"]')) {
            PHOTO_FOR.forEach((entry) => {
                const label = document.createElement('label');
                // Own class (same look as .compress-for-row): app.js rewrites .compress-for-row selection globally.
                label.className = 'passport-for-row';
                const input = document.createElement('input');
                input.type = 'radio';
                input.name = 'passport-photo-for';
                input.value = entry.id;
                const text = document.createElement('span');
                text.className = 'passport-for-row__text';
                const name = document.createElement('span');
                name.className = 'passport-for-row__name';
                name.textContent = tf(entry.nameKey, null, entry.nameFallback);
                const spec = document.createElement('span');
                spec.className = 'passport-for-row__spec num';
                text.append(name, spec);
                label.append(input, text);
                group.appendChild(label);
            });
        }
        group.setAttribute('role', 'radiogroup');
        group.classList.add('passport-for-list');
        group.querySelectorAll('input[type="radio"]').forEach((input) => {
            const spec = input.closest('label')?.querySelector('.passport-for-row__spec, .compress-for-row__spec');
            if (!spec) return;
            const preset = PRESET_CONFIG[input.value];
            if (!preset) {
                spec.textContent = '';
                return;
            }
            const entry = PHOTO_FOR.find((p) => p.id === input.value);
            const dims = entry?.dims || `${preset.export.w} × ${preset.export.h} px`;
            if (!preset.export.maxBytes) {
                window.NexusTools.renderText(
                    spec,
                    'passportSpecLineNoKb',
                    { dims, ltr: { dims: true } },
                    `${dims} · JPEG`
                );
            } else {
                const kb = Math.round(preset.export.maxBytes / 1024);
                window.NexusTools.renderText(
                    spec,
                    'passportSpecLine',
                    { dims, kb, ltr: { dims: true, kb: true } },
                    `${dims} · JPEG · under ${kb} KB`
                );
            }
        });
        syncPhotoForUI();
    }

    function syncPhotoForUI() {
        document.querySelectorAll('#passport-photo-for input[type="radio"]').forEach((input) => {
            const on = input.value === state.presetId;
            input.checked = on;
            input.closest('label')?.classList.toggle('is-selected', on);
        });
    }

    /** Adds consent / result / retry nodes next to the white background switch if the markup lacks them. */
    function ensureBgDom() {
        const toggle = document.getElementById('passport-white-bg');
        if (!toggle) return;
        const anchor =
            document.getElementById('passport-white-bg-row') ||
            toggle.closest('.switch-row') ||
            toggle.parentElement;
        if (!anchor) return;
        let last = anchor;
        const add = (el) => {
            last.after(el);
            last = el;
        };
        if (!document.getElementById('passport-bg-result')) {
            const p = document.createElement('p');
            p.id = 'passport-bg-result';
            p.className = 'passport-bg-result is-hidden';
            p.setAttribute('role', 'status');
            add(p);
        }
        if (!document.getElementById('passport-bg-retry-btn')) {
            const b = document.createElement('button');
            b.type = 'button';
            b.id = 'passport-bg-retry-btn';
            b.className = 'btn-secondary passport-bg-retry is-hidden';
            b.textContent = tf('passportBgTryAgain', null, 'Try again');
            add(b);
        }
        if (!document.getElementById('passport-bg-consent')) {
            const box = document.createElement('div');
            box.id = 'passport-bg-consent';
            box.className = 'passport-bg-consent is-hidden';
            box.setAttribute('role', 'group');
            const p = document.createElement('p');
            p.className = 'field-hint';
            p.textContent = tf(
                'passportBgConsent',
                null,
                'Making the background white needs a one-time download of an AI model (about 55 MB). It stays on this device afterwards.'
            );
            const b = document.createElement('button');
            b.type = 'button';
            b.id = 'passport-bg-download-btn';
            b.className = 'btn-primary btn-block';
            b.textContent = tf('passportBgDownloadBtn', null, 'Download and make it white');
            box.append(p, b);
            add(box);
        }
    }

    function formatSavedStatus(blob, meta) {
        const kb = Math.round(blob.size / 1024);
        const format = blob.type === 'image/jpeg' ? 'JPEG' : blob.type === 'image/png' ? 'PNG' : 'image';
        const w = meta?.w || getPreset()?.export.w || 0;
        const h = meta?.h || getPreset()?.export.h || 0;
        return tf(
            'passportStatusExportSaved',
            { kb, format, w, h },
            `Saved: ${kb} KB ${format}, ${w} × ${h} px`
        );
    }

    function bindPassportStudio() {
        els.presetSelect = document.getElementById('passport-preset-select');
        els.warnings = document.getElementById('passport-warnings');
        els.input = document.getElementById('passport-photo-input');
        els.status = document.getElementById('passport-studio-status');
        els.dropZone = document.getElementById('passport-drop-zone');
        els.editor = document.getElementById('passport-editor');
        els.previewStage = document.getElementById('passport-preview-stage');
        els.previewWrap = document.getElementById('passport-preview-wrap');
        els.previewCanvas = document.getElementById('passport-preview-canvas');
        els.biometricOverlay = document.getElementById('passport-biometric-overlay');
        els.zoom = document.getElementById('passport-zoom');
        els.exportBtn = document.getElementById('passport-export-digital');
        els.printBtn = document.getElementById('passport-print-sheet');
        els.printSheetBtn = document.getElementById('passport-print-window');
        els.clearBtn = document.getElementById('passport-clear-photo');
        els.replaceInput = document.getElementById('passport-photo-replace');
        els.zoomMinus = document.getElementById('passport-zoom-minus');
        els.zoomPlus = document.getElementById('passport-zoom-plus');
        els.autofitBtn = document.getElementById('passport-autofit-btn');
        els.changeLink = document.getElementById('passport-change-link');

        setDropZoneLocked(false);
        ensureBgDom();
        syncWhiteBgUI();

        els.presetSelect?.addEventListener('change', onPresetChange);

        // "Photo for" radiogroup (portrait presets only) drives the hidden preset select.
        renderPhotoForRows();
        document.getElementById('passport-photo-for')?.addEventListener('change', (e) => {
            const input = e.target instanceof Element ? e.target.closest('input[type="radio"]') : null;
            if (input?.checked) selectPreset(input.value, { force: true, silent: true });
        });
        const toCompressor = document.getElementById('passport-to-compressor');
        if (toCompressor) {
            const isAr = (window.__NEXUS_LOCALE || document.documentElement.getAttribute('lang') || 'en')
                .toLowerCase()
                .startsWith('ar');
            toCompressor.setAttribute('href', isAr ? '/ar/' : '/');
        }
        // URL ?preset=saudi-iqama wins; else last-used; else Emirates ID / ICA.
        let urlPreset = '';
        try {
            urlPreset = new URLSearchParams(location.search).get('preset') || '';
        } catch {
            /* ignore */
        }
        const initialPreset =
            (urlPreset && PRESET_CONFIG[urlPreset] && urlPreset) ||
            (els.presetSelect?.value && PRESET_CONFIG[els.presetSelect.value]
                ? els.presetSelect.value
                : readPreferredPresetId());
        if (els.presetSelect && PRESET_CONFIG[initialPreset]) {
            els.presetSelect.value = initialPreset;
            onPresetChange({ silent: true });
        }
        updateHeadPct();
        updateDownloadButton(null, null);

        document.querySelectorAll('[data-passport-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!els.presetSelect) return;
                const val = btn.dataset.passportPreset;
                if (els.presetSelect.value === val) return;
                els.presetSelect.value = val;
                els.presetSelect.dispatchEvent(new Event('change'));
            });
        });

        els.input?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) onPhotoSelected(file);
            e.target.value = '';
        });

        els.replaceInput?.addEventListener('change', (e) => {
            const file = e.target.files?.[0];
            if (file) onPhotoSelected(file);
            e.target.value = '';
        });

        els.clearBtn?.addEventListener('click', clearPassportPhoto);

        window.NexusTools?.bindDropZone?.(els.dropZone, els.input, (files) => {
            const file = [...files].find((f) => /^image\/(jpeg|png|webp)$/i.test(f.type));
            if (file) onPhotoSelected(file);
            else if (files.length)
                setStatus(
                    tf('passportStatusDropFormat', null, 'Drop a JPEG, PNG, or WebP portrait photo.')
                );
        });

        els.zoom?.addEventListener('input', (e) => {
            setZoom(parseFloat(e.target.value) || 1);
        });
        els.zoomMinus?.addEventListener('click', () => setZoom(state.zoom - ZOOM_STEP));
        els.zoomPlus?.addEventListener('click', () => setZoom(state.zoom + ZOOM_STEP));
        els.zoomMinus?.setAttribute(
            'aria-label',
            els.zoomMinus.getAttribute('aria-label') || tf('passportHeadSmallerAria', null, 'Make head smaller')
        );
        els.zoomPlus?.setAttribute(
            'aria-label',
            els.zoomPlus.getAttribute('aria-label') || tf('passportHeadLargerAria', null, 'Make head larger')
        );
        els.autofitBtn?.addEventListener('click', () => {
            autoFitAgain().catch(() => {});
        });

        // "Use a different photo": a button/link opens the file picker; a label wrapping an input just works.
        if (els.changeLink) {
            const innerInput = els.changeLink.querySelector('input[type="file"]');
            if (innerInput) {
                innerInput.addEventListener('change', (e) => {
                    const file = e.target.files?.[0];
                    if (file) onPhotoSelected(file);
                    e.target.value = '';
                });
            } else if (els.changeLink.tagName !== 'LABEL') {
                els.changeLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    (els.replaceInput || els.input)?.click();
                });
            }
        }

        if (window.__NEXUS_ACTIVE_TOOL === 'passport-studio') {
            verifyBgModelCached()
                .then((cached) => {
                    if (cached) return window.NexusTools?.ensureBgModel?.();
                })
                .catch(() => {});
        }
        document.addEventListener('nexus:tool-change', (e) => {
            if (e.detail?.tool === 'passport-studio') {
                verifyBgModelCached()
                    .then((cached) => {
                        if (cached) return window.NexusTools?.ensureBgModel?.();
                    })
                    .catch(() => {});
            }
        });

        const whiteSwitch = document.getElementById('passport-white-bg');
        whiteSwitch?.addEventListener('change', (e) => {
            e.target.setAttribute('aria-checked', String(!!e.target.checked));
            applyWhiteBackground(!!e.target.checked).catch(() => {});
        });
        document.getElementById('passport-bg-download-btn')?.addEventListener('click', () => {
            applyWhiteBackground(true, { consented: true }).catch(() => {});
        });
        document.getElementById('passport-bg-retry-btn')?.addEventListener('click', () => {
            applyWhiteBackground(true, { consented: true }).catch(() => {});
        });
        document.getElementById('passport-bg-continue-btn')?.addEventListener('click', () => {
            applyWhiteBackground(false).catch(() => {});
        });

        // Print / save sheet: inline panel under the verdict card.
        document.getElementById('passport-print-toggle')?.addEventListener('click', () => {
            const open = document.getElementById('passport-print-panel')?.classList.contains('is-hidden');
            setPrintPanelOpen(!!open);
        });
        document.querySelectorAll('input[name="passport-print-layout"]').forEach((input) => {
            input.addEventListener('change', syncPrintLayoutUI);
        });
        syncPrintLayoutUI();
        const cropMarks = document.getElementById('passport-crop-marks');
        cropMarks?.setAttribute('role', 'switch');
        cropMarks?.addEventListener('change', (e) => {
            e.target.setAttribute('aria-checked', String(!!e.target.checked));
        });

        els.previewWrap?.addEventListener('mousedown', (e) => {
            e.preventDefault();
            onPanStart(e.clientX, e.clientY);
        });
        window.addEventListener('mousemove', (e) => onPanMove(e.clientX, e.clientY));
        window.addEventListener('mouseup', onPanEnd);

        els.previewWrap?.addEventListener(
            'touchstart',
            (e) => {
                const t = e.touches[0];
                if (t) onPanStart(t.clientX, t.clientY);
            },
            { passive: true }
        );
        els.previewWrap?.addEventListener(
            'touchmove',
            (e) => {
                if (!state.dragging) return;
                e.preventDefault();
                const t = e.touches[0];
                if (t) onPanMove(t.clientX, t.clientY);
            },
            { passive: false }
        );
        els.previewWrap?.addEventListener('touchend', onPanEnd);

        window.addEventListener('resize', () => {
            if (state.bitmap) renderPreview();
        });

        async function doDigitalExport() {
            if (state.whiteBgBusy) return;
            els.exportBtn.disabled = true;
            try {
                // The verdict card already lists any problems, so "Download anyway" must not block.
                const blob = await refreshCroppedPortrait({ allowOversize: true });
                if (!blob || state.whiteBgBusy) return;
                const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
                downloadBlob(blob, `passport-digital-${state.presetId}.${ext}`, 'passport-studio');
                setStatus(formatSavedStatus(blob, state.lastExportMeta));
            } catch (err) {
                setStatus(err.message || 'Export failed.');
                window.NexusSentry?.captureException?.(err, { tool: 'passport-studio', action: 'export' });
            } finally {
                syncExportPrintBusy();
            }
        }

        async function doPrintSheet() {
            if (state.whiteBgBusy) return;
            els.printBtn.disabled = true;
            try {
                await generatePrintSheet();
            } catch (err) {
                setStatus(err.message || 'Print sheet failed.');
                window.NexusSentry?.captureException?.(err, {
                    tool: 'passport-studio',
                    action: 'print-sheet',
                });
            } finally {
                syncExportPrintBusy();
            }
        }

        async function doPrintWindow() {
            if (state.whiteBgBusy) return;
            els.printSheetBtn.disabled = true;
            try {
                await printPhotoSheet();
            } catch (err) {
                const msg = isPrintUnsupportedError(err)
                    ? tf(
                          'passportPrintUnavailable',
                          null,
                          'Printing isn’t available in this browser. Download the sheet instead, then print from Photos or Files.'
                      )
                    : err.message || 'Print sheet failed.';
                setStatus(msg);
                if (isPrintUnsupportedError(err)) {
                    window.NexusTools?.toast?.(msg, 'warn');
                } else {
                    window.NexusSentry?.captureException?.(err, {
                        tool: 'passport-studio',
                        action: 'print-window',
                    });
                }
            } finally {
                syncExportPrintBusy();
            }
        }

        els.exportBtn?.addEventListener('click', async () => {
            if (state.whiteBgBusy) return;
            if (state.whiteBackground && state.whiteBgFailed) {
                showExportWhiteWarn('export');
                return;
            }
            await doDigitalExport();
        });

        els.printBtn?.addEventListener('click', async () => {
            if (state.whiteBgBusy) return;
            if (state.whiteBackground && state.whiteBgFailed) {
                showExportWhiteWarn('print-sheet');
                return;
            }
            await doPrintSheet();
        });

        els.printSheetBtn?.addEventListener('click', async () => {
            if (state.whiteBgBusy) return;
            if (state.whiteBackground && state.whiteBgFailed) {
                showExportWhiteWarn('print-window');
                return;
            }
            await doPrintWindow();
        });

        document.getElementById('passport-export-warn-retry')?.addEventListener('click', () => {
            showExportWhiteWarn(null);
            applyWhiteBackground(true);
        });

        document.getElementById('passport-export-warn-anyway')?.addEventListener('click', async () => {
            const action = pendingFailedAction;
            showExportWhiteWarn(null);
            if (action === 'print-sheet') await doPrintSheet();
            else if (action === 'print-window') await doPrintWindow();
            else await doDigitalExport();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindPassportStudio);
    } else {
        bindPassportStudio();
    }

    async function loadPhoto(file, presetId = 'uae-emirates', opts = {}) {
        if (!file) return;
        selectPreset(presetId, {
            force: true,
            silent: true,
            whiteBackground: opts.whiteBackground,
        });
        await onPhotoSelected(file, {
            whiteBackground: opts.whiteBackground,
            runPrecheck: opts.runPrecheck !== false,
            openPrintPanel: !!opts.openPrintPanel,
        });
    }

    window.NexusPassportStudio = {
        updatePassportWarnings,
        generatePrintSheet,
        renderDigitalExport,
        selectPreset,
        clearPreset,
        getActivePresetId,
        loadPhoto,
        openPrintPanel: () => setPrintPanelOpen(true),
        getBitmapSize: () =>
            state.bitmap ? { w: state.bitmap.width, h: state.bitmap.height } : null,
        getExportCropRect: () => {
            const preset = getPreset();
            if (!preset || !state.bitmap) return null;
            const c = applyClampToState(preset.export.w, preset.export.h);
            if (!c) return null;
            const cropW = state.bitmap.width * (preset.export.w / c.drawW);
            const cropH = state.bitmap.height * (preset.export.h / c.drawH);
            return { w: cropW, h: cropH, destW: preset.export.w, destH: preset.export.h };
        },
    };
})();
