#!/usr/bin/env node
/**
 * WCAG AA contrast checks for Phase 4 photo-desk tokens.
 * Fails npm test if text/background pairs drop below 4.5:1 (or 3:1 for text ≥24px).
 *
 * Note: approved light --accent #0A7EA4 is 4.31:1 on #F5F7F8 — adjusted to #09789C.
 */
'use strict';

function hexToRgb(hex) {
    const h = String(hex).replace('#', '').trim();
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const n = parseInt(full, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function relLuminance({ r, g, b }) {
    const toLin = (c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
}

function contrastRatio(fg, bg) {
    const L1 = relLuminance(hexToRgb(fg));
    const L2 = relLuminance(hexToRgb(bg));
    const lighter = Math.max(L1, L2);
    const darker = Math.min(L1, L2);
    return (lighter + 0.05) / (darker + 0.05);
}

/** Values must match redesign.css photo-desk tokens (post-AA adjustments). */
const THEMES = {
    light: {
        bg: '#F5F7F8',
        surface: '#FFFFFF',
        text: '#15212B',
        textMuted: '#4A5862',
        accent: '#09789C', // adjusted from #0A7EA4 (4.31:1 on bg)
        accentHover: '#075E7B',
        success: '#18794E',
        warn: '#B4540A',
        error: '#C0352B',
        primaryBtnText: '#FFFFFF',
    },
    dark: {
        bg: '#0F161C',
        surface: '#17212A',
        text: '#E6ECF0',
        textMuted: '#9AAAB6',
        accent: '#4FB3D6',
        accentHover: '#7CC8E3',
        success: '#4CC38A',
        warn: '#E59A4E',
        error: '#F07167',
        primaryBtnText: '#0F161C',
    },
};

const AA_NORMAL = 4.5;
const AA_LARGE = 3.0;

function checkPair(label, fg, bg, minRatio) {
    const ratio = contrastRatio(fg, bg);
    return { label, fg, bg, ratio, minRatio, ok: ratio + 1e-9 >= minRatio };
}

const results = [];
for (const [themeName, t] of Object.entries(THEMES)) {
    const pairs = [
        ['text on bg', t.text, t.bg, AA_NORMAL],
        ['text on surface', t.text, t.surface, AA_NORMAL],
        ['muted on bg', t.textMuted, t.bg, AA_NORMAL],
        ['muted on surface', t.textMuted, t.surface, AA_NORMAL],
        ['accent on bg (link)', t.accent, t.bg, AA_NORMAL],
        ['accent on surface (link)', t.accent, t.surface, AA_NORMAL],
        ['primary btn text on accent', t.primaryBtnText, t.accent, AA_NORMAL],
        ['success on bg', t.success, t.bg, AA_NORMAL],
        ['warn on bg', t.warn, t.bg, AA_NORMAL],
        ['error on bg', t.error, t.bg, AA_NORMAL],
        ['accent large text on bg', t.accent, t.bg, AA_LARGE],
    ];
    for (const [label, fg, bg, min] of pairs) {
        results.push(checkPair(`${themeName}: ${label}`, fg, bg, min));
    }
}

const failed = results.filter((r) => !r.ok);
const worst = [...results].sort((a, b) => a.ratio - b.ratio).slice(0, 6);
console.log('Contrast check (lowest ratios):');
worst.forEach((r) => {
    console.log(
        `  ${r.ok ? '✓' : '✗'} ${r.label}: ${r.ratio.toFixed(2)}:1 (need ${r.minRatio}:1) ${r.fg} on ${r.bg}`
    );
});
console.log('Note: light --accent adjusted #0A7EA4 → #09789C for AA on --bg');

if (failed.length) {
    console.error(`check-contrast: FAILED ${failed.length} pair(s)`);
    failed.forEach((r) => {
        console.error(`  ${r.label}: ${r.ratio.toFixed(2)}:1 < ${r.minRatio}:1 (${r.fg} on ${r.bg})`);
    });
    process.exit(1);
}

console.log('check-contrast: OK — all AA pairs pass');
module.exports = { THEMES, contrastRatio };
