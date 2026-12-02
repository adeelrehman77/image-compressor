(function () {
    'use strict';

    const { toast, formatBytes, bindDropZone, runWhenReady } = window.NexusTools;

    const PORTALS = {
        'emirates-ica': {
            limitKb: 200,
            nameKey: 'pcPortalEmirates',
            faceMin: 0.55,
            faceMax: 0.85,
            authority: 'ica',
        },
        'mohre-worker': {
            limitKb: 200,
            nameKey: 'pcPortalMohreWorker',
            faceMin: 0.55,
            faceMax: 0.85,
            authority: 'mohre',
        },
        'uae-visa': {
            limitKb: 200,
            nameKey: 'pcPortalUaeVisa',
            faceMin: 0.55,
            faceMax: 0.85,
            authority: 'ica',
        },
        'mohre-doc': {
            limitKb: 500,
            nameKey: 'pcPortalMohreDoc',
            faceMin: 0.55,
            faceMax: 0.85,
            authority: 'mohre',
        },
        // Absher / Jawazat resident photo: 4×6 cm framing; no published KB or pixel limit.
        // Checker band matches UAE (face-box estimate ≈66–69% on compliant 70–80% chin-to-crown photos).
        // Official Absher framing stays 70–80% in the guide / requirements block only — never show 55–85 to users.
        'saudi-iqama': {
            limitKb: null,
            nameKey: 'pcPortalSaudiIqama',
            faceMin: 0.55,
            faceMax: 0.85,
            skipDimensions: true,
            studioPreset: 'saudi-iqama',
            authority: 'absher',
            faceOfficialBand: '70–80',
        },
    };

    const PORTAL_TO_STUDIO = {
        'emirates-ica': 'uae-emirates',
        'uae-visa': 'uae-emirates',
        'mohre-worker': 'uae-emirates',
        'mohre-doc': 'uae-emirates',
        'saudi-iqama': 'saudi-iqama',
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

    /** Issues the ID photo maker can repair (crop, white background, JPEG export). */
    const FIXABLE_ORDER = ['background', 'faceSize', 'faceCentered', 'fileSize', 'fileFormat', 'dimensions'];
    /** Issues that need a new photo. */
    const UNFIXABLE_ORDER = ['faceDetected', 'eyesOpen', 'headTilt', 'glasses'];
    /** Checks that cannot run without a single detected face. */
    const FACE_DEPENDENT_IDS = ['faceSize', 'faceCentered', 'eyesOpen', 'headTilt', 'glasses', 'background'];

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
    let lastVerdict = null;
    let lastChecks = null;
    let lastPresetId = 'emirates-ica';

    function trackPc(eventName, params) {
        try {
            window.NexusTools?.track?.(eventName, { tool_id: 'photo-checker', ...params });
        } catch (_) {
            /* ignore */
        }
    }

    /** Maps the on-screen verdict to the analytics enum (pass / fixable / fail / incomplete). */
    function analyticsVerdict(verdict) {
        if (verdict === 'unfixable') return 'fail';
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

    function fileFormatLabel(file) {
        const t = (file?.type || '').toLowerCase();
        if (t === 'image/png') return 'PNG';
        if (t === 'image/webp') return 'WebP';
        const ext = ((file?.name || '').match(/\.([a-z0-9]+)$/i) || [])[1];
        return ext ? ext.toUpperCase() : 'PNG';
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
        document.querySelector('.photo-checker-layout')?.classList.toggle('has-photo', visible);
    }

    function resetResults() {
        // Panel stays visible so "Check against" is available before upload.
        document.getElementById('pc-results-panel')?.classList.remove('is-hidden');
        document.getElementById('pc-results-empty')?.classList.add('is-hidden');
        const cta = document.getElementById('pc-cta-wrap');
        cta?.classList.add('is-hidden');
        const heading = document.getElementById('pc-verdict-heading');
        if (heading) {
            heading.textContent = '';
            heading.className = 'pc-verdict-heading';
        }
        const sub = document.getElementById('pc-verdict-sub');
        if (sub) {
            sub.textContent = '';
            sub.classList.add('is-hidden');
        }
        const verdictBox = document.getElementById('pc-verdict');
        if (verdictBox) {
            verdictBox.className = 'pc-verdict is-hidden';
        }
        const issues = document.getElementById('pc-issues-list');
        if (issues) issues.innerHTML = '';
        issues?.classList.add('is-hidden');
        const passed = document.getElementById('pc-passed-details');
        if (passed) {
            passed.classList.add('is-hidden');
            document.getElementById('pc-passed-summary')?.setAttribute('aria-expanded', 'false');
        }
        const passedList = document.getElementById('pc-passed-list');
        if (passedList) {
            passedList.innerHTML = '';
            passedList.classList.add('is-hidden');
        }
        const legacyList = document.getElementById('pc-check-list');
        if (legacyList) legacyList.innerHTML = '';
        const badge = document.getElementById('pc-verdict-badge');
        if (badge) badge.textContent = '';
        const score = document.getElementById('pc-score');
        if (score) score.textContent = '';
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
        setPcStatus(tf('pcStatusLoaded', { name: file.name }, `${file.name} ready — checking…`));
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

        const push = (id, status, message, data) => {
            checks.push({
                id,
                status,
                name: tf(`pcCheck_${id}_name`, null, id),
                message: message || tf(`pcCheck_${id}_${status}`, null, ''),
                data: data || null,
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
            const faceMin = portal.faceMin != null ? portal.faceMin : 0.55;
            const faceMax = portal.faceMax != null ? portal.faceMax : 0.85;
            const pct = Math.round(faceRatio * 100);
            const isSaudi = portalId === 'saudi-iqama';
            if (faceRatio >= faceMin && faceRatio <= faceMax) {
                push(
                    'faceSize',
                    'pass',
                    isSaudi
                        ? tf(
                              'pcPassFaceSizeSaudi',
                              null,
                              'Face height looks suitable for Absher framing'
                          )
                        : tf(
                              'pcPassFaceSize',
                              null,
                              'Face fills 55–85% of photo height (including hair)'
                          ),
                    { pct }
                );
            } else if (faceRatio < faceMin) {
                push(
                    'faceSize',
                    'warn',
                    tf(
                        'pcWarnFaceSmall',
                        null,
                        'Face may be slightly small — try cropping tighter for best results. Use ID photo maker to get the exact crop.'
                    ),
                    { pct, kind: 'small', officialBand: portal.faceOfficialBand || null }
                );
            } else {
                push(
                    'faceSize',
                    'warn',
                    tf(
                        'pcWarnFaceLarge',
                        null,
                        'Face may be too close — the top of the head could be cut off. Try ID photo maker to adjust.'
                    ),
                    { pct, kind: 'large', officialBand: portal.faceOfficialBand || null }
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
                    ),
                    { pct: Math.round(offset * 100) }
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
                    tf('pcWarnTilt', null, 'Head is tilted — keep your head straight and level for best results'),
                    { deg: Math.round(tiltDeg) }
                );
            }

            const analysis = drawAnalysisCanvas(img);
            if (analysis && glassesLikely(analysis.ctx, lm, w, h)) {
                push(
                    'glasses',
                    'warn',
                    tf(
                        portalId === 'saudi-iqama' ? 'pcWarnGlassesSaudi' : 'pcWarnGlasses',
                        null,
                        portalId === 'saudi-iqama'
                            ? 'Glasses may be present — remove glasses if Absher rejects the upload'
                            : 'Glasses may be present — ICA and Emirates ID photos require no glasses'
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
                    portalId === 'saudi-iqama' ? 'pcFailFormatJpeg' : 'pcFailFormat',
                    null,
                    portalId === 'saudi-iqama'
                        ? 'Wrong format — use JPEG for Absher uploads. Convert using Format Converter'
                        : 'Wrong format — UAE portals only accept JPEG. Convert using Format Converter'
                ),
                { format: fileFormatLabel(file) }
            );
        } else {
            push(
                'fileFormat',
                'fail',
                tf(
                    portalId === 'saudi-iqama' ? 'pcFailFormatJpeg' : 'pcFailFormat',
                    null,
                    portalId === 'saudi-iqama'
                        ? 'Wrong format — use JPEG for Absher uploads. Convert using Format Converter'
                        : 'Wrong format — UAE portals only accept JPEG. Convert using Format Converter'
                ),
                { format: fileFormatLabel(file) }
            );
        }

        const sizeKb = file.size / 1024;
        if (portal.limitKb == null) {
            // No published Absher KB limit — show size only (never fail/warn on size).
            push(
                'fileSize',
                'pass',
                tf(
                    'pcPassFileSizeNoLimit',
                    { size: Math.round(sizeKb), portal: portalLabel },
                    `File size: ${Math.round(sizeKb)} KB (no official Absher limit published)`
                ),
                { size: Math.round(sizeKb), portal: portalLabel }
            );
        } else if (file.size <= portal.limitKb * 1024) {
            push(
                'fileSize',
                'pass',
                tf('pcPassFileSize', { limit: portal.limitKb, portal: portalLabel }, `Under ${portal.limitKb} KB for ${portalLabel}`),
                { size: Math.round(sizeKb), limit: portal.limitKb, portal: portalLabel }
            );
        } else {
            push(
                'fileSize',
                'warn',
                tf(
                    'pcWarnFileSize',
                    { size: sizeKb.toFixed(0), limit: portal.limitKb, portal: portalLabel },
                    `File is ${sizeKb.toFixed(0)} KB — exceeds the ${portal.limitKb} KB limit for ${portalLabel}. Compress it using the Image Compressor`
                ),
                { size: Math.round(sizeKb), limit: portal.limitKb, portal: portalLabel }
            );
        }

        if (portal.skipDimensions) {
            push(
                'dimensions',
                'pass',
                tf(
                    'pcPassDimensionsNoOfficial',
                    { w, h },
                    `${w}×${h} px — no official Absher pixel size published`
                ),
                { w, h }
            );
        } else if (w >= 600 && h >= 800) {
            push('dimensions', 'pass', tf('pcPassDimensions', { w, h }, `${w}×${h} px — meets recommended size`), { w, h });
        } else if (w >= 300 && h >= 300) {
            push(
                'dimensions',
                'warn',
                tf(
                    'pcWarnDimensions',
                    { w, h },
                    `Image is ${w}×${h} px — 600×800 px or larger is recommended for portal uploads`
                ),
                { w, h }
            );
        } else {
            push(
                'dimensions',
                'warn',
                tf(
                    'pcWarnDimensionsSmall',
                    { w, h },
                    `Image is small (${w}×${h} px) — 600×800 px or larger is recommended for portal uploads`
                ),
                { w, h }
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
                        ),
                        { kind: 'dark' }
                    );
                } else {
                    push(
                        'background',
                        'warn',
                        tf(
                            'pcWarnBackground',
                            null,
                            'Background may not be white — UAE portals require a plain white or off-white background'
                        ),
                        { kind: 'light' }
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

    function setPcStatus(text) {
        const el = document.getElementById('pc-status');
        if (el) el.textContent = text || '';
    }

    function isFixableId(id) {
        return FIXABLE_ORDER.includes(id);
    }

    /**
     * Splits check results into the UI taxonomy.
     * - unfixable: needs a new photo (no face / several faces, eyes, tilt, glasses)
     * - fixable: the ID photo maker can repair it
     * - skipped / passed: shown in their own sections
     */
    function classifyChecks(checks) {
        const byId = (id) => checks.find((c) => c.id === id);
        const faceCheck = byId('faceDetected');
        const faceOk = !faceCheck || faceCheck.status === 'pass';

        const unfixable = [];
        const fixable = [];
        const skipped = [];
        const passed = [];

        checks.forEach((c) => {
            if (c.status === 'pass') {
                passed.push(c);
                return;
            }
            if (c.status === 'skip') {
                if (c.id === 'faceDetected') {
                    unfixable.push(c);
                    return;
                }
                // Without a (single) face these cannot run — the face row already explains why.
                if (!faceOk && FACE_DEPENDENT_IDS.includes(c.id)) return;
                skipped.push(c);
                return;
            }
            // fail / warn
            if (isFixableId(c.id)) fixable.push(c);
            else unfixable.push(c);
        });

        unfixable.sort((a, b) => UNFIXABLE_ORDER.indexOf(a.id) - UNFIXABLE_ORDER.indexOf(b.id));
        fixable.sort((a, b) => FIXABLE_ORDER.indexOf(a.id) - FIXABLE_ORDER.indexOf(b.id));
        skipped.sort((a, b) => CHECK_IDS.indexOf(a.id) - CHECK_IDS.indexOf(b.id));

        let verdict = 'pass';
        if (unfixable.length) verdict = 'unfixable';
        else if (fixable.length) verdict = 'fixable';
        else if (skipped.length) verdict = 'incomplete';

        return { verdict, unfixable, fixable, skipped, passed };
    }

    function skipThingLabel(check) {
        return tf(`pcSkipThing_${check.id}`, null, String(check.name || check.id).toLowerCase());
    }

    /** Spec for renderText / plain string fallback for issue rows. */
    function issueSpec(check) {
        const d = check.data || {};
        const plain = (key, vars, fallback) => ({ key, vars: vars || {}, fallback });
        const ltr = (vars, keys) => {
            const out = { ...(vars || {}), ltr: {} };
            (keys || []).forEach((k) => {
                out.ltr[k] = true;
            });
            return out;
        };
        if (check.status === 'skip') {
            if (check.id === 'faceDetected') {
                return plain('pcIssueFaceNone', null, "We couldn't find a face in this photo.");
            }
            return plain(
                'pcIssueSkip',
                { thing: skipThingLabel(check) },
                `Couldn't check ${skipThingLabel(check)}`
            );
        }
        switch (check.id) {
            case 'faceDetected':
                return plain(
                    'pcIssueFaceMulti',
                    null,
                    'More than one face was found — the photo must show only one person.'
                );
            case 'eyesOpen':
                return plain('pcIssueEyes', null, 'Your eyes look closed — they need to be fully open.');
            case 'headTilt':
                return plain('pcIssueTilt', ltr({ deg: d.deg ?? '' }, ['deg']), 'Your head is tilted — keep it level.');
            case 'glasses':
                return plain('pcIssueGlasses', null, 'Glasses may be present — remove them for this photo.');
            case 'background':
                return d.kind === 'dark'
                    ? plain(
                          'pcIssueBgDark',
                          null,
                          'The background looks dark or coloured — it needs to be plain white.'
                      )
                    : plain('pcIssueBg', null, 'The background may not be plain white.');
            case 'faceSize': {
                if (d.pct == null) return check.message;
                const saudiFace = lastPresetId === 'saudi-iqama' || d.officialBand === '70–80';
                if (saudiFace) {
                    return d.kind === 'large'
                        ? plain(
                              'pcIssueFaceLargeSaudi',
                              ltr({ pct: d.pct }, ['pct']),
                              `Your face fills ${d.pct}% of the photo height — crop so the head fills about 70–80% of the frame.`
                          )
                        : plain(
                              'pcIssueFaceSmallSaudi',
                              ltr({ pct: d.pct }, ['pct']),
                              `Your face fills ${d.pct}% of the photo height — crop so the head fills about 70–80% of the frame.`
                          );
                }
                return d.kind === 'large'
                    ? plain(
                          'pcIssueFaceLarge',
                          ltr({ pct: d.pct }, ['pct']),
                          `Your face fills ${d.pct}% of the photo height — it is too close, aim for 55–85%.`
                      )
                    : plain(
                          'pcIssueFaceSmall',
                          ltr({ pct: d.pct }, ['pct']),
                          `Your face fills ${d.pct}% of the photo height — it should fill 55–85%.`
                      );
            }
            case 'faceCentered':
                return d.pct == null
                    ? check.message
                    : plain(
                          'pcIssueCentered',
                          ltr({ pct: d.pct }, ['pct']),
                          `Your face is ${d.pct}% off-centre — it should be in the middle.`
                      );
            case 'fileSize':
                return d.size == null
                    ? check.message
                    : plain(
                          'pcIssueFileSize',
                          ltr(
                              {
                                  size: `${d.size} KB`,
                                  limit: `${d.limit} KB`,
                                  portal: d.portal,
                              },
                              ['size', 'limit']
                          ),
                          `The file is ${d.size} KB — ${d.portal} accepts up to ${d.limit} KB.`
                      );
            case 'fileFormat':
                return lastPresetId === 'saudi-iqama'
                    ? plain(
                          'pcIssueFormatSaudi',
                          { format: d.format || 'PNG' },
                          `This is a ${d.format || 'PNG'} file — Absher uploads need a JPEG.`
                      )
                    : plain(
                          'pcIssueFormat',
                          { format: d.format || 'PNG' },
                          `This is a ${d.format || 'PNG'} file — UAE portals need a JPEG.`
                      );
            case 'dimensions':
                return d.w == null
                    ? check.message
                    : plain(
                          'pcIssueDimensions',
                          ltr({ w: d.w, h: d.h }, ['w', 'h']),
                          `The photo is ${d.w} × ${d.h} px — 600 × 800 px or larger works best.`
                      );
            default:
                return check.message;
        }
    }

    /** Passed rows: show the value where we measured one. */
    function passedSpec(check) {
        const d = check.data || {};
        if (check.id === 'faceSize' && d.pct != null) {
            return {
                key: 'pcOkFaceSize',
                vars: { pct: d.pct, ltr: { pct: true } },
                fallback: `Face fills ${d.pct}% of the photo height`,
            };
        }
        if (check.id === 'fileSize' && d.size != null) {
            return {
                key: 'pcOkFileSize',
                vars: {
                    size: `${d.size} KB`,
                    limit: `${d.limit} KB`,
                    ltr: { size: true, limit: true },
                },
                fallback: `${d.size} KB — under the ${d.limit} KB limit`,
            };
        }
        return check.message;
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

    function prefersReducedMotion() {
        return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    }

    /** Mobile: bring the verdict heading into view; every viewport: move focus to it. */
    function scrollToResults(opts = {}) {
        const panel = document.getElementById('pc-results-panel');
        const heading = document.getElementById('pc-verdict-heading');
        if (!panel || panel.classList.contains('is-hidden') || !heading) return;
        if (opts.keepFocus) return;
        if (window.matchMedia?.('(max-width: 899px)').matches) {
            heading.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
        }
        try {
            heading.focus({ preventScroll: true });
        } catch {
            heading.focus();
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

    function createResultRow(check, textOrSpec, modifier) {
        const li = document.createElement('li');
        li.className = `pc-issue pc-issue--${modifier || check.status}`;
        const icon = document.createElement('span');
        icon.className = 'pc-issue__icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = iconForStatus(check.status);
        const body = document.createElement('span');
        body.className = 'pc-issue__text';
        if (textOrSpec && typeof textOrSpec === 'object' && textOrSpec.key) {
            window.NexusTools.renderText(body, textOrSpec.key, textOrSpec.vars, textOrSpec.fallback);
        } else {
            body.textContent = textOrSpec == null ? '' : String(textOrSpec);
        }
        li.append(icon, body);
        return li;
    }

    /** Creates a missing results node so the checker still works if the markup lags behind. */
    function ensureNode(id, tag, className, parent, before) {
        let el = document.getElementById(id);
        if (el) return el;
        if (!parent) return null;
        el = document.createElement(tag);
        el.id = id;
        if (className) el.className = className;
        if (before && before.parentNode === parent) parent.insertBefore(el, before);
        else parent.appendChild(el);
        return el;
    }

    function ensureResultsDom() {
        const panel = document.getElementById('pc-results-panel');
        if (!panel) return null;
        const cta = document.getElementById('pc-cta-wrap');
        const heading = ensureNode('pc-verdict-heading', 'h2', 'pc-verdict-heading', panel, panel.firstChild);
        heading?.setAttribute('tabindex', '-1');
        ensureNode('pc-verdict-sub', 'p', 'pc-verdict-sub', panel, heading?.nextSibling || null);
        const issues = ensureNode('pc-issues-list', 'ul', 'pc-issues-list', panel, cta);
        issues?.setAttribute('aria-label', tf('pcIssuesAria', null, 'Issues found'));
        let passedDetails = document.getElementById('pc-passed-details');
        if (!passedDetails) {
            passedDetails = ensureNode('pc-passed-details', 'div', 'pc-passed', panel, cta);
        }
        if (passedDetails) {
            if (!document.getElementById('pc-passed-summary')) {
                const sum = document.createElement('button');
                sum.type = 'button';
                sum.id = 'pc-passed-summary';
                sum.className = 'btn-link pc-passed__toggle';
                sum.setAttribute('aria-expanded', 'false');
                passedDetails.prepend(sum);
            }
            ensureNode('pc-passed-list', 'ul', 'pc-passed__list is-hidden', passedDetails);
        }
        let ctaWrap = cta;
        if (!ctaWrap) ctaWrap = ensureNode('pc-cta-wrap', 'div', 'pc-cta-wrap', panel);
        ensureNode('pc-cta-btn', 'button', 'btn-primary btn-block pc-cta-btn', ctaWrap)?.setAttribute('type', 'button');
        const secondary = ensureNode(
            'pc-cta-secondary-btn',
            'button',
            'btn-secondary btn-block pc-cta-secondary-btn is-hidden',
            ctaWrap
        );
        secondary?.setAttribute('type', 'button');
        return panel;
    }

    function hideLegacyResultNodes() {
        ['pc-verdict-badge', 'pc-score', 'pc-check-list', 'pc-studio-fixes', 'pc-cta-hint', 'pc-results-empty'].forEach(
            (id) => document.getElementById(id)?.classList.add('is-hidden')
        );
    }

    function setVerdictClass(modifier) {
        ['pass', 'warn', 'error', 'muted'].forEach((m) => {
            document.getElementById('pc-verdict-heading')?.classList.toggle(`pc-verdict--${m}`, m === modifier);
            document.getElementById('pc-verdict')?.classList.toggle(`pc-verdict--${m}`, m === modifier);
        });
    }

    function renderResults(checks, opts = {}) {
        const panel = ensureResultsDom();
        if (!panel) return;
        hideLegacyResultNodes();

        const model = classifyChecks(checks);
        const { verdict } = model;
        const total = checks.length;
        const passedCount = model.passed.length;
        const fixCount = model.fixable.length;
        const failedIds = checksCsv(checks, ['fail', 'warn']);
        const unverifiedIds = checksCsv(checks, 'skip');
        lastFailedChecks = failedIds;
        lastChecks = checks;
        lastVerdict = verdict;
        lastBgStatus = checks.find((c) => c.id === 'background')?.status || null;

        panel.classList.remove('is-hidden');
        document.getElementById('pc-verdict')?.classList.remove('is-hidden');

        const heading = document.getElementById('pc-verdict-heading');
        const sub = document.getElementById('pc-verdict-sub');
        let headingText = '';
        let subText = '';
        let modifier = 'pass';
        let subSpec = null;
        if (verdict === 'unfixable') {
            headingText = tf('pcVerdictUnusable', null, "This photo can't be used");
            subSpec = issueSpec(model.unfixable[0]);
            modifier = 'error';
        } else if (verdict === 'fixable') {
            headingText = thingsToFixMessage(fixCount);
            const portal = PORTALS[lastPresetId] || PORTALS['emirates-ica'];
            const authority = portal.authority || 'ica';
            if (authority === 'absher') {
                subSpec = {
                    key: 'pcVerdictFixSubAbsher',
                    fallback: 'As it is, Absher will likely reject this photo.',
                };
            } else if (authority === 'mohre') {
                subSpec = {
                    key: 'pcVerdictFixSubMohre',
                    fallback: 'As it is, MOHRE will likely reject this photo.',
                };
            } else {
                subSpec = {
                    key: 'pcVerdictFixSub',
                    fallback: 'As it is, ICA will likely reject this photo.',
                };
            }
            modifier = 'warn';
        } else if (verdict === 'incomplete') {
            headingText = tf('pcVerdictIncomplete', null, "Some checks couldn't run");
            subSpec = {
                key: 'pcVerdictIncompleteSub',
                fallback: 'Use a clear, front-facing photo in good light.',
            };
            modifier = 'muted';
        } else {
            headingText = tf('pcVerdictPass', null, 'Ready to upload');
            modifier = 'pass';
        }
        if (heading) {
            heading.textContent = headingText;
            heading.className = 'pc-verdict-heading';
            heading.setAttribute('tabindex', '-1');
        }
        setVerdictClass(modifier);
        if (sub) {
            if (subSpec && typeof subSpec === 'object' && subSpec.key) {
                window.NexusTools.renderText(sub, subSpec.key, subSpec.vars, subSpec.fallback);
                sub.classList.remove('is-hidden');
            } else if (typeof subSpec === 'string' && subSpec) {
                sub.textContent = subSpec;
                sub.classList.remove('is-hidden');
            } else {
                sub.textContent = '';
                sub.classList.add('is-hidden');
            }
        }

        // Issues: unfixable first, then fixable in fixed order, then skips.
        const issuesList = document.getElementById('pc-issues-list');
        if (issuesList) {
            issuesList.innerHTML = '';
            const rows = [...model.unfixable, ...model.fixable, ...model.skipped];
            rows.forEach((c) => issuesList.appendChild(createResultRow(c, issueSpec(c))));
            issuesList.classList.toggle('is-hidden', rows.length === 0);
        }

        // Passed: collapsed by default (button disclosure — no <details>).
        const passedDetails = document.getElementById('pc-passed-details');
        const passedList = document.getElementById('pc-passed-list');
        const passedToggle = document.getElementById('pc-passed-summary');
        if (passedDetails && passedList) {
            passedList.innerHTML = '';
            model.passed.forEach((c) => passedList.appendChild(createResultRow(c, passedSpec(c), 'pass')));
            if (passedToggle) {
                passedToggle.textContent =
                    passedCount === 1
                        ? tf('pcPassedSummaryOne', { n: 1 }, '1 check passed')
                        : tf('pcPassedSummaryOther', { n: passedCount }, `${passedCount} checks passed`);
                passedToggle.setAttribute('aria-expanded', 'false');
            }
            passedList.classList.add('is-hidden');
            passedDetails.classList.toggle('is-hidden', passedCount === 0);
        }

        trackPc('photo_check_result', {
            preset: lastPresetId,
            verdict: analyticsVerdict(verdict),
            failed_checks: failedIds,
            unverified_checks: unverifiedIds,
        });
        updateCta(verdict);
        scrollToResults(opts);
        return { passed: passedCount, total };
    }

    function updateCta(verdict) {
        const wrap = document.getElementById('pc-cta-wrap');
        const btn = document.getElementById('pc-cta-btn');
        const secondary = document.getElementById('pc-cta-secondary-btn');
        if (!wrap || !btn) return;

        wrap.classList.remove('is-hidden');
        secondary?.classList.add('is-hidden');

        if (verdict === 'pass') {
            btn.textContent = tf('pcCtaPrintSheet', null, 'Download a print sheet');
            btn.dataset.action = 'print';
            if (secondary) {
                secondary.textContent = tf('pcCheckAnother', null, 'Check another photo');
                secondary.dataset.action = 'reset';
                secondary.classList.remove('is-hidden');
            }
        } else if (verdict === 'fixable') {
            // Only fixable problems: the maker can repair them.
            btn.textContent = tf('pcFixStudio', null, 'Fix in ID photo maker');
            btn.dataset.action = 'fix';
        } else {
            // Needs a new photo (or a clearer one): no maker button.
            btn.textContent = tf('pcCheckAnother', null, 'Check another photo');
            btn.dataset.action = 'reset';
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
        window.__NEXUS_WORK_BUSY = true;
        if (runBtn) runBtn.disabled = true;
        setPcStatus(tf('pcStatusChecking', null, 'Running compliance checks…'));
        // Changing the preset re-runs the check — keep keyboard focus on the select.
        const keepFocus = document.activeElement?.id === 'pc-portal-select';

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
                            'Face detection needs WebGL on this device. Use the manual checklist, or open ID photo maker.'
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
        renderResults(checks, { keepFocus });

        setPcStatus('');
        window.__NEXUS_WORK_BUSY = false;
        if (runBtn) runBtn.disabled = false;
    }

    /** @param {'fix'|'print'} mode — 'print' opens the maker's print panel for a photo that already passes. */
    async function sendToPassportStudio(mode = 'fix') {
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
                const portalId = lastPresetId || document.getElementById('pc-portal-select')?.value || 'emirates-ica';
                const studioPreset = PORTAL_TO_STUDIO[portalId] || 'uae-emirates';
                await window.NexusPassportStudio.loadPhoto(currentFile, studioPreset, {
                    // A passing photo already has a white background — do not ask for the AI model.
                    whiteBackground: mode === 'print' ? false : forceWhite || undefined,
                    runPrecheck: true,
                    openPrintPanel: mode === 'print',
                });
            } else {
                toast(tf('pcStudioUnavailable', null, 'ID photo maker is not ready. Refresh and try again.'), 'error');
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
                    : tf('pcStudioUnavailable', null, 'Could not open ID photo maker.'),
                'error'
            );
        }
    }

    function resetAll() {
        releasePreview();
        setPreviewVisible(false);
        resetResults();
        setPcStatus('');
        const runBtn = document.getElementById('pc-run-btn');
        if (runBtn) runBtn.disabled = true;
        lastVerdict = null;
        lastChecks = null;
    }

    function onCtaAction(action) {
        if (action === 'reset') {
            resetAll();
            return;
        }
        sendToPassportStudio(action === 'print' ? 'print' : 'fix').catch(() => {});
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

        function updatePortalRequirements(value) {
            const portal = PORTALS[value] || PORTALS['emirates-ica'];
            const sizeEl = document.getElementById('pc-req-size');
            const formatEl = document.getElementById('pc-req-format');
            const fileEl = document.getElementById('pc-req-filesize');
            const headEl = document.getElementById('pc-req-head');
            const titleEl = document.getElementById('pc-req-heading');
            const render = window.NexusTools?.renderText;
            if (value === 'saudi-iqama') {
                if (titleEl && render) {
                    render(titleEl, 'pcReqTitleSaudi', null, 'Saudi iqama (Absher) photo requirements');
                } else if (titleEl) {
                    titleEl.textContent = tf('pcReqTitleSaudi', null, 'Saudi iqama (Absher) photo requirements');
                }
                if (sizeEl && render) render(sizeEl, 'pcReqSizeSaudi', null, '40 × 60 mm (4 × 6 cm)');
                else if (sizeEl) sizeEl.textContent = '40 × 60 mm (4 × 6 cm)';
                if (formatEl) formatEl.textContent = 'JPEG';
                if (fileEl && render) {
                    render(fileEl, 'pcReqFileSizeSaudi', null, 'Not published — follow the Absher upload screen');
                } else if (fileEl) {
                    fileEl.textContent = tf(
                        'pcReqFileSizeSaudi',
                        null,
                        'Not published — follow the Absher upload screen'
                    );
                }
                if (headEl && render) render(headEl, 'pcReqHeadSaudi', null, '70–80%');
                else if (headEl) headEl.textContent = '70–80%';
            } else {
                if (titleEl && render) {
                    render(titleEl, 'pcReqTitle', null, 'Emirates ID photo requirements');
                } else if (titleEl) {
                    titleEl.textContent = tf('pcReqTitle', null, 'Emirates ID photo requirements');
                }
                if (sizeEl && render) render(sizeEl, 'pcReqSizeValue', null, '35 × 45 mm');
                else if (sizeEl) sizeEl.textContent = '35 × 45 mm';
                if (formatEl) formatEl.textContent = 'JPEG';
                if (fileEl) {
                    const kb = portal.limitKb || 200;
                    fileEl.textContent = `${kb} KB`;
                }
                if (headEl) headEl.textContent = '70–80%';
            }
            const manual = document.getElementById('pc-saudi-manual');
            if (manual) {
                const show = value === 'saudi-iqama';
                manual.classList.toggle('is-hidden', !show);
                manual.hidden = !show;
            }
        }

        function syncPortalRadios(value) {
            const select = document.getElementById('pc-portal-select');
            if (select) select.value = value;
            document.querySelectorAll('#pc-portal-list .radio-row').forEach((row) => {
                const input = row.querySelector('input[type="radio"]');
                const on = input && input.value === value;
                if (input) input.checked = !!on;
                row.classList.toggle('is-selected', !!on);
            });
            lastPresetId = value || 'emirates-ica';
            updatePortalRequirements(lastPresetId);
        }
        document.getElementById('pc-portal-list')?.addEventListener('change', (e) => {
            const input = e.target instanceof Element ? e.target.closest('input[type="radio"]') : null;
            if (!input?.value) return;
            syncPortalRadios(input.value);
            if (currentFile && imageEl) safeRunCheck();
        });
        document.getElementById('pc-portal-select')?.addEventListener('change', () => {
            syncPortalRadios(document.getElementById('pc-portal-select')?.value || 'emirates-ica');
            if (currentFile && imageEl) safeRunCheck();
        });

        // Deep-link: /tools/photo-checker/?preset=saudi-iqama
        try {
            const presetParam = new URLSearchParams(location.search).get('preset');
            if (presetParam && PORTALS[presetParam]) {
                syncPortalRadios(presetParam);
            } else {
                updatePortalRequirements(document.getElementById('pc-portal-select')?.value || 'emirates-ica');
            }
        } catch {
            updatePortalRequirements(document.getElementById('pc-portal-select')?.value || 'emirates-ica');
        }
        document.getElementById('pc-passed-summary')?.addEventListener('click', () => {
            const list = document.getElementById('pc-passed-list');
            const btn = document.getElementById('pc-passed-summary');
            if (!list || !btn) return;
            const open = list.classList.contains('is-hidden');
            list.classList.toggle('is-hidden', !open);
            btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        });

        document.getElementById('pc-run-btn')?.addEventListener('click', () => {
            safeRunCheck();
        });
        document.getElementById('pc-reset-btn')?.addEventListener('click', resetAll);
        // CTA buttons may be (re)created by ensureResultsDom, so delegate from the wrapper/document.
        document.addEventListener('click', (e) => {
            const target = e.target instanceof Element ? e.target : null;
            if (!target) return;
            const cta = target.closest('#pc-cta-btn, #pc-cta-secondary-btn');
            if (cta) {
                onCtaAction(cta.dataset.action || 'fix');
                return;
            }
            if (target.closest('[data-pc-reset]')) resetAll();
        });
    });

    window.__NEXUS_PHOTO_CHECKER_LOAD_FILE = function (file) {
        return loadPhotoFile(file, 'paste');
    };

    /** Shared helpers for ID photo maker pre-download checks (same maths as checker). */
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
        /** QA: select a portal and paint a fixable verdict through the real renderResults path. */
        paintFixableVerdictForQa(portalId) {
            const id = portalId || 'emirates-ica';
            const select = document.getElementById('pc-portal-select');
            if (select) select.value = id;
            let radio = null;
            document.querySelectorAll('#pc-portal-list .radio-row').forEach((row) => {
                const input = row.querySelector('input[type="radio"]');
                const on = input && input.value === id;
                if (input) input.checked = !!on;
                row.classList.toggle('is-selected', !!on);
                if (on) radio = input;
            });
            lastPresetId = id;
            // Fire change so syncPortalRadios updates requirements / manual hint.
            radio?.dispatchEvent(new Event('change', { bubbles: true }));
            select?.dispatchEvent(new Event('change', { bubbles: true }));
            lastPresetId = id;
            document.querySelector('.photo-checker-layout')?.classList.add('has-photo');
            document.getElementById('pc-drop-zone')?.classList.add('is-hidden');
            document.getElementById('pc-preview-wrap')?.classList.remove('is-hidden');
            document.getElementById('pc-results-panel')?.classList.remove('is-hidden');
            renderResults([
                {
                    id: 'background',
                    status: 'warn',
                    name: tf('pcCheck_background_name', null, 'White background'),
                    message: tf('pcWarnBackground', null, 'Background may not be white'),
                },
                {
                    id: 'faceDetected',
                    status: 'pass',
                    name: tf('pcCheck_faceDetected_name', null, 'Face detected'),
                    message: tf('pcPassFace', null, 'One face detected'),
                },
            ]);
            return {
                preset: lastPresetId,
                sub: document.getElementById('pc-verdict-sub')?.textContent || '',
                heading: document.getElementById('pc-verdict-heading')?.textContent || '',
                reqTitle: document.getElementById('pc-req-heading')?.textContent || '',
            };
        },
    };
})();
