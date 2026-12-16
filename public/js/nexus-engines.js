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
    const BG_MODEL_CACHE = 'nexus-bg-model-v1';
    const FIRST_BYTE_TIMEOUT_MS = 45000;
    const DOWNLOAD_STALL_TIMEOUT_MS = 25000;
    const TOTAL_DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
    const INFERENCE_TIMEOUT_MS = 120000;
    const LOW_SPEC_INFERENCE_TIMEOUT_MS = 180000;

    let lastBgProgress = { bytesDone: 0, bytesTotal: 0 };

    function createStallWatchdog({
        timeoutMs = DOWNLOAD_STALL_TIMEOUT_MS,
        onTimeout,
        setTimer = setTimeout,
        clearTimer = clearTimeout,
    }) {
        let timerId = null;
        let stopped = false;

        function clear() {
            if (timerId != null) {
                clearTimer(timerId);
                timerId = null;
            }
        }

        function reset() {
            if (stopped) return;
            clear();
            timerId = setTimer(() => {
                if (stopped) return;
                stopped = true;
                timerId = null;
                onTimeout?.();
            }, timeoutMs);
        }

        function stop() {
            stopped = true;
            clear();
        }

        return { reset, stop };
    }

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
     * Mirror @imgly/background-removal's ORT wasm selection (public/vendor/background-removal.mjs):
     * - simd: WebAssembly.validate of the 128-bit SIMD probe module.
     * - threads: SharedArrayBuffer via MessageChannel + wasm threads probe (requires crossOriginIsolated).
     * Since compress.funadventure.ae does not send COOP/COEP headers, threads is false on both
     * iOS Safari and Chrome, so both select `/onnxruntime-web/ort-wasm-simd.wasm` (~10.55 MB)
     * when SIMD is supported (iOS Safari 16.4+, Chrome 91+), or `ort-wasm.wasm` (~9.72 MB) otherwise.
     */
    function detectOrtWasmKey() {
        let hasSimd = false;
        let hasThreads = false;
        try {
            hasSimd = WebAssembly.validate(
                new Uint8Array([
                    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0,
                    65, 0, 253, 15, 253, 98, 11,
                ])
            );
        } catch {
            hasSimd = false;
        }
        try {
            if (typeof MessageChannel !== 'undefined' && typeof SharedArrayBuffer !== 'undefined') {
                new MessageChannel().port1.postMessage(new SharedArrayBuffer(1));
                hasThreads = WebAssembly.validate(
                    new Uint8Array([
                        0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 4, 1, 3, 1, 1,
                        10, 11, 1, 9, 0, 65, 0, 254, 16, 2, 0, 26, 11,
                    ])
                );
            }
        } catch {
            hasThreads = false;
        }
        if (hasSimd && hasThreads) return '/onnxruntime-web/ort-wasm-simd-threaded.wasm';
        if (hasSimd) return '/onnxruntime-web/ort-wasm-simd.wasm';
        if (hasThreads) return '/onnxruntime-web/ort-wasm-threaded.wasm';
        return '/onnxruntime-web/ort-wasm.wasm';
    }

    async function readResponseWithProgress(res, onBytes) {
        if (res.body && typeof res.body.getReader === 'function') {
            const reader = res.body.getReader();
            const chunks = [];
            let total = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength) {
                    chunks.push(value);
                    total += value.byteLength;
                    onBytes(value.byteLength);
                }
            }
            const out = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
                out.set(c, offset);
                offset += c.byteLength;
            }
            return out.buffer;
        }
        const buf = await res.arrayBuffer();
        onBytes(buf.byteLength);
        return buf;
    }

    async function fetchChunkWithRetry(chunkUrl, expectedSize, cache, onBytes, opts = {}) {
        if (cache) {
            try {
                const cached = await cache.match(chunkUrl);
                if (cached) {
                    const buf = await cached.arrayBuffer();
                    if (!expectedSize || buf.byteLength === expectedSize) {
                        onBytes?.(buf.byteLength);
                        return { bytes: buf.byteLength, fromCache: true, durationMs: 0 };
                    }
                }
            } catch {
                /* fall through to network */
            }
        }
        // Range resume is intentionally skipped: Cloudflare static assets on compress.funadventure.ae
        // ignore Range headers and return HTTP 200 with the full body.
        const firstByteMs = opts.firstByteTimeoutMs || FIRST_BYTE_TIMEOUT_MS;
        const stallMs = opts.stallTimeoutMs || DOWNLOAD_STALL_TIMEOUT_MS;
        const deadline = opts.deadline || Date.now() + TOTAL_DOWNLOAD_TIMEOUT_MS;
        const backoffs = [1000, 3000, 5000, 8000, 13000];
        let noProgressAttempts = 0;
        let backoffIdx = 0;
        let chunkSavedBytes = 0;
        let lastErr = null;
        let lastReason = 'network';
        let lastStatus = 0;
        let lastIsNetwork = true;

        while (noProgressAttempts < 6) {
            if (Date.now() >= deadline) {
                lastErr = new Error('Background model download exceeded 15 minute limit');
                lastReason = 'total-timeout';
                lastIsNetwork = true;
                break;
            }
            if (backoffIdx > 0) {
                const waitMs = Math.min(
                    backoffs[Math.min(backoffIdx - 1, backoffs.length - 1)],
                    Math.max(0, deadline - Date.now())
                );
                if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
            }
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            let timedOutReason = '';
            const firstByteWatchdog = createStallWatchdog({
                timeoutMs: firstByteMs,
                onTimeout: () => {
                    timedOutReason = 'first-byte-timeout';
                    controller?.abort();
                },
            });
            const stallWatchdog = createStallWatchdog({
                timeoutMs: stallMs,
                onTimeout: () => {
                    timedOutReason = 'stall';
                    opts.onStall?.();
                    controller?.abort();
                },
            });
            let attemptBytes = 0;
            const attemptStart = Date.now();
            firstByteWatchdog.reset();
            try {
                const res = await fetch(
                    chunkUrl,
                    controller ? { signal: controller.signal } : undefined
                );
                firstByteWatchdog.stop();
                lastStatus = res.status || 0;
                if (!res.ok) {
                    const httpErr = new Error(`HTTP ${res.status}`);
                    httpErr.bgReason = `http-${res.status}`;
                    httpErr.isNetworkError = false;
                    throw httpErr;
                }
                const clone = res.clone();
                stallWatchdog.reset();
                const buf = await readResponseWithProgress(res, (delta) => {
                    attemptBytes += delta;
                    stallWatchdog.reset();
                    if (attemptBytes > chunkSavedBytes) {
                        const netDelta = attemptBytes - chunkSavedBytes;
                        chunkSavedBytes = attemptBytes;
                        onBytes?.(netDelta);
                    }
                });
                stallWatchdog.stop();
                if (expectedSize && buf.byteLength !== expectedSize) {
                    const sizeErr = new Error(
                        `Chunk size mismatch: expected ${expectedSize}, got ${buf.byteLength}`
                    );
                    sizeErr.bgReason = 'size-mismatch';
                    sizeErr.isNetworkError = false;
                    throw sizeErr;
                }
                if (cache) await cache.put(chunkUrl, clone).catch(() => {});
                return {
                    bytes: buf.byteLength,
                    fromCache: false,
                    durationMs: Math.max(1, Date.now() - attemptStart),
                };
            } catch (err) {
                firstByteWatchdog.stop();
                stallWatchdog.stop();
                if (timedOutReason === 'first-byte-timeout') {
                    lastErr = new Error(
                        `Download timed out waiting for response headers (${Math.round(firstByteMs / 1000)}s)`
                    );
                    lastReason = 'first-byte-timeout';
                    lastIsNetwork = true;
                } else if (timedOutReason === 'stall') {
                    lastErr = new Error(
                        `Download stalled — no progress for ${Math.round(stallMs / 1000)} seconds`
                    );
                    lastReason = 'stall';
                    lastIsNetwork = true;
                } else if (err && err.isNetworkError === false) {
                    lastErr = err;
                    lastReason = err.bgReason || 'http-error';
                    lastIsNetwork = false;
                } else {
                    lastErr = err;
                    lastReason = err?.name === 'AbortError' ? 'aborted' : 'network';
                    lastIsNetwork = true;
                }

                if (attemptBytes > 0) {
                    // Progress resets the no-progress attempt counter.
                    noProgressAttempts = 0;
                    backoffIdx = 1;
                } else {
                    noProgressAttempts += 1;
                    backoffIdx += 1;
                }
            }
        }

        const outErr = new Error(
            `Failed to fetch background model chunk (${lastErr?.message || 'network error'})`
        );
        outErr.bgReason = lastReason;
        outErr.isNetworkError = lastIsNetwork;
        outErr.lastStatus = lastStatus;
        throw outErr;
    }

    function isLowSpecDevice() {
        try {
            if (typeof navigator === 'undefined') return false;
            if (navigator.deviceMemory && navigator.deviceMemory <= 2) return true;
            if (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) return true;
        } catch {
            /* ignore */
        }
        return false;
    }

    /**
     * Ensure the bg-removal model/assets are reachable and pre-cached. Does not load the ONNX
     * library on the page (that runs only inside bg-removal-worker.js).
     */
    async function ensureBgModel(opts = {}) {
        if (bgReady) {
            opts.onProgress?.({ phase: 'ready', pct: 100 });
            return true;
        }
        if (bgLoading) return bgLoading;
        if (!supportsWasm()) {
            const err = new Error('WebAssembly is not supported in this browser.');
            err.bgPhase = 'download';
            err.elapsedMs = 0;
            throw err;
        }

        const downloadStart = Date.now();
        const deadline = downloadStart + (opts.totalDownloadTimeoutMs || TOTAL_DOWNLOAD_TIMEOUT_MS);
        let maxConcurrency = isLowSpecDevice() ? 1 : 2;
        let totalBytes = 0;
        let loadedBytes = 0;
        let chunksDone = 0;
        let chunksTotal = 0;
        let measuredFirstNetworkChunk = false;

        bgLoading = (async () => {
            try {
                opts.onProgress?.({ phase: 'lib', pct: 2 });
                // Fail fast if the dedicated worker cannot start (module workers / CSP).
                getBgWorker();
                const publicPath = getBgPublicPath();
                const res = await fetch(new URL('resources.json', publicPath));
                if (!res.ok) {
                    const mErr = new Error(
                        `Failed to fetch background removal assets (HTTP ${res.status})`
                    );
                    mErr.bgReason = 'missing-resources';
                    mErr.isNetworkError = false;
                    mErr.lastStatus = res.status;
                    throw mErr;
                }
                const resources = await res.json();
                const wasmKey = detectOrtWasmKey();
                const entries = [resources['/models/small'], resources[wasmKey]].filter(Boolean);
                const chunks = [];
                for (const entry of entries) {
                    for (const c of entry.chunks || []) {
                        chunks.push({
                            url: new URL(c.hash, publicPath).toString(),
                            size: c.offsets ? c.offsets[1] - c.offsets[0] : 0,
                        });
                    }
                }
                chunksTotal = chunks.length;
                totalBytes = chunks.reduce((sum, c) => sum + c.size, 0);
                lastBgProgress = { bytesDone: 0, bytesTotal: totalBytes };
                const cache =
                    typeof caches !== 'undefined'
                        ? await caches.open(BG_MODEL_CACHE).catch(() => null)
                        : null;

                opts.onProgress?.({ phase: 'download', current: 0, total: totalBytes, pct: 0 });
                let cursor = 0;
                async function workerLoop(workerId) {
                    while (cursor < chunks.length) {
                        if (workerId >= maxConcurrency) return;
                        const item = chunks[cursor++];
                        const result = await fetchChunkWithRetry(
                            item.url,
                            item.size,
                            cache,
                            (delta) => {
                                loadedBytes = Math.max(0, loadedBytes + delta);
                                lastBgProgress = { bytesDone: loadedBytes, bytesTotal: totalBytes };
                                const pct = totalBytes
                                    ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100))
                                    : 50;
                                opts.onProgress?.({
                                    phase: 'download',
                                    current: loadedBytes,
                                    total: totalBytes,
                                    pct,
                                });
                            },
                            {
                                firstByteTimeoutMs: opts.firstByteTimeoutMs,
                                stallTimeoutMs: opts.stallTimeoutMs,
                                deadline,
                                onStall: () => {
                                    maxConcurrency = 1;
                                },
                            }
                        );
                        chunksDone += 1;
                        if (!result.fromCache && !measuredFirstNetworkChunk) {
                            measuredFirstNetworkChunk = true;
                            const bps = result.bytes / (result.durationMs / 1000);
                            if (bps < 1024 * 1024) {
                                maxConcurrency = 1;
                            }
                        }
                    }
                }
                const initialWorkers = Math.min(maxConcurrency, chunks.length);
                await Promise.all(
                    Array.from({ length: initialWorkers }, (_, idx) => workerLoop(idx))
                );

                try {
                    localStorage.setItem(BG_MODEL_CACHE_KEY, '1');
                } catch {
                    /* ignore */
                }
                bgReady = true;
                opts.onProgress?.({ phase: 'ready', pct: 100 });
                return true;
            } catch (err) {
                console.error('[nexus-engines] bg model init failed:', err);
                const msg = String(err?.message || err || '');
                const isNetwork =
                    err && typeof err.isNetworkError === 'boolean'
                        ? err.isNetworkError
                        : /network|fetch|Failed to fetch|Load failed|offline|stalled|timed out|abort/i.test(
                              msg
                          );
                const reason = err?.bgReason || (isNetwork ? 'network' : 'unexpected');
                const outErr = isNetwork
                    ? err instanceof Error
                        ? err
                        : new Error(msg)
                    : new Error(`Failed to fetch background removal model: ${msg}`);
                outErr.bgPhase = 'download';
                outErr.elapsedMs = Date.now() - downloadStart;
                outErr.bytesDone = loadedBytes;
                outErr.bytesTotal = totalBytes;
                outErr.sentryContext = {
                    level: isNetwork ? 'warning' : 'error',
                    fingerprint: ['bg-model-download', reason],
                    phase: 'download',
                    bytesDone: loadedBytes,
                    bytesTotal: totalBytes,
                    chunksDone,
                    chunksTotal,
                    elapsedMs: outErr.elapsedMs,
                    concurrency: maxConcurrency,
                    lastStatus: err?.lastStatus || 0,
                };
                throw outErr;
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

    function cancelBackgroundRemoval(reason) {
        if (bgWorker) {
            try {
                bgWorker.terminate();
            } catch {
                /* ignore */
            }
            bgWorker = null;
        }
        bgWorkerFailed = null;
        if (bgPending.size > 0) {
            const msg = reason || 'Background removal cancelled';
            for (const [, pending] of bgPending) {
                const err = new Error(msg);
                err.name = 'AbortError';
                err.bgCancelled = true;
                err.bgPhase = 'processing';
                try {
                    pending.reject(err);
                } catch {
                    /* ignore */
                }
            }
            bgPending.clear();
        }
    }

    /**
     * @param {Blob|File|ImageBitmap} input
     * @param {{ onProgress?: Function, featherPx?: number, maxInputSide?: number, opaque?: boolean, inferenceTimeoutMs?: number }} [opts]
     * @returns {Promise<Blob>} PNG with alpha
     */
    async function removeBackground(input, opts = {}) {
        // Never run two removal jobs at once: cancel any in-flight job first.
        if (bgPending.size > 0) {
            cancelBackgroundRemoval('Background removal cancelled');
        }

        const ok = await ensureBgModel(opts);
        if (!ok) {
            throw bgWorkerFailed || new Error('Background removal model unavailable');
        }

        const lowSpec = isLowSpecDevice();
        const maxSide = opts.maxInputSide || 4096;
        let bmp;
        if (typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) {
            bmp = input;
        } else {
            bmp = await createImageBitmap(input);
        }
        const inputWidth = bmp.width;
        const inputHeight = bmp.height;
        const longSide = Math.max(inputWidth, inputHeight);
        const scale = maxSide && longSide > maxSide ? maxSide / longSide : 1;
        const targetW = Math.max(1, Math.round(inputWidth * scale));
        const targetH = Math.max(1, Math.round(inputHeight * scale));
        const useJpeg =
            opts.opaque === true ||
            (typeof Blob !== 'undefined' &&
                input instanceof Blob &&
                /^image\/jpe?g$/i.test(input.type || ''));

        let image;
        if (
            scale === 1 &&
            typeof Blob !== 'undefined' &&
            input instanceof Blob &&
            (useJpeg || /^image\/(png|webp)$/i.test(input.type || ''))
        ) {
            image = input;
        } else {
            const c = document.createElement('canvas');
            c.width = targetW;
            c.height = targetH;
            const ctx = c.getContext('2d');
            if (ctx) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(bmp, 0, 0, targetW, targetH);
            }
            image = await canvasToBlob(
                c,
                useJpeg ? 'image/jpeg' : 'image/png',
                useJpeg ? 0.92 : undefined
            );
        }
        try {
            bmp.close();
        } catch {
            /* ignore */
        }

        const worker = getBgWorker();
        const id = ++bgReqId;
        const state = { sawDownload: false };
        const inferenceTimeoutMs =
            opts.inferenceTimeoutMs ||
            (lowSpec ? LOW_SPEC_INFERENCE_TIMEOUT_MS : INFERENCE_TIMEOUT_MS);
        const computeStart = Date.now();
        opts.onProgress?.({ phase: 'compute', pct: 0 });

        let rawBlob;
        try {
            rawBlob = await new Promise((resolve, reject) => {
                const timer = setTimeout(() => {
                    const elapsedMs = Date.now() - computeStart;
                    const err = new Error('Background removal processing timed out');
                    err.bgPhase = 'processing';
                    err.bgTimedOut = true;
                    err.elapsedMs = elapsedMs;
                    err.sentryContext = {
                        level: 'warning',
                        fingerprint: ['bg-processing-timeout'],
                        phase: 'processing',
                        elapsedMs,
                        inputWidth,
                        inputHeight,
                        lowSpec,
                        deviceMemory:
                            typeof navigator !== 'undefined' ? (navigator.deviceMemory ?? null) : null,
                        hardwareConcurrency:
                            typeof navigator !== 'undefined'
                                ? (navigator.hardwareConcurrency ?? null)
                                : null,
                    };
                    bgPending.delete(id);
                    cancelBackgroundRemoval('Background removal cancelled');
                    reject(err);
                }, inferenceTimeoutMs);

                bgPending.set(id, {
                    resolve: (blob) => {
                        clearTimeout(timer);
                        resolve(blob);
                    },
                    reject: (err) => {
                        clearTimeout(timer);
                        if (err && typeof err === 'object') {
                            err.bgPhase = err.bgPhase || 'processing';
                            err.elapsedMs = err.elapsedMs ?? Date.now() - computeStart;
                        }
                        reject(err);
                    },
                    onProgress: (info) => {
                        if (info.phase === 'download') state.sawDownload = true;
                        opts.onProgress?.(info);
                    },
                });
                try {
                    worker.postMessage({ type: 'run', id, image });
                } catch (err) {
                    clearTimeout(timer);
                    bgPending.delete(id);
                    reject(err);
                }
            });
        } catch (err) {
            if (err && typeof err === 'object') {
                err.bgPhase = err.bgPhase || 'processing';
                err.elapsedMs = err.elapsedMs ?? Date.now() - computeStart;
            }
            throw err;
        }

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

    async function verifyBgModelCached() {
        if (!isBgModelCached()) return false;
        if (typeof caches === 'undefined') return false;
        try {
            const publicPath = getBgPublicPath();
            const res = await fetch(new URL('resources.json', publicPath));
            if (!res.ok) return false;
            const resources = await res.json();
            const smallChunks = resources?.['/models/small']?.chunks;
            if (!Array.isArray(smallChunks) || smallChunks.length === 0) return false;
            const firstUrl = new URL(smallChunks[0].hash, publicPath).toString();
            const lastUrl = new URL(smallChunks[smallChunks.length - 1].hash, publicPath).toString();
            const cache = await caches.open(BG_MODEL_CACHE);
            const [firstHit, lastHit] = await Promise.all([
                cache.match(firstUrl),
                cache.match(lastUrl),
            ]);
            if (firstHit && lastHit) return true;
        } catch {
            /* fall through and clear stale flag */
        }
        try {
            localStorage.removeItem(BG_MODEL_CACHE_KEY);
        } catch {
            /* ignore */
        }
        return false;
    }

    /**
     * Composite a downscaled transparent cutout onto pure #FFFFFF using the original
     * full-resolution sourceBitmap pixels, applying edge feathering once at full resolution.
     * @param {ImageBitmap} sourceBitmap
     * @param {Blob} cutoutBlob
     * @param {number} [featherPx=2]
     * @returns {Promise<ImageBitmap>}
     */
    async function compositeOnWhiteFullRes(sourceBitmap, cutoutBlob, featherPx = 2) {
        if (!sourceBitmap || !cutoutBlob) {
            return compositeOnWhite(cutoutBlob);
        }
        const sourceW = sourceBitmap.width;
        const sourceH = sourceBitmap.height;
        const cutoutBmp = await createImageBitmap(cutoutBlob);
        const cutoutW = cutoutBmp.width || sourceW;

        let maskCanvas = document.createElement('canvas');
        maskCanvas.width = sourceW;
        maskCanvas.height = sourceH;
        let blurCanvas = null;
        let fgCanvas = null;
        let outCanvas = null;

        try {
            const mctx = maskCanvas.getContext('2d');
            mctx.imageSmoothingEnabled = true;
            mctx.imageSmoothingQuality = 'high';
            mctx.drawImage(cutoutBmp, 0, 0, sourceW, sourceH);
            cutoutBmp.close();

            const scaledFeather =
                featherPx && featherPx > 0 ? featherPx * (sourceW / cutoutW) : 0;
            let activeMask = maskCanvas;
            if (scaledFeather > 0) {
                blurCanvas = document.createElement('canvas');
                blurCanvas.width = sourceW;
                blurCanvas.height = sourceH;
                const bctx = blurCanvas.getContext('2d');
                bctx.filter = `blur(${scaledFeather}px)`;
                bctx.drawImage(maskCanvas, 0, 0);
                maskCanvas.width = 0;
                maskCanvas.height = 0;
                activeMask = blurCanvas;
            }

            fgCanvas = document.createElement('canvas');
            fgCanvas.width = sourceW;
            fgCanvas.height = sourceH;
            const fctx = fgCanvas.getContext('2d');
            fctx.drawImage(sourceBitmap, 0, 0, sourceW, sourceH);
            fctx.globalCompositeOperation = 'destination-in';
            fctx.drawImage(activeMask, 0, 0, sourceW, sourceH);
            activeMask.width = 0;
            activeMask.height = 0;

            outCanvas = document.createElement('canvas');
            outCanvas.width = sourceW;
            outCanvas.height = sourceH;
            const octx = outCanvas.getContext('2d');
            octx.fillStyle = '#FFFFFF';
            octx.fillRect(0, 0, sourceW, sourceH);
            octx.drawImage(fgCanvas, 0, 0);
            fgCanvas.width = 0;
            fgCanvas.height = 0;

            return await createImageBitmap(outCanvas);
        } finally {
            try {
                cutoutBmp.close();
            } catch {
                /* ignore */
            }
            [maskCanvas, blurCanvas, fgCanvas, outCanvas].forEach((c) => {
                if (c) {
                    c.width = 0;
                    c.height = 0;
                }
            });
        }
    }

    NT.ensureBgModel = ensureBgModel;
    NT.removeBackground = removeBackground;
    NT.cancelBackgroundRemoval = cancelBackgroundRemoval;
    NT.isLowSpecDevice = isLowSpecDevice;
    NT.applyAlphaFeather = applyAlphaFeather;
    NT.compositeOnWhite = compositeOnWhite;
    NT.compositeOnWhiteFullRes = compositeOnWhiteFullRes;
    NT.ensureFaceModels = ensureFaceModels;
    NT.detectFace = detectFace;
    NT.detectAllFaces = detectAllFaces;
    NT.isBgModelCached = isBgModelCached;
    NT.verifyBgModelCached = verifyBgModelCached;
    NT.getBgModelDownloadState = () => ({ ...lastBgProgress });
    NT._bgModelCacheKey = BG_MODEL_CACHE_KEY;
    NT._detectOrtWasmKey = detectOrtWasmKey;
    NT._createStallWatchdog = createStallWatchdog;
})();
