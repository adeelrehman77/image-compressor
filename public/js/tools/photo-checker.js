(function () {
    'use strict';

    const { toast, formatBytes, bindDropZone, runWhenReady } = window.NexusTools;

    const PORTALS = {
        'emirates-ica': { limitKb: 200, nameKey: 'pcPortalEmirates' },
        'mohre-worker': { limitKb: 200, nameKey: 'pcPortalMohreWorker' },
        'uae-visa': { limitKb: 200, nameKey: 'pcPortalUaeVisa' },
        'mohre-doc': { limitKb: 500, nameKey: 'pcPortalMohreDoc' },
    };

    const CHECK_IDS = [
        'faceDetected',
        'faceSize',
        'faceCentered',
        'eyesOpen',
        'headTilt',
        'fileFormat',
        'fileSize',
        'dimensions',
        'background',
        'glasses',
    ];

    const STUDIO_FIX_KEYS = {
        faceSize: 'pcFixFaceSize',
        faceCentered: 'pcFixCentered',
        headTilt: 'pcFixTilt',
        dimensions: 'pcFixDimensions',
        fileSize: 'pcFixFileSize',
    };

    const STAGGER_MS = 120;
    const CHECK_TIP_KEYS = {
        faceDetected: 'pcTip_faceDetected',
        faceSize: 'pcTip_faceSize',
        faceCentered: 'pcTip_faceCentered',
        eyesOpen: 'pcTip_eyesOpen',
        headTilt: 'pcTip_headTilt',
        fileFormat: 'pcTip_fileFormat',
        fileSize: 'pcTip_fileSize',
        dimensions: 'pcTip_dimensions',
        background: 'pcTip_background',
        glasses: 'pcTip_glasses',
    };

    let previewResizeObserver = null;
    let lastGuideLines = null;

    let modelsPromise = null;
    let modelsReady = false;
    let modelsFailed = false;
    let currentFile = null;
    let previewUrl = null;
    let imageEl = null;
    let analysisCanvas = null;
    /** Bumped on reset/new photo so in-flight runCheck() exits cleanly. */
    let checkGen = 0;
    let lastInputSource = 'file';
    let lastFailedChecks = '';
    let lastBgStatus = null;
    let lastChecks = null;
    let lastPresetId = 'emirates-ica';

    function trackPc(eventName, params) {
        try {
            window.NexusTools?.track?.(eventName, { tool_id: 'photo-checker', ...params });
        } catch (_) {
            /* ignore */
        }
    }

    function analyticsVerdict(verdict) {
        if (verdict === 'review') return 'fixable';
        return verdict;
    }

    function checksCsv(checks, statuses) {
        const want = Array.isArray(statuses) ? statuses : [statuses];
        return checks
            .filter((c) => want.includes(c.status))
            .map((c) => c.id)
            .join(',');
    }

    function thingsToFixMessage(count) {
        const n = Number(count) || 0;
        const loc = (window.__NEXUS_LOCALE || document.documentElement.getAttribute('lang') || 'en')
            .toLowerCase()
            .startsWith('ar')
            ? 'ar'
            : 'en';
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
                return tf(key, { count: n }, `${n} أشياء تحتاج إلى إصلاح`);
            }
            if (cat === 'one') return tf('pcThingsToFixOne', { count: n }, '1 thing to fix');
            return tf('pcThingsToFixOther', { count: n }, `${n} things to fix`);
        } catch {
            return n === 1
                ? tf('pcThingsToFixOne', { count: n }, '1 thing to fix')
                : tf('pcThingsToFixOther', { count: n }, `${n} things to fix`);
        }
    }

    function fileMeta(file) {
        return {
            file_ext: window.NexusTools?.fileExtFromName?.(file?.name) || '',
            size_bucket: window.NexusTools?.sizeBucket?.(file?.size) || '',
        };
    }

    function tf(key, vars, fallback) {
        const s = window.__NEXUS_TF ? window.__NEXUS_TF(key, vars) : '';
        return s || fallback || key;
    }

    function portalName(portalId) {
        const cfg = PORTALS[portalId] || PORTALS['emirates-ica'];
        return tf(cfg.nameKey, null, portalId);
    }

    function dist(a, b) {
        return Math.hypot(a.x - b.x, a.y - b.y);
    }

    function avgPoint(points) {
        const n = points.length || 1;
        let x = 0;
        let y = 0;
        points.forEach((p) => {
            x += p.x;
            y += p.y;
        });
        return { x: x / n, y: y / n };
    }

    function eyeAspectRatio(eyePoints) {
        if (!eyePoints || eyePoints.length < 6) return 0;
        const p = eyePoints;
        const vertical = dist(p[1], p[5]) + dist(p[2], p[4]);
        const horizontal = dist(p[0], p[3]) || 1;
        return vertical / (2 * horizontal);
    }

    function faceHeightWithHair(box) {
        const hairAllowance = box.height * 0.15;
        return box.height + hairAllowance;
    }

    function faceSizeRatio(box, imgH) {
        return faceHeightWithHair(box) / imgH;
    }

    function getHairChinLines(box, lm) {
        const hairAllowance = box.height * 0.15;
        let chinY = box.y + box.height;
        try {
            const jaw = lm.getJawOutline();
            if (jaw?.length) chinY = Math.max(...jaw.map((p) => p.y));
        } catch {
            /* use box bottom */
        }
        return { hairY: box.y - hairAllowance, chinY };
    }

    function isJpegOrPng(file) {
        if (!file) return false;
        const t = (file.type || '').toLowerCase();
        if (t === 'image/jpeg' || t === 'image/png') return true;
        const isHeic = t === 'image/heic' || t === 'image/heif' || /\.(heic|heif)$/i.test(file.name || '');
        if (isHeic) return true;
        return /\.(jpe?g|png)$/i.test(file.name || '');
    }

    function setLoadStep(prefix, step) {
        [1, 2, 3].forEach((n) => {
            const el = document.getElementById(`${prefix}-step-${n}`);
            if (!el) return;
            el.classList.remove('is-active', 'is-done');
            if (n < step) el.classList.add('is-done');
            else if (n === step) el.classList.add('is-active');
        });
    }

    async function loadModels() {
        if (modelsReady) return true;
        if (modelsFailed) return false;
        if (modelsPromise) return modelsPromise;

        const loadingEl = document.getElementById('pc-models-loading');
        loadingEl?.classList.remove('is-hidden');
        setLoadStep('pc', 1);

        modelsPromise = (async () => {
            try {
                const ok = await window.NexusTools.ensureFaceModels({
                    onProgress: (p) => {
                        if (p.phase === 'script') setLoadStep('pc', 1);
                        if (p.phase === 'weights') setLoadStep('pc', 2);
                        if (p.phase === 'ready') setLoadStep('pc', 3);
                    },
                });
                if (!ok) throw new Error('Failed to load face models');
                setLoadStep('pc', 3);
                modelsReady = true;
                return true;
            } catch (err) {
                modelsFailed = true;
                const msg = String(err?.message || err || '');
                const expected =
                    /WebGL is not supported/i.test(msg) ||
                    /Failed to load /i.test(msg) ||
                    /NetworkError|Load failed|fetch/i.test(msg);
                if (!expected) {
                    window.NexusSentry?.captureException?.(err, {
                        tool: 'photo-checker',
                        action: 'load-models',
                    });
                }
                document.getElementById('pc-models-error')?.classList.remove('is-hidden');
                document.getElementById('pc-manual-checklist')?.classList.remove('is-hidden');
                return false;
            } finally {
                loadingEl?.classList.add('is-hidden');
            }
        })();

        return modelsPromise;
    }

    window.__NEXUS_PHOTO_CHECKER_ACTIVATE = async function activatePhotoChecker() {
        try {
            if (!modelsReady && !modelsFailed) await loadModels();
        } catch (err) {
            modelsFailed = true;
            const msg = String(err?.message || err || '');
            if (msg && !/WebGL is not supported|Failed to load /i.test(msg)) {
                window.NexusSentry?.captureException?.(err, {
                    tool: 'photo-checker',
                    action: 'activate',
                });
            }
            document.getElementById('pc-models-error')?.classList.remove('is-hidden');
            document.getElementById('pc-manual-checklist')?.classList.remove('is-hidden');
        }
    };

    function releasePreview() {
        checkGen += 1;
        if (previewUrl) {
            URL.revokeObjectURL(previewUrl);
            previewUrl = null;
        }
        currentFile = null;
        imageEl = null;
        lastGuideLines = null;
        setScanActive(false);
        if (previewResizeObserver) {
            previewResizeObserver.disconnect();
            previewResizeObserver = null;
        }
    }

    function setPreviewVisible(visible) {
        document.getElementById('pc-drop-zone')?.classList.toggle('is-hidden', visible);
        document.getElementById('pc-preview-wrap')?.classList.toggle('is-hidden', !visible);
        document.getElementById('pc-actions')?.classList.toggle('is-hidden', !visible);
        document.getElementById('pc-reset-btn')?.classList.toggle('is-hidden', !visible);
    }

    function resetResults() {
        document.getElementById('pc-results-panel')?.classList.add('is-hidden');
        document.getElementById('pc-results-empty')?.classList.remove('is-hidden');
        document.getElementById('pc-cta-wrap')?.classList.add('is-hidden');
        document.getElementById('pc-check-list').innerHTML = '';
        document.getElementById('pc-verdict-badge').textContent = '';
        document.getElementById('pc-score').textContent = '';
    }

    async function loadPhotoFile(file, source) {
        if (source) lastInputSource = source;
        const isHeic = file && (file.type === 'image/heic' || file.type === 'image/heif' || /\.(heic|heif)$/i.test(file.name || ''));
        if (isHeic) {
            try {
                toast(tf('heicConverting', null, 'Converting HEIC photo…'), 'info');
                file = await window.NexusTools.convertHeicToJpegFile(file);
            } catch (err) {
                toast(tf('heicConvertFailed', null, 'HEIC conversion failed.'), 'error');
                return;
            }
        }
        if (!isJpegOrPng(file)) {
            toast(tf('pcNeedJpegPng', null, 'Please use a JPEG or PNG photo.'), 'warn');
            return;
        }
        releasePreview();
        currentFile = file;
        previewUrl = URL.createObjectURL(file);
        imageEl = document.getElementById('pc-preview-img');
        if (!imageEl) return;
        imageEl.src = previewUrl;
        imageEl.alt = file.name;
        let previewReady = false;
        const onReady = () => {
            if (previewReady || imageEl !== document.getElementById('pc-preview-img')) return;
            previewReady = true;
            lastGuideLines = null;
            syncPreviewCanvas(imageEl, null);
            safeRunCheck();
        };
        imageEl.onload = onReady;
        if (imageEl.complete && (imageEl.naturalWidth || imageEl.width)) {
            onReady();
        }
        bindPreviewResize(imageEl);
        setPreviewVisible(true);
        resetResults();
        document.getElementById('pc-status').textContent = tf(
            'pcStatusLoaded',
            { name: file.name },
            `${file.name} ready — checking…`
        );
        const runBtn = document.getElementById('pc-run-btn');
        if (runBtn) runBtn.disabled = false;
    }

    function drawAnalysisCanvas(img) {
        if (!img) return null;
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) return null;
        if (!analysisCanvas) analysisCanvas = document.createElement('canvas');
        analysisCanvas.width = w;
        analysisCanvas.height = h;
        const ctx = analysisCanvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        return { canvas: analysisCanvas, w, h, ctx };
    }

    function glassesLikely(ctx, landmarks, w, h) {
        try {
            const left = landmarks.getLeftEye();
            const right = landmarks.getRightEye();
            const browY = Math.min(...left.map((p) => p.y), ...right.map((p) => p.y)) - 6;
            const eyeY = (avgPoint(left).y + avgPoint(right).y) / 2;
            const x0 = Math.max(0, Math.floor(Math.min(...left.map((p) => p.x)) - 12));
            const x1 = Math.min(w - 1, Math.ceil(Math.max(...right.map((p) => p.x)) + 12));
            const y0 = Math.max(0, Math.floor(browY));
            const y1 = Math.min(h - 1, Math.ceil(eyeY + 4));
            const region = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
            let edges = 0;
            let total = 0;
            for (let i = 0; i < region.length; i += 4) {
                const lum = 0.299 * region[i] + 0.587 * region[i + 1] + 0.114 * region[i + 2];
                total += lum;
                if (i > 0) {
                    const prev = 0.299 * region[i - 4] + 0.587 * region[i - 3] + 0.114 * region[i - 2];
                    if (Math.abs(lum - prev) > 28) edges += 1;
                }
            }
            const pixels = region.length / 4 || 1;
            const edgeRatio = edges / pixels;
            const avg = total / pixels;
            return edgeRatio > 0.12 && avg < 200;
        } catch {
            return false;
        }
    }

    async function detectFaces(img) {
        return window.NexusTools.detectAllFaces(img);
    }

    function buildChecks(file, img, portalId, detection) {
        if (!file || !img) return [];
        const portal = PORTALS[portalId] || PORTALS['emirates-ica'];
        const portalLabel = portalName(portalId);
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        const checks = [];

        const push = (id, status, message) => {
            checks.push({
                id,
                status,
                name: tf(`pcCheck_${id}_name`, null, id),
                message: message || tf(`pcCheck_${id}_${status}`, null, ''),
            });
        };

        if (!detection || !detection.length) {
            push(
                'faceDetected',
                'skip',
                tf('pcFailNoFace', null, 'No face detected — make sure the photo is well-lit and the face is clearly visible')
            );
            push('faceSize', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
            push('faceCentered', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
            push('eyesOpen', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
            push('headTilt', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
            push('glasses', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
        } else if (detection.length > 1) {
            push(
                'faceDetected',
                'fail',
                tf('pcFailMultiFace', null, 'Multiple faces detected — photo must contain only one person')
            );
            push('faceSize', 'skip', tf('pcWarnSkipped', null, 'Could not verify — multiple faces'));
            push('faceCentered', 'skip', tf('pcWarnSkipped', null, 'Could not verify — multiple faces'));
            push('eyesOpen', 'skip', tf('pcWarnSkipped', null, 'Could not verify — multiple faces'));
            push('headTilt', 'skip', tf('pcWarnSkipped', null, 'Could not verify — multiple faces'));
            push('glasses', 'skip', tf('pcWarnSkipped', null, 'Could not verify — multiple faces'));
        } else {
            const face = detection[0];
            const box = face.detection.box;
            const lm = face.landmarks;

            push('faceDetected', 'pass', tf('pcPassFace', null, 'One face detected'));

            const faceRatio = faceSizeRatio(box, h);
            if (faceRatio >= 0.55 && faceRatio <= 0.85) {
                push(
                    'faceSize',
                    'pass',
                    tf('pcPassFaceSize', null, 'Face fills 55–85% of photo height (including hair)')
                );
            } else if (faceRatio < 0.55) {
                push(
                    'faceSize',
                    'warn',
                    tf(
                        'pcWarnFaceSmall',
                        null,
                        'Face may be slightly small — try cropping tighter for best results. Use ID Photo Studio to get the exact crop.'
                    )
                );
            } else {
                push(
                    'faceSize',
                    'warn',
                    tf(
                        'pcWarnFaceLarge',
                        null,
                        'Face may be too close — the top of the head could be cut off. Try ID Photo Studio to adjust.'
                    )
                );
            }

            const faceCenterX = box.x + box.width / 2;
            const offset = Math.abs(faceCenterX - w / 2) / w;
            if (offset <= 0.15) {
                push('faceCentered', 'pass', tf('pcPassCentered', null, 'Face is centred horizontally'));
            } else {
                push(
                    'faceCentered',
                    'warn',
                    tf(
                        'pcWarnCentered',
                        null,
                        'Face is not centred — reposition so the face is in the middle of the photo'
                    )
                );
            }

            const leftEye = lm.getLeftEye();
            const rightEye = lm.getRightEye();
            const ear = (eyeAspectRatio(leftEye) + eyeAspectRatio(rightEye)) / 2;
            if (ear > 0.2) {
                push('eyesOpen', 'pass', tf('pcPassEyes', null, 'Eyes appear open'));
            } else {
                push(
                    'eyesOpen',
                    'fail',
                    tf(
                        'pcFailEyes',
                        null,
                        'Eyes appear closed — eyes must be fully open and looking at the camera'
                    )
                );
            }

            const le = avgPoint(leftEye);
            const re = avgPoint(rightEye);
            const tiltDeg = Math.abs((Math.atan2(re.y - le.y, re.x - le.x) * 180) / Math.PI);
            if (tiltDeg < 5) {
                push('headTilt', 'pass', tf('pcPassTilt', null, 'Head is level'));
            } else {
                push(
                    'headTilt',
                    'warn',
                    tf('pcWarnTilt', null, 'Head is tilted — keep your head straight and level for best results')
                );
            }

            const analysis = drawAnalysisCanvas(img);
            if (analysis && glassesLikely(analysis.ctx, lm, w, h)) {
                push(
                    'glasses',
                    'warn',
                    tf(
                        'pcWarnGlasses',
                        null,
                        'Glasses may be present — ICA and Emirates ID photos require no glasses'
                    )
                );
            } else if (analysis) {
                push('glasses', 'pass', tf('pcPassGlasses', null, 'No glasses detected (approximate)'));
            } else {
                push('glasses', 'skip', tf('pcWarnSkipped', null, 'Could not verify — no face detected'));
            }
        }

        if (isJpegOrPng(file) && (file.type === 'image/jpeg' || /\.jpe?g$/i.test(file.name))) {
            push('fileFormat', 'pass', tf('pcPassFormat', null, 'JPEG format'));
        } else if (isJpegOrPng(file) && file.type === 'image/png') {
            push(
                'fileFormat',
                'fail',
                tf(
                    'pcFailFormat',
                    null,
                    'Wrong format — UAE portals only accept JPEG. Convert using Format Converter'
                )
            );
        } else {
            push(
                'fileFormat',
                'fail',
                tf(
                    'pcFailFormat',
                    null,
                    'Wrong format — UAE portals only accept JPEG. Convert using Format Converter'
                )
            );
        }

        const sizeKb = file.size / 1024;
        if (file.size <= portal.limitKb * 1024) {
            push(
                'fileSize',
                'pass',
                tf('pcPassFileSize', { limit: portal.limitKb, portal: portalLabel }, `Under ${portal.limitKb} KB for ${portalLabel}`)
            );
        } else {
            push(
                'fileSize',
                'warn',
                tf(
                    'pcWarnFileSize',
                    { size: sizeKb.toFixed(0), limit: portal.limitKb, portal: portalLabel },
                    `File is ${sizeKb.toFixed(0)} KB — exceeds the ${portal.limitKb} KB limit for ${portalLabel}. Compress it using the Image Compressor`
                )
            );
        }

        if (w >= 600 && h >= 800) {
            push('dimensions', 'pass', tf('pcPassDimensions', { w, h }, `${w}×${h} px — meets recommended size`));
        } else if (w >= 300 && h >= 300) {
            push(
                'dimensions',
                'warn',
                tf(
                    'pcWarnDimensions',
                    { w, h },
                    `Image is ${w}×${h} px — 600×800 px or larger is recommended for portal uploads`
                )
            );
        } else {
            push(
                'dimensions',
                'warn',
                tf(
                    'pcWarnDimensionsSmall',
                    { w, h },
                    `Image is small (${w}×${h} px) — 600×800 px or larger is recommended for portal uploads`
                )
            );
        }

        if (detection && detection.length === 1) {
            const analysis = drawAnalysisCanvas(img);
            const analyze = window.NexusPhotoBgAnalyze?.analyzeBackground;
            if (!analysis || typeof analyze !== 'function') {
                push('background', 'skip', tf('pcWarnSkipped', null, 'Could not verify background — no face detected'));
            } else {
                const imageData = analysis.ctx.getImageData(0, 0, analysis.w, analysis.h);
                const bg = analyze(imageData, detection[0].detection.box);
                if (bg.status === 'pass') {
                    push('background', 'pass', tf('pcPassBackground', null, 'Background appears white or light'));
                } else if (bg.status === 'skip') {
                    push('background', 'skip', tf('pcWarnSkipped', null, 'Could not verify background — no face detected'));
                } else if (bg.warnKind === 'dark') {
                    push(
                        'background',
                        'warn',
                        tf(
                            'pcWarnBackgroundDark',
                            null,
                            'Background appears dark or coloured — use a plain white background'
                        )
                    );
                } else {
                    push(
                        'background',
                        'warn',
                        tf(
                            'pcWarnBackground',
                            null,
                            'Background may not be white — UAE portals require a plain white or off-white background'
                        )
                    );
                }
            }
        } else {
            push('background', 'skip', tf('pcWarnSkipped', null, 'Could not verify background — no face detected'));
        }

        return checks.sort((a, b) => CHECK_IDS.indexOf(a.id) - CHECK_IDS.indexOf(b.id));
    }

    function bindPreviewResize(img) {
        if (previewResizeObserver) previewResizeObserver.disconnect();
        if (!img || typeof ResizeObserver === 'undefined') return;
        previewResizeObserver = new ResizeObserver(() => syncPreviewCanvas(img, lastGuideLines));
        previewResizeObserver.observe(img);
    }

    function syncPreviewCanvas(img, lines) {
        const canvas = document.getElementById('pc-preview-canvas');
        if (!canvas || !img) return;
        const w = img.clientWidth;
        const h = img.clientHeight;
        if (!w || !h) return;
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, w, h);
        if (!lines) return;
        const natW = img.naturalWidth || w;
        const natH = img.naturalHeight || h;
        const sy = h / natH;
        const hairY = lines.hairY * sy;
        const chinY = lines.chinY * sy;
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.9)';
        ctx.lineWidth = 1;
        ctx.setLineDash([6, 4]);
        [hairY, chinY].forEach((y) => {
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        });
    }

    function updatePreviewGuide(detection, img) {
        if (detection?.length === 1 && img) {
            const box = detection[0].detection.box;
            lastGuideLines = getHairChinLines(box, detection[0].landmarks);
        } else {
            lastGuideLines = null;
        }
        syncPreviewCanvas(img, lastGuideLines);
    }

    function setScanActive(active) {
        const line = document.getElementById('pc-scan-line');
        if (!line) return;
        line.classList.toggle('is-hidden', !active);
        line.classList.toggle('is-active', active);
    }

    function computeVerdict(checks) {
        if (checks.some((c) => c.status === 'fail')) return 'fail';
        if (checks.some((c) => c.status === 'skip')) return 'incomplete';
        if (checks.some((c) => c.status === 'warn')) return 'review';
        return 'pass';
    }

    function safeRunCheck() {
        return runCheck().catch((err) => {
            window.__NEXUS_WORK_BUSY = false;
            if (err != null) {
                window.NexusSentry?.captureException?.(err, {
                    tool: 'photo-checker',
                    action: 'run-check',
                });
            }
            const runBtn = document.getElementById('pc-run-btn');
            if (runBtn) runBtn.disabled = false;
            setScanActive(false);
        });
    }

    function scrollToResults() {
        const panel = document.getElementById('pc-results-panel');
        if (!panel || panel.classList.contains('is-hidden')) return;
        panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        const sidebar = document.querySelector('.pc-results-sidebar');
        if (sidebar && window.matchMedia('(max-width: 780px)').matches) {
            sidebar.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }

    function spriteIcon(id, cls) {
        return `<svg class="icon ${cls}" aria-hidden="true"><use href="/icons/sprite.svg#${id}"></use></svg>`;
    }

    function iconForStatus(status) {
        if (status === 'pass') return spriteIcon('check-circle', 'icon--success');
        if (status === 'fail') return spriteIcon('x-circle', 'icon--error');
        if (status === 'skip') return spriteIcon('circle-help', 'icon--muted');
        return spriteIcon('alert-triangle', 'icon--warn');
    }

    function setVerdictBadge(badge, iconId, iconCls, label) {
        badge.innerHTML = spriteIcon(iconId, iconCls);
        badge.appendChild(document.createTextNode(` ${label}`));
    }

    function renderCheckRow(check, visible) {
        const li = document.createElement('li');
        li.className = `pc-check-item pc-check-item--${check.status}`;
        if (!visible) li.classList.add('pc-check-item--pending');
        const tipKey = CHECK_TIP_KEYS[check.id];
        const tipText = tipKey ? tf(tipKey, null, '') : '';
        const tipBtn = tipText
            ? `<span class="pc-check-tip-wrap"><button type="button" class="pc-check-tip-btn" aria-label="${tf('pcTipAria', null, 'What this check means')}">${spriteIcon('info', 'icon--info')}</button><span class="pc-check-tip-popup" role="tooltip">${tipText}</span></span>`
            : '';
        li.innerHTML = `
            <span class="pc-check-icon" aria-hidden="true">${iconForStatus(check.status)}</span>
            <div class="pc-check-body">
                <span class="pc-check-name">${check.name}${tipBtn}</span>
                <span class="pc-check-msg">${check.message}</span>
            </div>`;
        if (check.id === 'glasses' && visible) {
            const note = document.createElement('p');
            note.className = 'pc-check-note';
            note.textContent = tf('pcGlassesNote', null, 'Glasses detection is approximate');
            li.querySelector('.pc-check-body')?.appendChild(note);
        }
        const tipWrap = li.querySelector('.pc-check-tip-wrap');
        if (tipWrap) {
            const btn = tipWrap.querySelector('.pc-check-tip-btn');
            btn?.addEventListener('click', (e) => {
                e.stopPropagation();
                document.querySelectorAll('.pc-check-tip-wrap.is-open').forEach((el) => {
                    if (el !== tipWrap) el.classList.remove('is-open');
                });
                tipWrap.classList.toggle('is-open');
            });
        }
        return li;
    }

    function animateResults(checks, passed, total) {
        const list = document.getElementById('pc-check-list');
        const badge = document.getElementById('pc-verdict-badge');
        const score = document.getElementById('pc-score');
        const panel = document.getElementById('pc-results-panel');
        const empty = document.getElementById('pc-results-empty');

        list.innerHTML = '';
        panel?.classList.remove('is-hidden');
        empty?.classList.add('is-hidden');
        badge.textContent = '';
        badge.className = 'pc-verdict-badge';
        score.textContent = '';
        score.className = 'pc-score';

        checks.forEach((check, i) => {
            const li = renderCheckRow(check, false);
            list.appendChild(li);
            setTimeout(() => {
                li.classList.remove('pc-check-item--pending');
                li.classList.add('pc-check-item--reveal');
            }, i * STAGGER_MS);
        });

        const summaryDelay = checks.length * STAGGER_MS + 200;
        setTimeout(() => {
            const verdict = computeVerdict(checks);
            const fixCount = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length;
            const skipCount = checks.filter((c) => c.status === 'skip').length;
            const failedIds = checksCsv(checks, ['fail', 'warn']);
            const unverifiedIds = checksCsv(checks, 'skip');
            lastFailedChecks = failedIds;
            lastChecks = checks;
            lastBgStatus = checks.find((c) => c.id === 'background')?.status || null;
            if (verdict === 'fail') {
                setVerdictBadge(badge, 'x-circle', 'icon--error', tf('pcFail', null, 'FAIL'));
                badge.classList.add('pc-verdict-badge--fail');
                score.textContent = thingsToFixMessage(fixCount);
                score.classList.add('pc-score--fail');
            } else if (verdict === 'incomplete') {
                setVerdictBadge(badge, 'circle-help', 'icon--muted', tf('pcIncomplete', null, 'INCOMPLETE'));
                badge.classList.add('pc-verdict-badge--review');
                score.textContent = tf(
                    'pcScoreIncomplete',
                    { count: skipCount, passed, total },
                    `Could not check ${skipCount} items — try a clearer, front-facing photo`
                );
                score.classList.add('pc-score--review');
            } else if (verdict === 'review') {
                setVerdictBadge(badge, 'alert-triangle', 'icon--warn', tf('pcReview', null, 'REVIEW'));
                badge.classList.add('pc-verdict-badge--review');
                score.textContent = thingsToFixMessage(fixCount);
                score.classList.add('pc-score--review');
            } else {
                setVerdictBadge(badge, 'check-circle', 'icon--success', tf('pcPass', null, 'PASS'));
                badge.classList.add('pc-verdict-badge--pass');
                score.textContent = tf('pcScorePass', { passed, total }, 'Ready to upload');
                score.classList.add('pc-score--pass');
            }
            trackPc('photo_check_result', {
                preset: lastPresetId,
                verdict: analyticsVerdict(verdict),
                failed_checks: failedIds,
                unverified_checks: unverifiedIds,
            });
            updateCta(checks, verdict);
            scrollToResults();
        }, summaryDelay);
    }

    function updateCta(checks, verdict) {
        const wrap = document.getElementById('pc-cta-wrap');
        const btn = document.getElementById('pc-cta-btn');
        const fixesEl = document.getElementById('pc-studio-fixes');
        const hintEl = document.getElementById('pc-cta-hint');
        if (!wrap || !btn) return;

        wrap.classList.remove('is-hidden');
        fixesEl?.classList.add('is-hidden');
        if (fixesEl) fixesEl.textContent = '';
        if (hintEl) {
            hintEl.textContent = '';
            hintEl.classList.add('is-hidden');
        }

        if (verdict === 'pass') {
            btn.textContent = tf('pcSendStudio', null, 'Send to ID Photo Studio');
            btn.dataset.action = 'pass';
        } else {
            btn.textContent = tf('pcFixStudio', null, 'Fix in ID Photo Studio');
            btn.dataset.action = verdict;
            if (verdict === 'review' && hintEl) {
                hintEl.textContent = tf(
                    'pcCtaReviewHint',
                    null,
                    'Photo may be accepted — send to ID Photo Studio to optimise'
                );
                hintEl.classList.remove('is-hidden');
            }
            const fixLines = [];
            checks.forEach((c) => {
                if ((c.status === 'warn' || c.status === 'fail') && STUDIO_FIX_KEYS[c.id]) {
                    fixLines.push(tf(STUDIO_FIX_KEYS[c.id], null, c.name));
                }
            });
            if (fixLines.length && fixesEl) {
                fixesEl.classList.remove('is-hidden');
                fixesEl.innerHTML = `<strong>${tf('pcStudioCanFix', null, 'ID Photo Studio can help with:')}</strong><ul>${fixLines.map((l) => `<li>${l}</li>`).join('')}</ul>`;
            }
        }
    }

    async function runCheck() {
        if (!currentFile || !imageEl) {
            toast(tf('pcNeedPhoto', null, 'Choose a photo first.'), 'warn');
            return;
        }

        const file = currentFile;
        const img = imageEl;
        const gen = ++checkGen;

        const runBtn = document.getElementById('pc-run-btn');
        const statusEl = document.getElementById('pc-status');
        window.__NEXUS_WORK_BUSY = true;
        if (runBtn) runBtn.disabled = true;
        statusEl.textContent = tf('pcStatusChecking', null, 'Running compliance checks…');

        const portalId = document.getElementById('pc-portal-select')?.value || 'emirates-ica';

        const stillValid = () =>
            gen === checkGen && imageEl === img && currentFile === file && !!img && !!(img.naturalWidth || img.width);

        if (img.decode) {
            try {
                await img.decode();
            } catch {
                /* fall through */
            }
        } else if (!img.complete) {
            await new Promise((r) => {
                const done = () => r();
                img.addEventListener('load', done, { once: true });
            });
        }

        if (!stillValid()) {
            window.__NEXUS_WORK_BUSY = false;
            if (runBtn) runBtn.disabled = false;
            return;
        }

        lastPresetId = portalId;
        const meta = fileMeta(file);
        trackPc('photo_check_started', {
            preset: portalId,
            source: lastInputSource || 'file',
            file_ext: meta.file_ext,
            size_bucket: meta.size_bucket,
        });

        setScanActive(true);
        let detection = null;
        const modelsOk = modelsReady || (await loadModels());
        if (!stillValid()) {
            setScanActive(false);
            window.__NEXUS_WORK_BUSY = false;
            if (runBtn) runBtn.disabled = false;
            return;
        }
        if (modelsOk) {
            try {
                detection = await detectFaces(img);
            } catch (err) {
                const msg = String(err?.message || err || '');
                const webglFail = /WebGL is not supported|webgl/i.test(msg);
                if (webglFail) {
                    modelsFailed = true;
                    document.getElementById('pc-models-error')?.classList.remove('is-hidden');
                    document.getElementById('pc-manual-checklist')?.classList.remove('is-hidden');
                    toast(
                        tf(
                            'pcWebglUnsupported',
                            null,
                            'Face detection needs WebGL on this device. Use the manual checklist, or open ID Photo Studio.'
                        ),
                        'warn'
                    );
                } else {
                    window.NexusSentry?.captureException?.(err, { tool: 'photo-checker', action: 'detect' });
                    toast(tf('pcDetectError', null, 'Face detection failed. Try another photo.'), 'error');
                }
            }
        }
        setScanActive(false);

        if (!stillValid()) {
            window.__NEXUS_WORK_BUSY = false;
            if (runBtn) runBtn.disabled = false;
            return;
        }

        updatePreviewGuide(detection, img);

        const checks = buildChecks(file, img, portalId, detection);
        if (!checks.length) {
            toast(tf('pcNeedPhoto', null, 'Choose a photo first.'), 'warn');
            window.__NEXUS_WORK_BUSY = false;
            if (runBtn) runBtn.disabled = false;
            return;
        }
        const passed = checks.filter((c) => c.status === 'pass').length;
        animateResults(checks, passed, checks.length);

        statusEl.textContent = tf('pcStatusDone', null, 'Check complete.');
        window.__NEXUS_WORK_BUSY = false;
        if (runBtn) runBtn.disabled = false;
    }

    async function sendToPassportStudio() {
        if (!currentFile) return;
        trackPc('photo_fix_clicked', {
            preset: lastPresetId || document.getElementById('pc-portal-select')?.value || 'emirates-ica',
            failed_checks: lastFailedChecks,
        });
        try {
            await window.NexusTools.ensureTool('passport-studio');
            if (window.__NEXUS_NAVIGATE_TOOL) await window.__NEXUS_NAVIGATE_TOOL('passport-studio');
            if (window.NexusPassportStudio?.loadPhoto) {
                const forceWhite = lastBgStatus === 'warn' || lastBgStatus === 'skip';
                await window.NexusPassportStudio.loadPhoto(currentFile, 'uae-emirates', {
                    whiteBackground: forceWhite || undefined,
                    runPrecheck: true,
                });
            } else {
                toast(tf('pcStudioUnavailable', null, 'ID Photo Studio is not ready. Refresh and try again.'), 'error');
            }
        } catch (err) {
            const name = err?.name || '';
            const msg = String(err?.message || err || '');
            const decodeFail =
                name === 'InvalidStateError' ||
                name === 'EncodingError' ||
                /could not be decoded|decode|InvalidStateError/i.test(msg);
            if (!decodeFail) {
                window.NexusSentry?.captureException?.(err, { tool: 'photo-checker', action: 'send-studio' });
            }
            toast(
                decodeFail
                    ? tf(
                          'passportDecodeFailed',
                          null,
                          'This photo could not be decoded. Try a JPEG or PNG export from your camera roll.'
                      )
                    : tf('pcStudioUnavailable', null, 'Could not open ID Photo Studio.'),
                'error'
            );
        }
    }

    function resetAll() {
        releasePreview();
        setPreviewVisible(false);
        resetResults();
        document.getElementById('pc-status').textContent = '';
        const runBtn = document.getElementById('pc-run-btn');
        if (runBtn) runBtn.disabled = true;
    }

    function handleIncomingFile(file, source) {
        if (file) loadPhotoFile(file, source);
    }

    runWhenReady(() => {
        const dropZone = document.getElementById('pc-drop-zone');
        const fileInput = document.getElementById('pc-file-input');
        const cameraInput = document.getElementById('pc-camera-input');
        if (!dropZone) return;

        bindDropZone(dropZone, fileInput, (files) => {
            const list = [...files];
            const f = list.find(isJpegOrPng) || list.find((x) => x && (x.type === 'image/heic' || x.type === 'image/heif' || /\.(heic|heif)$/i.test(x.name || '')));
            if (f) loadPhotoFile(f, 'drop');
            else toast(tf('pcNeedJpegPng', null, 'Please use a JPEG or PNG photo.'), 'warn');
        });

        fileInput?.addEventListener('change', () => {
            handleIncomingFile(fileInput.files?.[0], 'file');
            fileInput.value = '';
        });

        cameraInput?.addEventListener('change', () => {
            handleIncomingFile(cameraInput.files?.[0], 'camera');
            cameraInput.value = '';
        });

        document.getElementById('pc-portal-select')?.addEventListener('change', () => {
            if (currentFile && imageEl) safeRunCheck();
        });

        document.getElementById('pc-run-btn')?.addEventListener('click', () => {
            safeRunCheck();
        });
        document.getElementById('pc-reset-btn')?.addEventListener('click', resetAll);
        document.getElementById('pc-cta-btn')?.addEventListener('click', () => {
            sendToPassportStudio().catch(() => {});
        });

        document.addEventListener('click', () => {
            document.querySelectorAll('.pc-check-tip-wrap.is-open').forEach((el) => el.classList.remove('is-open'));
        });
    });

    window.__NEXUS_PHOTO_CHECKER_LOAD_FILE = function (file) {
        return loadPhotoFile(file, 'paste');
    };

    /** Shared helpers for ID Photo Studio pre-download checks (same maths as checker). */
    window.NexusPhotoChecker = {
        faceSizeRatio,
        faceHeightWithHair,
        isFaceCentered(box, imgW) {
            const faceCenterX = box.x + box.width / 2;
            const offset = Math.abs(faceCenterX - imgW / 2) / imgW;
            return offset <= 0.15;
        },
        analyzeBackgroundOnCanvas(canvas, faceBox) {
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            return window.NexusPhotoBgAnalyze?.analyzeBackground?.(imageData, faceBox) || null;
        },
        getLastBgStatus() {
            return lastBgStatus;
        },
        getLastChecks() {
            return lastChecks;
        },
    };
})();
