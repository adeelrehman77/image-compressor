/**
 * Pure background white/chroma check for Photo Checker.
 * Works in browser (window.NexusPhotoBgAnalyze) and Node (module.exports).
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) root.NexusPhotoBgAnalyze = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const MIN_SAMPLES = 30;
    const MIN_REGION_PX = 4;
    const PASS_MEAN = 225;
    const PASS_CHROMA = 14;
    const PASS_STD = 18;
    const WARN_MEAN_LO = 150;
    const WARN_MEAN_HI = 224;
    const WARN_CHROMA_LO = 15;
    const WARN_CHROMA_HI = 30;
    const WARN_STD_LO = 19;
    const WARN_STD_HI = 35;

    /**
     * @param {{ width: number, height: number, data: ArrayLike<number> }} imageData
     * @param {{ x: number, y: number, width: number, height: number }} faceBox
     * @returns {{ status: 'pass'|'warn'|'skip', warnKind: 'light'|'dark'|null, mean: number, chroma: number, stdDev: number }}
     */
    function analyzeBackground(imageData, faceBox) {
        const w = imageData?.width | 0;
        const h = imageData?.height | 0;
        const data = imageData?.data;
        if (!w || !h || !data || !faceBox) {
            return { status: 'skip', warnKind: null, mean: 0, chroma: 0, stdDev: 0 };
        }

        const pad = Math.max(8, Math.round(Math.min(w, h) * 0.02));
        const fx = Number(faceBox.x) || 0;
        const fy = Number(faceBox.y) || 0;
        const fw = Math.max(0, Number(faceBox.width) || 0);
        const fh = Math.max(0, Number(faceBox.height) || 0);
        const chinY = fy + fh;
        const ex0 = fx - pad;
        const ey0 = fy - pad;
        const ex1 = fx + fw + pad;
        const ey1 = fy + fh + pad;

        const luminances = [];
        const chromas = [];
        const step = Math.max(2, Math.round(Math.min(w, h) / 50));

        function pushSample(x, y) {
            if (x < 0 || y < 0 || x >= w || y >= h) return;
            if (y >= chinY) return;
            if (x >= ex0 && x <= ex1 && y >= ey0 && y <= ey1) return;
            const i = (Math.floor(y) * w + Math.floor(x)) * 4;
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            luminances.push(0.299 * r + 0.587 * g + 0.114 * b);
            chromas.push(Math.max(r, g, b) - Math.min(r, g, b));
        }

        // Above the head (top of image → face top)
        const headTop = Math.max(0, Math.min(h, fy));
        for (let y = 0; y < headTop; y += step) {
            for (let x = 0; x < w; x += step) pushSample(x, y);
        }

        // Left of face, top → chin
        if (fx >= MIN_REGION_PX) {
            for (let y = 0; y < chinY && y < h; y += step) {
                for (let x = 0; x < fx; x += step) pushSample(x, y);
            }
        }

        // Right of face, top → chin
        const rightStart = fx + fw;
        if (w - rightStart >= MIN_REGION_PX) {
            for (let y = 0; y < chinY && y < h; y += step) {
                for (let x = rightStart; x < w; x += step) pushSample(x, y);
            }
        }

        if (luminances.length < MIN_SAMPLES) {
            return { status: 'skip', warnKind: null, mean: 0, chroma: 0, stdDev: 0 };
        }

        const mean = luminances.reduce((a, b) => a + b, 0) / luminances.length;
        const chroma = chromas.reduce((a, b) => a + b, 0) / chromas.length;
        const variance = luminances.reduce((a, lum) => a + (lum - mean) * (lum - mean), 0) / luminances.length;
        const stdDev = Math.sqrt(variance);

        if (mean >= PASS_MEAN && chroma <= PASS_CHROMA && stdDev <= PASS_STD) {
            return { status: 'pass', warnKind: null, mean, chroma, stdDev };
        }

        const softWarn =
            (mean >= WARN_MEAN_LO && mean <= WARN_MEAN_HI) ||
            (chroma >= WARN_CHROMA_LO && chroma <= WARN_CHROMA_HI) ||
            (stdDev >= WARN_STD_LO && stdDev <= WARN_STD_HI);

        if (softWarn) {
            return { status: 'warn', warnKind: 'light', mean, chroma, stdDev };
        }

        return { status: 'warn', warnKind: 'dark', mean, chroma, stdDev };
    }

    return {
        analyzeBackground,
        THRESHOLDS: {
            PASS_MEAN,
            PASS_CHROMA,
            PASS_STD,
            WARN_MEAN_LO,
            WARN_MEAN_HI,
            WARN_CHROMA_LO,
            WARN_CHROMA_HI,
            WARN_STD_LO,
            WARN_STD_HI,
            MIN_SAMPLES,
        },
    };
});
