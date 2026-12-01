/**
 * Shared media engines for Remove Background, Photo Checker, and ID Photo Studio.
 * Extends window.NexusTools (must load after tools-shared.js).
 */
(function () {
    'use strict';

    const NT = window.NexusTools || (window.NexusTools = {});

    const BG_DATA_REL = 'vendor/bg-removal-data/';
    const BG_WORKER_PATH = 'js/workers/bg-removal-worker.js';
    const BG_MODEL_CACHE_KEY = 'nexus-bg-model-cached';

    function getBgWorkerUrl() {
        // Same ?v=<appVersion> cache-bust as compress/upscaler workers ( /js/* is immutable ).
        return (
            NT.assetUrl?.(BG_WORKER_PATH) ||
            `/js/workers/bg-removal-worker.js?v=${NT.appVersion?.() || ''}`
        );
    }
    const FACE_API_JS = 'vendor/face-api.min.js';
    const FACE_MODEL_BASE = '/models/face-api';

    let bgReady = false;
    let bgLoading = null;
    let bgWorker = null;
    let bgWorkerFailed = null;
    let bgReqId = 0;
    const bgPending = new Map();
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

    function getBgWorker() {
        if (bgWorker) return bgWorker;
        if (bgWorkerFailed) throw bgWorkerFailed;
        if (typeof Worker !== 'function') {
            bgWorkerFailed = new Error(
                'Background removal requires Web Workers in this browser.'
            );
            throw bgWorkerFailed;
        }
        try {
            const worker = new Worker(getBgWorkerUrl(), { type: 'module', name: 'nexus-bg-removal' });
            worker.onmessage = (event) => {
                const msg = event.data || {};
                const pending = bgPending.get(msg.id);
                if (!pending) return;
                if (msg.type === 'progress') {
                    pending.onProgress?.({
                        phase: String(msg.key || '').startsWith('fetch:') ? 'download' : 'compute',
                        key: msg.key,
                        current: msg.current,
                        total: msg.total,
                        pct: msg.total ? (msg.current / msg.total) * 100 : 0,
                    });
                    if (String(msg.key || '').startsWith('fetch:')) pending.sawDownload = true;
                    return;
                }
                bgPending.delete(msg.id);
                if (msg.type === 'done') {
                    pending.resolve(msg.blob);
                    return;
                }
                if (msg.type === 'error') {
                    const err = new Error(msg.message || 'Background removal failed');
                    if (msg.name) err.name = msg.name;
                    pending.reject(err);
                }
            };
            worker.onerror = (event) => {
                const err = new Error(
                    event?.message || 'Background removal worker failed to start'
                );
                bgWorkerFailed = err;
                for (const [, pending] of bgPending) {
                    pending.reject(err);
                }
                bgPending.clear();
                try {
                    worker.terminate();
                } catch {
                    /* ignore */
                }
                bgWorker = null;
            };
            bgWorker = worker;
            return worker;
        } catch (err) {
            bgWorkerFailed = err instanceof Error
                ? err
                : new Error(String(err || 'Background removal worker unavailable'));
            throw bgWorkerFailed;
        }
    }

    /**
     * Ensure the bg-removal model/assets are reachable. Does not load the ONNX
     * library on the page (that runs only inside bg-removal-worker.js).
     */
    async function ensureBgModel(opts = {}) {
        if (bgReady) return true;
        if (bgLoading) return bgLoading;
        if (!supportsWasm()) return false;

        bgLoading = (async () => {
            try {
                opts.onProgress?.({ phase: 'lib', pct: 5 });
                // Fail fast if the dedicated worker cannot start (module workers / CSP).
                getBgWorker();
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
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        bmp.close();

        const imgData = ctx.getImageData(0, 0, w, h);
        const alphaCanvas = document.createElement('canvas');
        alphaCanvas.width = w;
        alphaCanvas.height = h;
        const actx = alphaCanvas.getContext('2d', { willReadFrequently: true });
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
        const bctx = blurred.getContext('2d', { willReadFrequently: true });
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
        if (!ok) {
            throw bgWorkerFailed || new Error('Background removal model unavailable');
        }

        // imgly's ONNX path is reliable with Blob in the worker. ImageBitmap is
        // transferred into a PNG Blob first (avoids a library crash on transferred bitmaps).
        let image;
        if (typeof Blob !== 'undefined' && input instanceof Blob) {
            image = input;
        } else if (typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) {
            const c = document.createElement('canvas');
            c.width = input.width;
            c.height = input.height;
            c.getContext('2d').drawImage(input, 0, 0);
            image = await canvasToBlob(c, 'image/png');
            try {
                input.close();
            } catch {
                /* ignore */
            }
        } else {
            const bmp = await createImageBitmap(input);
            const c = document.createElement('canvas');
            c.width = bmp.width;
            c.height = bmp.height;
            c.getContext('2d').drawImage(bmp, 0, 0);
            bmp.close();
            image = await canvasToBlob(c, 'image/png');
        }

        const worker = getBgWorker();
        const id = ++bgReqId;
        const state = { sawDownload: false };

        const rawBlob = await new Promise((resolve, reject) => {
            bgPending.set(id, {
                resolve,
                reject,
                onProgress: (info) => {
                    if (info.phase === 'download') state.sawDownload = true;
                    opts.onProgress?.(info);
                },
            });
            try {
                worker.postMessage({ type: 'run', id, image });
            } catch (err) {
                bgPending.delete(id);
                reject(err);
            }
        });

        if (state.sawDownload) {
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
