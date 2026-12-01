/**
 * Shared media engines for Remove Background, Photo Checker, and ID Photo Studio.
 * Extends window.NexusTools (must load after tools-shared.js).
 */
(function () {
    'use strict';

    const NT = window.NexusTools || (window.NexusTools = {});

    const BG_LIB_REL = 'vendor/background-removal.mjs';
    const BG_DATA_REL = 'vendor/bg-removal-data/';
    const BG_MODEL_CACHE_KEY = 'nexus-bg-model-cached';
    const FACE_API_JS = 'vendor/face-api.min.js';
    const FACE_MODEL_BASE = '/models/face-api';

    let bgLib = null;
    let bgReady = false;
    let bgLoading = null;
    let faceReady = false;
    let faceFailed = false;
    let faceLoading = null;

    function supportsWasm() {
        try {
            return typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function';
        } catch {
            return false;
        }
    }

    async function canvasToBlob(canvas, type, quality) {
        if (canvas.convertToBlob) {
            return canvas.convertToBlob({ type, quality: quality == null ? 1 : quality });
        }
        return new Promise((resolve, reject) => {
            canvas.toBlob(
                (b) => (b ? resolve(b) : reject(new Error('toBlob failed'))),
                type,
                quality
            );
        });
    }

    function getBgPublicPath() {
        const rel = NT.resolveAsset?.(BG_DATA_REL) || BG_DATA_REL;
        return new URL(rel, window.location.href).href;
    }

    async function ensureBgLib() {
        if (bgLib) return bgLib;
        const rel = NT.assetUrl?.(BG_LIB_REL) || BG_LIB_REL;
        const url = new URL(rel, window.location.href).href;
        bgLib = await import(url);
        return bgLib;
    }

    /**
     * Ensure the bg-removal model/assets are reachable. First call may download ~40–200 MB
     * of ONNX shards into the browser cache (self-hosted under /vendor/bg-removal-data/).
     */
    async function ensureBgModel(opts = {}) {
        if (bgReady) return true;
        if (bgLoading) return bgLoading;
        if (!supportsWasm()) return false;

        bgLoading = (async () => {
            try {
                opts.onProgress?.({ phase: 'lib', pct: 5 });
                await ensureBgLib();
                opts.onProgress?.({ phase: 'assets', pct: 40 });
                const res = await fetch(new URL('resources.json', getBgPublicPath()));
                if (!res.ok) throw new Error(`Background removal assets unavailable (HTTP ${res.status})`);
                bgReady = true;
                opts.onProgress?.({ phase: 'ready', pct: 100 });
                return true;
            } catch (err) {
                console.error('[nexus-engines] bg model init failed:', err);
                return false;
            } finally {
                bgLoading = null;
            }
        })();
        return bgLoading;
    }

    /**
     * Soft-edge feather on alpha (same approach as Remove Background).
     */
    async function applyAlphaFeather(blob, featherPx) {
        if (!featherPx || featherPx <= 0) return blob;
        const bmp = await createImageBitmap(blob);
        const w = bmp.width;
        const h = bmp.height;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0);
        bmp.close();

        const imgData = ctx.getImageData(0, 0, w, h);
        const alphaCanvas = document.createElement('canvas');
        alphaCanvas.width = w;
        alphaCanvas.height = h;
        const actx = alphaCanvas.getContext('2d');
        const alphaData = actx.createImageData(w, h);
        for (let i = 0; i < imgData.data.length; i += 4) {
            const a = imgData.data[i + 3];
            alphaData.data[i] = a;
            alphaData.data[i + 1] = a;
            alphaData.data[i + 2] = a;
            alphaData.data[i + 3] = 255;
        }
        actx.putImageData(alphaData, 0, 0);

        const blurred = document.createElement('canvas');
        blurred.width = w;
        blurred.height = h;
        const bctx = blurred.getContext('2d');
        bctx.filter = `blur(${featherPx}px)`;
        bctx.drawImage(alphaCanvas, 0, 0);
        const blurredAlpha = bctx.getImageData(0, 0, w, h);
        for (let i = 0; i < imgData.data.length; i += 4) {
            imgData.data[i + 3] = blurredAlpha.data[i];
        }
        ctx.putImageData(imgData, 0, 0);
        return canvasToBlob(canvas, 'image/png');
    }

    /**
     * @param {Blob|File|ImageBitmap} input
     * @param {{ onProgress?: Function, featherPx?: number }} [opts]
     * @returns {Promise<Blob>} PNG with alpha
     */
    async function removeBackground(input, opts = {}) {
        const ok = await ensureBgModel(opts);
        if (!ok) throw new Error('Background removal model unavailable');
        const { removeBackground: removeBg } = await ensureBgLib();
        let sawDownload = false;
        const rawBlob = await removeBg(input, {
            publicPath: getBgPublicPath(),
            model: 'small',
            output: { format: 'image/png', quality: 1 },
            progress: (key, current, total) => {
                if (String(key).startsWith('fetch:')) sawDownload = true;
                opts.onProgress?.({
                    phase: String(key).startsWith('fetch:') ? 'download' : 'compute',
                    key,
                    current,
                    total,
                    pct: total ? (current / total) * 100 : 0,
                });
            },
        });
        if (sawDownload) {
            try {
                localStorage.setItem(BG_MODEL_CACHE_KEY, '1');
            } catch {
                /* ignore */
            }
        }
        const feather = opts.featherPx == null ? 2 : opts.featherPx;
        return applyAlphaFeather(rawBlob, feather);
    }

    /**
     * Composite a transparent PNG subject onto pure #FFFFFF.
     * @returns {Promise<ImageBitmap>}
     */
    async function compositeOnWhite(pngBlob) {
        const bmp = await createImageBitmap(pngBlob);
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        return createImageBitmap(canvas);
    }

    async function ensureFaceModels(opts = {}) {
        if (faceReady) return true;
        if (faceFailed) return false;
        if (faceLoading) return faceLoading;

        faceLoading = (async () => {
            try {
                const canvas = document.createElement('canvas');
                const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
                if (!gl) throw new Error('WebGL is not supported on this device');
                opts.onProgress?.({ phase: 'script' });
                if (typeof faceapi === 'undefined') {
                    await NT.loadScript(FACE_API_JS);
                }
                opts.onProgress?.({ phase: 'weights' });
                await Promise.all([
                    faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODEL_BASE),
                    faceapi.nets.faceLandmark68TinyNet.loadFromUri(FACE_MODEL_BASE),
                ]);
                faceReady = true;
                opts.onProgress?.({ phase: 'ready' });
                return true;
            } catch (err) {
                faceFailed = true;
                const msg = String(err?.message || err || '');
                const expected =
                    /WebGL is not supported/i.test(msg) ||
                    /Failed to load /i.test(msg) ||
                    /NetworkError|Load failed|fetch/i.test(msg);
                if (!expected) {
                    window.NexusSentry?.captureException?.(err, {
                        tool: 'nexus-engines',
                        action: 'load-face-models',
                    });
                }
                return false;
            } finally {
                faceLoading = null;
            }
        })();
        return faceLoading;
    }

    /** face-api only accepts HTMLCanvasElement / HTMLImageElement / HTMLVideoElement / Tensor. */
    function toFaceApiInput(image) {
        if (!image) return null;
        if (image instanceof HTMLCanvasElement || image instanceof HTMLImageElement || image instanceof HTMLVideoElement) {
            return image;
        }
        const w = image.width | 0;
        const h = image.height | 0;
        if (!w || !h) return null;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas;
    }

    /**
     * @returns {Promise<null|{ multiple: true, count: number }|{ box: object, landmarks: object, detection: object, raw: object }>}
     */
    async function detectFace(imageBitmapOrCanvas) {
        const ok = await ensureFaceModels();
        if (!ok || typeof faceapi === 'undefined') return null;
        try {
            const input = toFaceApiInput(imageBitmapOrCanvas);
            if (!input) return null;
            const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });
            const all = await faceapi.detectAllFaces(input, opts).withFaceLandmarks(true);
            const filtered = (all || []).filter((d) => d.detection.score >= 0.7);
            if (!filtered.length) return null;
            if (filtered.length > 1) return { multiple: true, count: filtered.length };
            const face = filtered[0];
            return {
                box: face.detection.box,
                landmarks: face.landmarks,
                detection: face.detection,
                raw: face,
            };
        } catch (err) {
            if (err != null) {
                window.NexusSentry?.captureException?.(err, {
                    tool: 'nexus-engines',
                    action: 'detect-face',
                });
            }
            return null;
        }
    }

    /** @returns {Promise<object[]>} face-api detections (score ≥ 0.7) for Photo Checker compatibility */
    async function detectAllFaces(image) {
        const ok = await ensureFaceModels();
        if (!ok || typeof faceapi === 'undefined') return [];
        try {
            const input = toFaceApiInput(image);
            if (!input) return [];
            const opts = new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 });
            const all = await faceapi.detectAllFaces(input, opts).withFaceLandmarks(true);
            return (all || []).filter((d) => d.detection.score >= 0.7);
        } catch (err) {
            if (err != null) {
                window.NexusSentry?.captureException?.(err, {
                    tool: 'nexus-engines',
                    action: 'detect-all-faces',
                });
            }
            return [];
        }
    }

    function isBgModelCached() {
        try {
            return localStorage.getItem(BG_MODEL_CACHE_KEY) === '1';
        } catch {
            return false;
        }
    }

    NT.ensureBgModel = ensureBgModel;
    NT.removeBackground = removeBackground;
    NT.applyAlphaFeather = applyAlphaFeather;
    NT.compositeOnWhite = compositeOnWhite;
    NT.ensureFaceModels = ensureFaceModels;
    NT.detectFace = detectFace;
    NT.detectAllFaces = detectAllFaces;
    NT.isBgModelCached = isBgModelCached;
    NT._bgModelCacheKey = BG_MODEL_CACHE_KEY;
})();
