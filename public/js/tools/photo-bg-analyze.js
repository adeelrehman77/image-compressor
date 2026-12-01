/**
 * Pure background white/chroma check for Photo Checker.
 * Works in browser (window.NexusPhotoBgAnalyze) and Node (module.exports).
 *
 * face-api TinyFace boxes start near the eyebrows (not the crown). Sampling
 * "above the face box" therefore hits hair. We expand the exclusion region
 * upward by 0.6× face height and sideways by 0.25× face width, then sample
 * only true background: the top band above that head region and the side
 * columns outside it, never below the chin line.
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
    // 225 (not 215): #DCDCDC (lum≈220) must warn per fixtures; 215 would count it as white.
    const WHITE_LUM = 225;
    const WHITE_CHROMA = 18;
    const WHITE_SHARE_PASS = 0.85;
    const WARN_MEDIAN_LO = 150;

    function median(arr) {
        if (!arr.length) return 0;
        const s = arr.slice().sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    }

    /**
     * @param {{ width: number, height: number, data: ArrayLike<number> }} imageData
     * @param {{ x: number, y: number, width: number, height: number }} faceBox
     * @returns {{
     *   status: 'pass'|'warn'|'skip',
     *   warnKind: 'light'|'dark'|null,
     *   mean: number,
     *   chroma: number,
     *   stdDev: number,
     *   whiteShare: number,
     *   medianLum: number,
     *   medianChroma: number
     * }}
     */
    function analyzeBackground(imageData, faceBox) {
        const empty = {
            status: 'skip',
            warnKind: null,
            mean: 0,
            chroma: 0,
            stdDev: 0,
            whiteShare: 0,
            medianLum: 0,
            medianChroma: 0,
        };
        const w = imageData?.width | 0;
        const h = imageData?.height | 0;
        const data = imageData?.data;
        if (!w || !h || !data || !faceBox) return empty;

        const pad = Math.max(8, Math.round(Math.min(w, h) * 0.02));
        const fx = Number(faceBox.x) || 0;
        const fy = Number(faceBox.y) || 0;
        const fw = Math.max(0, Number(faceBox.width) || 0);
        const fh = Math.max(0, Number(faceBox.height) || 0);
        const chinY = fy + fh;

        // Estimated head region (excludes hair above eyebrows + side hair)
        const headTop = fy - 0.6 * fh;
        const headLeft = fx - 0.25 * fw;
        const headRight = fx + fw + 0.25 * fw;
        const ex0 = headLeft - pad;
        const ey0 = headTop - pad;
        const ex1 = headRight + pad;
        const ey1 = chinY + pad;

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

        // Top band above the estimated head region
        const topBandEnd = Math.max(0, Math.min(h, Math.floor(ey0)));
        for (let y = 0; y < topBandEnd; y += step) {
            for (let x = 0; x < w; x += step) pushSample(x, y);
        }

        // Side columns outside the head region, top → chin
        const leftEnd = Math.max(0, Math.min(w, Math.floor(ex0)));
        if (leftEnd >= 1) {
            for (let y = 0; y < chinY && y < h; y += step) {
                for (let x = 0; x < leftEnd; x += step) pushSample(x, y);
            }
        }
        const rightStart = Math.max(0, Math.min(w, Math.ceil(ex1)));
        if (w - rightStart >= 1) {
            for (let y = 0; y < chinY && y < h; y += step) {
                for (let x = rightStart; x < w; x += step) pushSample(x, y);
            }
        }

        if (luminances.length < MIN_SAMPLES) return empty;

        const mean = luminances.reduce((a, b) => a + b, 0) / luminances.length;
        const chroma = chromas.reduce((a, b) => a + b, 0) / chromas.length;
        const variance =
            luminances.reduce((a, lum) => a + (lum - mean) * (lum - mean), 0) / luminances.length;
        const stdDev = Math.sqrt(variance);
        const medianLum = median(luminances);
        const medianChroma = median(chromas);
        let whiteCount = 0;
        for (let i = 0; i < luminances.length; i += 1) {
            if (luminances[i] >= WHITE_LUM && chromas[i] <= WHITE_CHROMA) whiteCount += 1;
        }
        const whiteShare = whiteCount / luminances.length;

        if (whiteShare >= WHITE_SHARE_PASS) {
            return {
                status: 'pass',
                warnKind: null,
                mean,
                chroma,
                stdDev,
                whiteShare,
                medianLum,
                medianChroma,
            };
        }

        if (medianLum >= WARN_MEDIAN_LO) {
            return {
                status: 'warn',
                warnKind: 'light',
                mean,
                chroma,
                stdDev,
                whiteShare,
                medianLum,
                medianChroma,
            };
        }

        return {
            status: 'warn',
            warnKind: 'dark',
            mean,
            chroma,
            stdDev,
            whiteShare,
            medianLum,
            medianChroma,
        };
    }

    return {
        analyzeBackground,
        THRESHOLDS: {
            MIN_SAMPLES,
            WHITE_LUM,
            WHITE_CHROMA,
            WHITE_SHARE_PASS,
            WARN_MEDIAN_LO,
        },
    };
});
