(function () {
    'use strict';

    const { toast, downloadBlob, bindDropZone, runWhenReady } = window.NexusTools;

    const ACCEPTED = /^image\/(jpeg|png|webp)$/i;
    const ACCEPTED_EXT = /\.(jpe?g|png|webp)$/i;

    let sourceFile = null;
    let sourceUrl = null;
    let nobgBlob = null;
    let previewUrl = null;
    let compareCleanup = null;
    let processing = false;
    let bgReplaceImage = null;
    let bgReplaceImageUrl = null;
    /** Image waiting for the user's OK to download the ~55 MB model (or to retry after a load error). */
    let pendingFile = null;

    function tf(key, vars, fallback) {
        const s = window.__NEXUS_TF ? window.__NEXUS_TF(key, vars) : '';
        return s || fallback || key;
    }

    function supportsWasm() {
        try {
            return typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
        } catch {
            return false;
        }
    }

    function isAccepted(file) {
        const isHeic =
            file &&
            (file.type === 'image/heic' ||
                file.type === 'image/heif' ||
                /\.(heic|heif)$/i.test(file.name || ''));
        return ACCEPTED.test(file.type) || ACCEPTED_EXT.test(file.name || '') || isHeic;
    }

    function releaseUrl(url) {
        if (url) URL.revokeObjectURL(url);
    }

    function baseName(file) {
        return (file?.name || 'image').replace(/\.[^.]+$/, '');
    }

    async function canvasToBlob(canvas, type) {
        if (canvas.convertToBlob) {
            return canvas.convertToBlob({ type, quality: 1 });
        }
        return new Promise((resolve, reject) => {
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type);
        });
    }

    function setModelStep(step) {
        [1, 2, 3].forEach((n) => {
            const el = document.getElementById(`rbg-step-${n}`);
            if (!el) return;
            el.classList.remove('is-active', 'is-done');
            if (n < step) el.classList.add('is-done');
            else if (n === step) el.classList.add('is-active');
        });
    }

    function setModelUi(state, opts = {}) {
        const wrap = document.getElementById('rbg-model-progress');
        const err = document.getElementById('rbg-model-error');
        if (state === 'loading') {
            wrap?.classList.remove('is-hidden');
            err?.classList.add('is-hidden');
            if (opts.pct != null) {
                const bar = document.getElementById('rbg-model-bar');
                if (bar) bar.style.width = `${Math.round(opts.pct)}%`;
            }
        } else if (state === 'ready' || state === 'idle') {
            wrap?.classList.add('is-hidden');
            err?.classList.add('is-hidden');
        } else if (state === 'error') {
            wrap?.classList.add('is-hidden');
            err?.classList.remove('is-hidden');
        }
    }

    function isModelCached() {
        return !!window.NexusTools?.isBgModelCached?.();
    }

    async function verifyModelCached() {
        if (window.NexusTools?.verifyBgModelCached) {
            return !!(await window.NexusTools.verifyBgModelCached());
        }
        return isModelCached();
    }

    function showConsent(show) {
        document.getElementById('rbg-model-consent')?.classList.toggle('is-hidden', !show);
        if (show) document.getElementById('rbg-consent-download-btn')?.focus();
    }

    async function ensureModel() {
        if (!supportsWasm()) {
            document.getElementById('rbg-wasm-warn')?.classList.remove('is-hidden');
            return false;
        }

        setModelStep(1);
        setModelUi('loading', { pct: 0 });

        let ok = false;
        let lastErr = null;
        try {
            ok = await window.NexusTools.ensureBgModel({
                onProgress: (p) => {
                    if (p.phase === 'lib') setModelStep(1);
                    if (p.phase === 'assets' || p.phase === 'download') setModelStep(2);
                    if (p.phase === 'ready') setModelStep(3);
                    if (p.pct != null) setModelUi('loading', { pct: p.pct });
                },
            });
        } catch (err) {
            ok = false;
            lastErr = err;
            if (err?.sentryContext) {
                window.NexusSentry?.captureException?.(err, {
                    tool: 'remove-bg',
                    action: 'model-download',
                    ...err.sentryContext,
                });
            }
        }

        if (ok) {
            setModelStep(3);
            setModelUi('ready');
            return true;
        }
        setModelUi('error');
        const dlState = window.NexusTools?.getBgModelDownloadState?.() || {};
        const bytesDone = lastErr?.bytesDone ?? dlState.bytesDone ?? 0;
        const bytesTotal = lastErr?.bytesTotal ?? dlState.bytesTotal ?? 0;
        const errP = document.querySelector('#rbg-model-error p');
        if (
            bytesDone > 0 &&
            bytesTotal > 0 &&
            window.NexusTools?.formatBytes &&
            window.NexusTools?.renderText
        ) {
            const saved = window.NexusTools.formatBytes(bytesDone);
            const total = window.NexusTools.formatBytes(bytesTotal);
            if (errP) {
                window.NexusTools.renderText(
                    errP,
                    'rbgModelSavedError',
                    { saved, total, ltr: { saved: true, total: true } },
                    `Could not load AI model. Saved ${saved} of ${total} on this device. Try again to continue.`
                );
            }
            toast(
                tf(
                    'rbgModelSavedError',
                    { saved, total },
                    `Could not load AI model. Saved ${saved} of ${total} on this device. Try again to continue.`
                ),
                'error'
            );
        } else {
            if (errP) {
                errP.textContent = tf(
                    'rbgModelError',
                    null,
                    'Could not load AI model. Check your connection and try again.'
                );
            }
            toast(
                tf(
                    'rbgModelError',
                    null,
                    'Could not load AI model. Check your connection and try again.'
                ),
                'error'
            );
        }
        return false;
    }

    async function applyFeather(blob, featherPx) {
        return window.NexusTools.applyAlphaFeather(blob, featherPx);
    }

    function getBgMode() {
        return document.querySelector('input[name="rbg-bg-mode"]:checked')?.value || 'transparent';
    }

    function getBgColor() {
        if (getBgMode() === 'white') return '#ffffff';
        return document.getElementById('rbg-bg-custom-color')?.value || '#ffffff';
    }

    function syncBgExtras() {
        const mode = getBgMode();
        document.getElementById('rbg-bg-color-row')?.classList.toggle('is-hidden', mode !== 'color');
        document.getElementById('rbg-bg-image-row')?.classList.toggle('is-hidden', mode !== 'image');
    }

    async function composePreview(fromBlob) {
        const mode = getBgMode();
        const bmp = await createImageBitmap(fromBlob);
        const w = bmp.width;
        const h = bmp.height;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');

        if (mode === 'color' || mode === 'white') {
            ctx.fillStyle = getBgColor();
            ctx.fillRect(0, 0, w, h);
        } else if (mode === 'image' && bgReplaceImage) {
            const bgBmp = await createImageBitmap(bgReplaceImage);
            const scale = Math.max(w / bgBmp.width, h / bgBmp.height);
            const sw = bgBmp.width * scale;
            const sh = bgBmp.height * scale;
            ctx.drawImage(bgBmp, (w - sw) / 2, (h - sh) / 2, sw, sh);
            bgBmp.close();
        }

        ctx.drawImage(bmp, 0, 0);
        bmp.close();

        if (mode === 'transparent') {
            return fromBlob;
        }
        return canvasToBlob(canvas, 'image/png');
    }

    async function rebuildPreview() {
        if (!nobgBlob || !sourceUrl) return;
        const feather = parseInt(document.getElementById('rbg-feather')?.value, 10) || 0;
        let processed = await applyFeather(nobgBlob, feather);
        const composed = await composePreview(processed);
        releaseUrl(previewUrl);
        previewUrl = URL.createObjectURL(composed);

        const base = document.getElementById('rbg-compare-base');
        const top = document.getElementById('rbg-compare-top');
        const compare = document.getElementById('rbg-compare');
        const overlay = document.getElementById('rbg-compare-overlay');
        const handle = document.getElementById('rbg-compare-handle');
        if (base && top) {
            base.src = previewUrl;
            top.src = sourceUrl;
            compare?.classList.remove('is-hidden');
            if (compareCleanup) compareCleanup();
            compareCleanup = window.NexusCompareSlider?.setup?.(compare, overlay, handle, top);
        }
    }

    /** Re-render the preview after an option change; failures are logged, never thrown into event handlers. */
    function refreshPreview() {
        return rebuildPreview().catch((err) => {
            console.error('[remove-bg] preview failed:', err);
        });
    }

    function setProcessing(active, status, pct) {
        const wrap = document.getElementById('rbg-processing');
        const statusEl = document.getElementById('rbg-status');
        const bar = document.getElementById('rbg-progress-bar');
        wrap?.classList.toggle('is-hidden', !active);
        if (statusEl && status) statusEl.textContent = status;
        if (bar && pct != null) bar.style.width = `${Math.round(pct)}%`;
    }

    function showResults() {
        document.getElementById('rbg-drop-zone')?.classList.add('is-hidden');
        showConsent(false);
        document.getElementById('rbg-results')?.classList.remove('is-hidden');
        document.getElementById('rbg-download-btn').disabled = false;
        document.getElementById('rbg-reset-btn')?.classList.remove('is-hidden');
    }

    function clearBgImageName() {
        const imageName = document.getElementById('rbg-bg-image-name');
        if (imageName) {
            imageName.textContent = '';
            imageName.classList.add('is-hidden');
        }
    }

    function resetAll() {
        if (processing) {
            window.NexusTools?.cancelBackgroundRemoval?.();
        }
        processing = false;
        pendingFile = null;
        releaseUrl(sourceUrl);
        releaseUrl(previewUrl);
        releaseUrl(bgReplaceImageUrl);
        sourceUrl = null;
        previewUrl = null;
        bgReplaceImageUrl = null;
        sourceFile = null;
        nobgBlob = null;
        bgReplaceImage = null;
        if (compareCleanup) compareCleanup();
        compareCleanup = null;

        clearBgImageName();
        setModelUi('idle');
        showConsent(false);
        document.getElementById('rbg-drop-zone')?.classList.remove('is-hidden');
        document.getElementById('rbg-results')?.classList.add('is-hidden');
        document.getElementById('rbg-processing')?.classList.add('is-hidden');
        document.getElementById('rbg-download-btn').disabled = true;
        document.getElementById('rbg-reset-btn')?.classList.add('is-hidden');
        document.getElementById('rbg-compare')?.classList.add('is-hidden');
    }

    /**
     * @param {File} file
     * @param {{ consented?: boolean }} [opts] — consented: the user pressed "Download and remove background"
     * (or Retry), so the ~55 MB model may be fetched even if it is not cached yet.
     */
    async function processFile(file, opts = {}) {
        if (processing) return;
        const isHeic =
            file &&
            (file.type === 'image/heic' ||
                file.type === 'image/heif' ||
                /\.(heic|heif)$/i.test(file.name || ''));
        if (isHeic) {
            try {
                toast(tf('heicConverting', null, 'Converting HEIC photo…'), 'info');
                file = await window.NexusTools.convertHeicToJpegFile(file);
            } catch (err) {
                toast(tf('heicConvertFailed', null, 'HEIC conversion failed.'), 'error');
                return;
            }
        }
        if (!isAccepted(file)) {
            toast(tf('rbgNeedImage', null, 'Please use a JPEG, PNG, or WebP image.'), 'warn');
            return;
        }

        // Never pull the ~55 MB model without the user's say-so.
        if (!opts.consented && !(await verifyModelCached())) {
            pendingFile = file;
            setModelUi('idle');
            document.getElementById('rbg-drop-zone')?.classList.add('is-hidden');
            document.getElementById('rbg-results')?.classList.add('is-hidden');
            document.getElementById('rbg-processing')?.classList.add('is-hidden');
            showConsent(true);
            return;
        }

        pendingFile = null;
        showConsent(false);
        setModelUi('idle');
        processing = true;
        releaseUrl(sourceUrl);
        releaseUrl(previewUrl);
        releaseUrl(bgReplaceImageUrl);
        sourceUrl = null;
        previewUrl = null;
        bgReplaceImageUrl = null;
        sourceFile = null;
        nobgBlob = null;
        bgReplaceImage = null;
        clearBgImageName();
        if (compareCleanup) compareCleanup();
        compareCleanup = null;
        document.getElementById('rbg-results')?.classList.add('is-hidden');
        document.getElementById('rbg-compare')?.classList.add('is-hidden');
        document.getElementById('rbg-download-btn').disabled = true;
        document.getElementById('rbg-reset-btn')?.classList.add('is-hidden');

        sourceFile = file;
        sourceUrl = URL.createObjectURL(file);
        document.getElementById('rbg-drop-zone')?.classList.add('is-hidden');

        setProcessing(true, tf('rbgLoadingModel', null, 'Loading AI model…'), 5);
        const ok = await ensureModel();
        if (!ok) {
            // Keep the file so Retry can pick up where we left off; let the user choose another image too.
            const keep = file;
            resetAll();
            pendingFile = keep;
            setModelUi('error');
            return;
        }

        setProcessing(true, tf('rbgRemoving', null, 'Removing background…'), 15);
        try {
            // Raw cutout (no feather) — feather applied on preview/download like before.
            const rawBlob = await window.NexusTools.removeBackground(file, {
                featherPx: 0,
                maxInputSide: 4096,
                onProgress: (p) => {
                    if (p.phase === 'download') {
                        const pct = 15 + (p.pct || 0) * 0.7;
                        setProcessing(true, tf('rbgLoadingModel', null, 'Loading AI model…'), pct);
                    }
                    if (p.phase === 'compute') {
                        const pct = 15 + (p.pct || 0) * 0.75;
                        setProcessing(true, tf('rbgRemoving', null, 'Removing background…'), pct);
                    }
                },
            });
            nobgBlob = rawBlob;
            setProcessing(true, tf('rbgFinishing', null, 'Finishing…'), 95);
            await rebuildPreview();
            setProcessing(false);
            showResults();
            toast(tf('rbgDone', null, 'Background removed!'), 'success');
        } catch (err) {
            if (err?.bgCancelled) return;
            console.error(err);
            toast(
                tf('rbgProcessFailed', null, 'Background removal failed. Try a smaller image.'),
                'error'
            );
            resetAll();
        } finally {
            processing = false;
        }
    }

    async function downloadResult() {
        if (!nobgBlob || !sourceFile) return;
        const feather = parseInt(document.getElementById('rbg-feather')?.value, 10) || 0;
        let blob = await applyFeather(nobgBlob, feather);
        const mode = getBgMode();
        if (mode !== 'transparent') {
            blob = await composePreview(blob);
        }
        downloadBlob(blob, `${baseName(sourceFile)}-nobg.png`, 'remove-bg');
    }

    function bindBgOptions() {
        document.querySelectorAll('input[name="rbg-bg-mode"]').forEach((radio) => {
            radio.addEventListener('change', () => {
                syncBgExtras();
                if (nobgBlob) refreshPreview();
            });
        });
        document.getElementById('rbg-bg-custom-color')?.addEventListener('input', () => {
            if (nobgBlob) refreshPreview();
        });
        syncBgExtras();
    }

    runWhenReady(() => {
        if (!supportsWasm()) {
            document.getElementById('rbg-wasm-warn')?.classList.remove('is-hidden');
        }

        bindDropZone(document.getElementById('rbg-drop-zone'), document.getElementById('rbg-file-input'), (files) => {
            const f = files[0];
            if (f) processFile(f);
        });

        document.getElementById('rbg-file-input')?.addEventListener('change', (e) => {
            const f = e.target.files?.[0];
            if (f) processFile(f);
            e.target.value = '';
        });

        document.getElementById('rbg-feather')?.addEventListener('input', (e) => {
            const val = document.getElementById('rbg-feather-val');
            if (val) val.textContent = `${e.target.value}px`;
            if (nobgBlob) refreshPreview();
        });

        document.getElementById('rbg-bg-image-btn')?.addEventListener('click', () => {
            document.getElementById('rbg-bg-image-input')?.click();
        });

        const moreToggle = document.getElementById('rbg-more-toggle');
        moreToggle?.addEventListener('click', () => {
            const open = moreToggle.getAttribute('aria-expanded') !== 'true';
            moreToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            document.getElementById('rbg-more-options')?.classList.toggle('is-hidden', !open);
        });

        document.getElementById('rbg-bg-image-input')?.addEventListener('change', (e) => {
            const f = e.target.files?.[0];
            if (!f || !f.type.startsWith('image/')) return;
            bgReplaceImage = f;
            releaseUrl(bgReplaceImageUrl);
            bgReplaceImageUrl = URL.createObjectURL(f);
            const imageName = document.getElementById('rbg-bg-image-name');
            if (imageName) {
                imageName.textContent = f.name;
                imageName.classList.remove('is-hidden');
            }
            if (nobgBlob) refreshPreview();
            e.target.value = '';
        });

        document.getElementById('rbg-download-btn')?.addEventListener('click', () => downloadResult());
        document.getElementById('rbg-reset-btn')?.addEventListener('click', resetAll);
        document.getElementById('rbg-model-retry')?.addEventListener('click', () => {
            const f = pendingFile;
            if (f) processFile(f, { consented: true });
        });

        document.getElementById('rbg-consent-download-btn')?.addEventListener('click', () => {
            const f = pendingFile;
            if (f) processFile(f, { consented: true });
        });
        document.getElementById('rbg-consent-cancel-btn')?.addEventListener('click', resetAll);

        bindBgOptions();
    });

    // Tab open must not start the model download (consent first) — only surface the WebAssembly warning.
    window.__NEXUS_REMOVE_BG_ACTIVATE = function () {
        if (!supportsWasm()) {
            document.getElementById('rbg-wasm-warn')?.classList.remove('is-hidden');
        }
    };
    window.__NEXUS_REMOVE_BG_LOAD_FILE = processFile;
})();
