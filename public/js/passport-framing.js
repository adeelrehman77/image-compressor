/**
 * Pure framing / clamp maths for ID Photo Studio.
 * Browser: window.NexusPassportFraming ; Node: module.exports
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.NexusPassportFraming = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    /**
     * Clamp zoom/pan so the drawn image covers the destination (cover mode),
     * or — when whiteBackground — allow white fill on sides/top but never a
     * white band below the subject (bottom edge of image must reach frame bottom).
     *
     * zoom is a multiplier on the cover scale (min 1).
     *
     * @returns {{ zoom: number, panX: number, panY: number, x: number, y: number, drawW: number, drawH: number, coverScale: number }}
     */
    function clampCoverTransform({
        srcW,
        srcH,
        destW,
        destH,
        zoom,
        panX,
        panY,
        whiteBackground,
    }) {
        const coverScale = Math.max(destW / srcW, destH / srcH);
        const z = Math.max(1, Number(zoom) || 1);
        const drawW = srcW * coverScale * z;
        const drawH = srcH * coverScale * z;
        let x = (destW - drawW) / 2 + (Number(panX) || 0);
        let y = (destH - drawH) / 2 + (Number(panY) || 0);

        if (!whiteBackground) {
            // Full cover: no blank edges
            if (drawW >= destW) {
                x = Math.min(0, Math.max(destW - drawW, x));
            } else {
                x = (destW - drawW) / 2;
            }
            if (drawH >= destH) {
                y = Math.min(0, Math.max(destH - drawH, y));
            } else {
                y = (destH - drawH) / 2;
            }
        } else {
            // White fill OK on sides/top; never leave white below the image
            y = Math.min(y, 0);
            y = Math.max(y, destH - drawH);
        }

        const outPanX = x - (destW - drawW) / 2;
        const outPanY = y - (destH - drawH) / 2;
        return {
            zoom: z,
            panX: outPanX,
            panY: outPanY,
            x,
            y,
            drawW,
            drawH,
            coverScale,
        };
    }

    /**
     * Auto-frame from face box + eye midpoint.
     *
     * face-api TinyFace boxes run roughly eyebrows → chin. Estimated crown
     * (top of hair) = faceBox.top − 0.5 × faceBox.height.
     *
     * @param {{
     *   srcW: number, srcH: number, destW: number, destH: number,
     *   faceBox: { x: number, y: number, width: number, height: number },
     *   eyeMidX: number,
     *   headShare?: number,
     *   crownInset?: number,
     *   whiteBackground?: boolean
     * }} opts
     * @returns {{ zoom: number, panX: number, panY: number, insufficientHeadroom: boolean }}
     */
    function computeAutoFrame(opts) {
        const srcW = opts.srcW;
        const srcH = opts.srcH;
        const destW = opts.destW;
        const destH = opts.destH;
        const box = opts.faceBox;
        const eyeMidX = opts.eyeMidX;
        const headShare = opts.headShare != null ? opts.headShare : 0.75;
        const crownInset = opts.crownInset != null ? opts.crownInset : 0.09;
        const whiteBackground = !!opts.whiteBackground;

        const crownY = box.y - 0.5 * box.height;
        const chinY = box.y + box.height;
        const crownToChin = Math.max(1, chinY - crownY);

        const coverScale = Math.max(destW / srcW, destH / srcH);
        // Desired scale so crown→chin occupies headShare of frame height
        const targetScale = (headShare * destH) / crownToChin;
        let zoom = targetScale / coverScale;
        if (zoom < 1) zoom = 1;

        const drawScale = coverScale * zoom;
        const crownDestY = crownInset * destH;
        let y = crownDestY - crownY * drawScale;
        let x = destW / 2 - eyeMidX * drawScale;

        const panX = x - (destW - srcW * drawScale) / 2;
        const panY = y - (destH - srcH * drawScale) / 2;

        let insufficientHeadroom = false;
        if (!whiteBackground && crownY < 0) {
            insufficientHeadroom = true;
        }

        const clamped = clampCoverTransform({
            srcW,
            srcH,
            destW,
            destH,
            zoom,
            panX,
            panY,
            whiteBackground,
        });

        // If we had to push the image down (crown wanted above frame) without white BG
        if (!whiteBackground) {
            const idealY = crownDestY - crownY * clamped.coverScale * clamped.zoom;
            if (idealY > clamped.y + 0.5) insufficientHeadroom = true;
        }

        return {
            zoom: clamped.zoom,
            panX: clamped.panX,
            panY: clamped.panY,
            insufficientHeadroom,
        };
    }

    return { clampCoverTransform, computeAutoFrame };
});
