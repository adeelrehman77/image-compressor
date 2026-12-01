/**
 * Spec-line + summary copy for the Image Compressor panel.
 * Browser: window.NexusCompressPanelCopy ; Node: module.exports
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.NexusCompressPanelCopy = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const BALANCED = {
        id: 'balanced',
        quality: 80,
        format: 'auto',
        maxWidth: null,
        maxHeight: null,
        targetSizeKb: null,
        scalePercent: 100,
        aspectRatio: '',
    };

    function formatName(format) {
        const f = String(format || 'auto').toLowerCase();
        if (f === 'image/jpeg' || f === 'jpeg' || f === 'jpg') return 'JPEG';
        if (f === 'image/webp' || f === 'webp') return 'WebP';
        if (f === 'image/avif' || f === 'avif') return 'AVIF';
        if (f === 'image/png' || f === 'png') return 'PNG';
        return 'AUTO';
    }

    /**
     * Spec line under each radiogroup row.
     * Rule: "<FORMAT>, under <targetSizeKb> KB" when target set;
     * else "<FORMAT>, up to <maxWidth> px"; else Balanced line.
     */
    function generateSpecLine(preset, opts) {
        const t = (opts && opts.t) || ((k, v, fb) => fb);
        if (!preset || preset.id === 'balanced' || opts?.balanced) {
            return t('compressSpecBalanced', null, 'Much smaller, still sharp');
        }
        if (preset.id === 'custom' || opts?.custom) {
            return t('compressSpecCustom', null, 'Pick size, format and quality');
        }
        const fmt = formatName(preset.format);
        if (preset.targetSizeKb) {
            return t(
                'compressSpecUnderKb',
                { format: fmt, kb: preset.targetSizeKb },
                `${fmt}, under ${preset.targetSizeKb} KB`
            );
        }
        if (preset.maxWidth) {
            return t(
                'compressSpecUpToPx',
                { format: fmt, px: preset.maxWidth },
                `${fmt}, up to ${preset.maxWidth} px`
            );
        }
        return t('compressSpecBalanced', null, 'Much smaller, still sharp');
    }

    /**
     * Live summary under the radiogroup from effective settings.
     */
    function generateSummary(settings, opts) {
        const t = (opts && opts.t) || ((k, v, fb) => fb);
        const format = settings?.format || 'auto';
        const quality = Math.round(Number(settings?.qualityUi ?? settings?.quality * 100 ?? 80));
        const target = settings?.targetSizeKb ? Number(settings.targetSizeKb) : null;
        const maxWidth = settings?.maxWidth ? Number(settings.maxWidth) : null;
        const fmt = formatName(format);
        const isAuto = !format || format === 'auto';

        if (target) {
            if (isAuto) {
                return t(
                    'compressSummaryAutoUnderKb',
                    { kb: target },
                    `Each image keeps its format and will be saved under ${target} KB.`
                );
            }
            return t(
                'compressSummaryFormatUnderKb',
                { format: fmt, kb: target },
                `Each image will be saved as a ${fmt} under ${target} KB.`
            );
        }

        if (isAuto) {
            return t(
                'compressSummaryAutoQuality',
                { q: quality },
                `Each image keeps its format and is saved at about ${quality}% quality.`
            );
        }

        if (maxWidth) {
            return t(
                'compressSummaryFormatMaxWidth',
                { format: fmt, px: maxWidth },
                `Each image will be saved as ${fmt}, at most ${maxWidth} px wide.`
            );
        }

        return t(
            'compressSummaryFormatQuality',
            { format: fmt, q: quality },
            `Each image will be saved as ${fmt} at about ${quality}% quality.`
        );
    }

    function normNum(v) {
        if (v == null || v === '') return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }

    function settingsSnapshot(s) {
        return {
            quality: normNum(s.qualityUi ?? (s.quality <= 1 ? Math.round(s.quality * 100) : s.quality)) || 80,
            format: s.format || 'auto',
            maxWidth: normNum(s.maxWidth),
            maxHeight: normNum(s.maxHeight),
            targetSizeKb: normNum(s.targetSizeKb),
        };
    }

    function sameSnap(a, b) {
        return (
            a.quality === b.quality &&
            a.format === b.format &&
            a.maxWidth === b.maxWidth &&
            a.maxHeight === b.maxHeight &&
            a.targetSizeKb === b.targetSizeKb
        );
    }

    /**
     * Match loaded settings to a compress-for id, or 'custom'.
     */
    function matchCompressFor(settings, presets) {
        const snap = settingsSnapshot(settings);
        const balancedSnap = settingsSnapshot(BALANCED);
        if (sameSnap(snap, balancedSnap)) return 'balanced';
        const list = presets || {};
        for (const id of Object.keys(list)) {
            if (sameSnap(snap, settingsSnapshot(list[id]))) return id;
        }
        return 'custom';
    }

    return {
        BALANCED,
        formatName,
        generateSpecLine,
        generateSummary,
        matchCompressFor,
        settingsSnapshot,
    };
});
