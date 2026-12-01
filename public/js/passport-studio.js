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
    };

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

    function setWhiteBgError(msg) {
        const el = document.getElementById('passport-white-bg-error');
        if (!el) return;
        el.textContent = msg || '';
        el.classList.toggle('is-hidden', !msg);
    }

    function setBgProgress(visible, pct, label) {
        const wrap = document.getElementById('passport-bg-progress');
        const bar = document.getElementById('passport-bg-bar');
        const status = document.getElementById('passport-bg-status');
        wrap?.classList.toggle('is-hidden', !visible);
        if (bar && pct != null) bar.style.width = `${Math.round(pct)}%`;
        if (status && label) status.textContent = label;
    }

    function clearBitmap() {
        state.whiteBgGen += 1;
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
        setWhiteBgError('');
        setFrameMessage('');
        setBgProgress(false);
        clearPrecheck();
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
        if (toggle && show) {
            toggle.checked = !!state.whiteBackground;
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
        if (els.zoom) els.zoom.value = String(clamped.zoom);
        return clamped;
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
        const ctx = canvas.getContext('2d');
        drawCropToContext(ctx, state.bitmap, w, h);
        return { canvas, w, h, mime: preset.export.mime, maxBytes: preset.export.maxBytes };
    }

    async function renderDigitalExport() {
        const rendered = await renderExportCanvas();
        if (!rendered) return null;
        const { canvas, mime, maxBytes, w, h } = rendered;
        try {
            let blob = await canvasToBlob(canvas, mime, 0.92);
            if (maxBytes && blob.size > maxBytes) {
                blob = await compressCanvasToLimit(canvas, mime, maxBytes);
            }
            if (maxBytes && blob.size > maxBytes) {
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

    async function refreshCroppedPortrait() {
        const blob = await renderDigitalExport();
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
            el.classList.add('is-hidden');
        }
    }

    function renderPrecheck(result) {
        const el = document.getElementById('passport-precheck');
        if (!el) return;
        el.classList.remove('is-hidden');
        const verdictClass = result.ok ? 'passport-precheck--ok' : 'passport-precheck--fix';
        const issues = (result.issues || [])
            .map((line) => `<li>${line}</li>`)
            .join('');
        el.className = `passport-precheck ${verdictClass}`;
        el.innerHTML = `<p class="passport-precheck__verdict">${result.verdict}</p>${
            issues ? `<ul class="passport-precheck__list">${issues}</ul>` : ''
        }`;
    }

    /**
     * Pre-download checks on the rendered export canvas.
     * Background via NexusPhotoBgAnalyze; face size uses crown-to-chin share
     * (face-api box ≈ eyebrows→chin; crown ≈ top − 0.5×height). Centering /
     * size thresholds match Photo Checker where applicable.
     */
    async function runPreDownloadChecks(blob) {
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
            if (maxBytes && checkBlob.size > maxBytes) {
                issues.push(
                    tf(
                        'passportPrecheckFileSize',
                        { kb: Math.round(checkBlob.size / 1024), limit: Math.round(maxBytes / 1024) },
                        `File is ${Math.round(checkBlob.size / 1024)} KB — exceeds the ${Math.round(maxBytes / 1024)} KB limit.`
                    )
                );
            }

            const ok = issues.length === 0;
            const result = {
                ok,
                verdict: ok
                    ? tf('passportPrecheckReady', null, 'Ready to upload')
                    : tf(
                          'passportPrecheckFix',
                          { n: issues.length },
                          `${issues.length} thing${issues.length === 1 ? '' : 's'} to fix`
                      ),
                issues,
            };
            renderPrecheck(result);
            return result;
        } finally {
            releaseCanvas(canvas);
        }
    }

    async function generatePrintSheet() {
        if (!ensureExportReady()) return;
        await runPreDownloadChecks();

        const preset = getPreset();
        const portrait = state.croppedPortrait || (await refreshCroppedPortrait());
        if (!portrait) return;
        const portraitBitmap = await decodeBitmap(portrait);
        const { photoW, photoH, cols, rows } = preset.print;

        const gridW = cols * photoW;
        const gridH = rows * photoH;
        const offsetX = Math.round((SHEET_W - gridW) / 2);
        const offsetY = Math.round((SHEET_H - gridH) / 2);

        let sheet = null;
        try {
            sheet = makeExportCanvas(SHEET_W, SHEET_H);
            const ctx = sheet.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, SHEET_W, SHEET_H);

            for (let row = 0; row < rows; row++) {
                for (let col = 0; col < cols; col++) {
                    const x = offsetX + col * photoW;
                    const y = offsetY + row * photoH;
                    ctx.drawImage(portraitBitmap, x, y, photoW, photoH);
                    ctx.strokeStyle = BORDER_COLOR;
                    ctx.lineWidth = 1;
                    ctx.strokeRect(x + 0.5, y + 0.5, photoW - 1, photoH - 1);
                }
            }

            const blob = await canvasToBlob(sheet, 'image/jpeg', 0.95);
            downloadBlob(blob, `passport-print-sheet-4x6-${state.presetId}.jpg`, 'passport-studio');
            setStatus(
                tf(
                    'passportStatusPrintReady',
                    { count: cols * rows, dpi: SHEET_DPI, w: SHEET_W, h: SHEET_H },
                    `4×6 sheet ready — ${cols * rows} photos at ${SHEET_DPI} DPI (${SHEET_W}×${SHEET_H} px).`
                )
            );
        } finally {
            portraitBitmap.close();
            releaseCanvas(sheet);
        }
    }

    async function printPhotoSheet() {
        if (!ensureExportReady()) return;
        await runPreDownloadChecks();

        const preset = getPreset();
        const layoutKey = document.getElementById('passport-print-layout')?.value || '4x6-4';
        const showCropMarks = document.getElementById('passport-crop-marks')?.checked || false;
        const layout = PRINT_LAYOUTS[layoutKey] || PRINT_LAYOUTS['4x6-4'];

        const portrait = state.croppedPortrait || (await refreshCroppedPortrait());
        if (!portrait) return;
        const portraitBitmap = await decodeBitmap(portrait);
        const { photoW, photoH } = preset.print;
        const { sheetW, sheetH, cols, rows } = layout;

        let sheet = null;
        try {
            sheet = makeExportCanvas(sheetW, sheetH);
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

            const dataUrl = await new Promise((resolve) => {
                if (sheet instanceof OffscreenCanvas) {
                    sheet.convertToBlob({ type: 'image/jpeg', quality: 0.95 }).then((b) => {
                        const reader = new FileReader();
                        reader.onload = () => resolve(reader.result);
                        reader.readAsDataURL(b);
                    });
                } else {
                    resolve(sheet.toDataURL('image/jpeg', 0.95));
                }
            });

            const frame = document.getElementById('print-frame');
            if (!frame) {
                portraitBitmap.close();
                releaseCanvas(sheet);
                return;
            }

            const cropClass = showCropMarks ? ' show-crop-marks' : '';
            frame.innerHTML = `
                <div class="print-photo-sheet">
                    ${Array.from({ length: cols * rows })
                        .map(
                            () =>
                                `<div class="print-photo-cell${cropClass}">
                            <img src="${dataUrl}" style="width:${(photoW / SHEET_DPI) * 96}px;height:${(photoH / SHEET_DPI) * 96}px" alt="Passport photo">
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
        } finally {
            portraitBitmap.close();
            releaseCanvas(sheet);
        }
    }

    function clearPassportPhoto() {
        clearBitmap();
        resetTransform();
        releaseCanvas(els.previewCanvas);
        showEditor(false);
        setStatus(tf('passportStatusCleared', null, 'Photo cleared. Choose another portrait when ready.'));
    }

    function showEditor(show) {
        els.dropZone?.classList.toggle('is-hidden', show);
        els.editor?.classList.toggle('is-hidden', !show);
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
                els.previewStage?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            });
        }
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
        if (!face) {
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

    async function applyWhiteBackground(enabled) {
        const gen = ++state.whiteBgGen;
        state.whiteBackground = !!enabled;
        syncWhiteBgUI();
        if (!state.sourceBitmap) return;

        if (!enabled) {
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = state.sourceBitmap;
            state.whiteBgFailed = false;
            setWhiteBgError('');
            setBgProgress(false);
            state.whiteBgBusy = false;
            await autoFrameFromFace();
            if (gen !== state.whiteBgGen) return;
            renderPreview();
            state.croppedPortrait = null;
            return;
        }

        state.whiteBgBusy = true;
        setWhiteBgError('');
        setBgProgress(true, 5, tf('passportBgLoading', null, 'Preparing white background…'));
        try {
            const canvas = document.createElement('canvas');
            canvas.width = state.sourceBitmap.width;
            canvas.height = state.sourceBitmap.height;
            canvas.getContext('2d').drawImage(state.sourceBitmap, 0, 0);
            const srcBlob = await canvasToBlob(canvas, 'image/png', 1);

            const cutout = await Promise.race([
                window.NexusTools.removeBackground(srcBlob, {
                    featherPx: 2,
                    onProgress: (p) => {
                        if (gen !== state.whiteBgGen) return;
                        const pct =
                            p.phase === 'download'
                                ? 10 + (p.pct || 0) * 0.5
                                : p.phase === 'compute'
                                  ? 60 + (p.pct || 0) * 0.35
                                  : p.pct || 20;
                        setBgProgress(
                            true,
                            pct,
                            p.phase === 'download'
                                ? tf('passportBgDownloading', null, 'Downloading AI model…')
                                : tf('passportBgRemoving', null, 'Making background white…')
                        );
                    },
                }),
                new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('White background timed out')), 90000)
                ),
            ]);
            if (gen !== state.whiteBgGen || !state.whiteBackground) return;
            const composited = await window.NexusTools.compositeOnWhite(cutout);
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
            await autoFrameFromFace();
            if (gen !== state.whiteBgGen) return;
            renderPreview();
            state.croppedPortrait = null;
        } catch (err) {
            if (gen !== state.whiteBgGen) return;
            console.error('[passport-studio] white bg failed:', err);
            state.whiteBgFailed = true;
            // Keep switch ON so the user can retry; fall back to original pixels.
            if (state.bitmap && state.bitmap !== state.sourceBitmap) {
                state.bitmap.close?.();
            }
            state.bitmap = state.sourceBitmap;
            setWhiteBgError(
                tf(
                    'passportWhiteBgError',
                    null,
                    "Couldn't make the background white. Check your connection and try again."
                )
            );
            setBgProgress(false);
            await autoFrameFromFace();
            if (gen !== state.whiteBgGen) return;
            renderPreview();
        } finally {
            if (gen === state.whiteBgGen) state.whiteBgBusy = false;
        }
    }

    async function onPhotoSelected(file, opts = {}) {
        if (!file) return;
        if (!state.presetId) {
            setStatus(tf('passportStatusSelectFirst', null, 'Select a preset first, then choose your photo.'));
            return;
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
                `${file.name} loaded — align face within the circle, then export.`
            )
        );
        renderPreview();

        if (state.whiteBackground) {
            // Await when hand-off needs a ready export; otherwise run in background
            // so the editor stays responsive and QA navigations aren't blocked on ONNX.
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
            await autoFrameFromFace();
            renderPreview();
        }

        if (opts.runPrecheck) {
            const blob = await refreshCroppedPortrait();
            if (blob) await runPreDownloadChecks(blob);
        }
    }

    function setDropZoneLocked(locked) {
        if (!els.dropZone) return;
        els.dropZone.classList.toggle('passport-drop-zone--locked', locked);
        const hint = document.getElementById('passport-drop-locked-hint');
        if (hint) hint.classList.toggle('is-hidden', !locked);
        if (locked) {
            els.dropZone.setAttribute('tabindex', '-1');
            els.dropZone.setAttribute(
                'aria-label',
                tf('passportAriaLocked', null, 'Upload passport portrait — select a preset first')
            );
        } else {
            els.dropZone.setAttribute('tabindex', '0');
            els.dropZone.setAttribute(
                'aria-label',
                tf('passportAriaReady', null, 'Upload passport portrait')
            );
        }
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
            state.whiteBackground =
                opts.whiteBackground != null ? !!opts.whiteBackground : !!preset.whiteBgDefault;
        } else {
            state.whiteBackground = false;
        }
        syncWhiteBgUI();
        setDropZoneLocked(!state.presetId);

        if (state.presetId && !opts.silent) {
            const labels = {
                'india-passport-seva': tf('passportPresetToastIndiaSeva', null, 'India Passport Seva'),
                'india-oci-vfs': tf('passportPresetToastIndiaOci', null, 'India OCI / VFS'),
                'uae-emirates': tf('passportPresetToastUae', null, 'UAE Emirates ID'),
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
            autoFrameFromFace().then(() => renderPreview());
        }
        window.__NEXUS_SYNC_UAE_BUTTONS?.();
    }

    function selectPreset(presetId, opts = {}) {
        if (!els.presetSelect) return;
        if (state.presetId === presetId && !opts.force) return;
        els.presetSelect.value = presetId;
        onPresetChange(opts);
    }

    function clearPreset(opts = {}) {
        if (!els.presetSelect?.value) return;
        els.presetSelect.value = '';
        onPresetChange({ silent: opts.silent ?? true });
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
        renderPreview();
    }

    function onPanEnd() {
        state.dragging = false;
        state.dragStart = null;
        els.previewWrap?.classList.remove('is-dragging');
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

        setDropZoneLocked(true);
        syncWhiteBgUI();

        els.presetSelect?.addEventListener('change', onPresetChange);

        document.querySelectorAll('[data-passport-preset]').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (!els.presetSelect) return;
                const val = btn.dataset.passportPreset;
                if (els.presetSelect.value === val) {
                    els.presetSelect.value = '';
                    onPresetChange({ silent: true });
                    window.NexusTools?.toast?.(tf('passportPresetCleared', null, 'Preset cleared.'), 'info');
                    return;
                }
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
            state.zoom = parseFloat(e.target.value) || 1;
            const preset = getPreset();
            if (preset) applyClampToState(preset.export.w, preset.export.h);
            renderPreview();
        });

        document.getElementById('passport-white-bg')?.addEventListener('change', (e) => {
            applyWhiteBackground(!!e.target.checked).catch(() => {});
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

        els.exportBtn?.addEventListener('click', async () => {
            els.exportBtn.disabled = true;
            try {
                // Wait briefly for in-flight white-background work (do not hang export)
                for (let i = 0; i < 100 && state.whiteBgBusy; i += 1) {
                    await new Promise((r) => setTimeout(r, 200));
                }
                const blob = await refreshCroppedPortrait();
                if (!blob) return;
                const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
                downloadBlob(blob, `passport-digital-${state.presetId}.${ext}`, 'passport-studio');
                setStatus(formatSavedStatus(blob, state.lastExportMeta));
                // Pre-check after save so a slow face-model load never blocks the status line
                try {
                    await runPreDownloadChecks(blob);
                } catch (preErr) {
                    console.warn('[passport-studio] precheck failed:', preErr);
                }
            } catch (err) {
                setStatus(err.message || 'Export failed.');
                window.NexusSentry?.captureException?.(err, { tool: 'passport-studio', action: 'export' });
            } finally {
                els.exportBtn.disabled = false;
            }
        });

        els.printBtn?.addEventListener('click', async () => {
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
                els.printBtn.disabled = false;
            }
        });

        els.printSheetBtn?.addEventListener('click', async () => {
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
                els.printSheetBtn.disabled = false;
            }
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
    };
})();
