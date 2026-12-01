const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { writeTestImage } = require('./scripts/test-fixtures');
const { isIgnoredExternal } = require('./scripts/test-ignore-external');
const { analyzeBackground } = require('./public/js/tools/photo-bg-analyze.js');
const {
    clampCoverTransform,
    computeAutoFrame,
} = require('./public/js/passport-framing.js');
const {
    generateSpecLine,
    generateSummary,
    BALANCED,
} = require('./public/js/compress-panel-copy.js');

const PORT = process.env.TEST_PORT || 3099;
const DIST = path.join(__dirname, 'dist');
const TEST_IMAGE = path.join(__dirname, 'test-image.jpg');

/** Fail if UI-facing copy still contains emoji (Extended_Pictographic / regional indicators). */
function assertNoEmojiInUiCopy() {
    // Extended_Pictographic + regional indicators (flags). Ignore © ® ™ text symbols.
    const emojiRe = /\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]/gu;
    const ignoreSym = /[©®™]/g;
    const hits = [];

    function scanText(label, text) {
        if (!text) return;
        const m = text.replace(ignoreSym, '').match(emojiRe);
        if (m && m.length) hits.push(`${label}: ${[...new Set(m)].join(' ')}`);
    }

    const i18nPath = path.join(__dirname, 'public/js/i18n.js');
    const i18nSrc = fs.readFileSync(i18nPath, 'utf8');
    // Evaluate string values roughly: '...' / "..." after keys inside en/ar objects
    const strRe = /:\s*(['"`])([\s\S]*?)\1/g;
    let sm;
    while ((sm = strRe.exec(i18nSrc)) !== null) {
        scanText('i18n.js', sm[2]);
    }

    function stripScriptsStyles(html) {
        return html
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<!--[\s\S]*?-->/g, ' ');
    }

    function visibleText(html) {
        const cleaned = stripScriptsStyles(html)
            .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&[a-z]+;/gi, ' ')
            .replace(/\s+/g, ' ');
        return cleaned;
    }

    const distFiles = [
        path.join(DIST, 'index.html'),
        path.join(DIST, 'ar/index.html'),
    ];
    const toolsDir = path.join(DIST, 'tools');
    if (fs.existsSync(toolsDir)) {
        for (const slug of fs.readdirSync(toolsDir)) {
            const p = path.join(toolsDir, slug, 'index.html');
            if (fs.existsSync(p)) distFiles.push(p);
        }
    }
    for (const file of distFiles) {
        if (!fs.existsSync(file)) {
            hits.push(`missing ${path.relative(__dirname, file)}`);
            continue;
        }
        scanText(path.relative(__dirname, file), visibleText(fs.readFileSync(file, 'utf8')));
    }

    if (hits.length) {
        console.error('Emoji found in UI copy (Phase 4 forbids emoji chrome):');
        hits.slice(0, 40).forEach((h) => console.error('  ', h));
        if (hits.length > 40) console.error(`  …and ${hits.length - 40} more`);
        process.exit(1);
    }
    console.log('Emoji UI copy check passed.');
}

function createTestImage() {
    return writeTestImage(TEST_IMAGE);
}

assertNoEmojiInUiCopy();

/** Every EN i18n key must have a non-empty AR value that is not identical (allow-list excepted). */
function assertI18nParity() {
    const vm = require('vm');
    const i18nPath = path.join(__dirname, 'public/js/i18n.js');
    const src = fs.readFileSync(i18nPath, 'utf8');
    const end = src.indexOf('window.__NEXUS_I18N_META');
    const sandbox = { window: {} };
    vm.runInNewContext(end > 0 ? src.slice(0, end) : src, sandbox);
    const { en, ar } = sandbox.window.__NEXUS_I18N || {};
    if (!en || !ar) {
        console.error('i18n parity: missing en/ar objects');
        process.exit(1);
    }
    const allowExact = new Set([
        'NexusCompress',
        'JPEG',
        'PNG',
        'WebP',
        'AVIF',
        'HEIC',
        'HEIF',
        'PDF',
        'SVG',
        'KB',
        'MB',
        'px',
        'mm',
        'ICA',
        'MOHRE',
        'RTA',
        'OCI',
        'VFS',
        'A4',
        'EN',
        'English',
        'العربية',
        'ع',
        'Passport Seva Digital',
        'OCI / e-Visa / VFS',
        '1:1',
        '4:3',
        '3:2',
        '16:9',
        '9:16',
        '100',
    ]);
    function allowedIdentical(val) {
        const s = String(val).trim();
        if (!s) return true; // both empty OK (badge placeholders)
        if (allowExact.has(s)) return true;
        // Allow strings composed only of allow-list tokens, numbers, and punctuation.
        const stripped = s
            .replace(/NexusCompress|JPEG|PNG|WebP|AVIF|HEIC|HEIF|PDF|SVG|KB|MB|px|mm|ICA|MOHRE|RTA|OCI|VFS|UAE|A4|OCR|DPI|ZIP|Ctrl|⌘/g, '')
            .replace(/[0-9×xX\s·.,:;(){}\/%+\-–—'"«»?¿!¡#@_\[\]\\|<>/=~`]/g, '');
        return stripped.length === 0;
    }
    const bad = [];
    for (const key of Object.keys(en)) {
        if (!(key in ar)) {
            bad.push(`${key}: missing in ar`);
            continue;
        }
        const ev = en[key];
        const av = ar[key];
        if (String(ev).trim() === '' && String(av).trim() === '') continue;
        if (String(av).trim() === '' && String(ev).trim() !== '') {
            bad.push(`${key}: empty in ar`);
            continue;
        }
        if (av === ev && !allowedIdentical(ev)) {
            bad.push(`${key}: identical to en (${JSON.stringify(String(ev).slice(0, 60))})`);
        }
    }
    if (bad.length) {
        console.error('i18n parity failed:');
        bad.slice(0, 60).forEach((b) => console.error('  ', b));
        if (bad.length > 60) console.error(`  …and ${bad.length - 60} more`);
        process.exit(1);
    }
    console.log(`i18n parity check passed (${Object.keys(en).length} keys).`);
}

/** Fail if public/js assigns innerHTML/insertAdjacentHTML from i18n lookups or file-name vars. */
function assertNoUnsafeI18nHtml() {
    const jsRoot = path.join(__dirname, 'public/js');
    const hits = [];
    function walk(dir) {
        for (const name of fs.readdirSync(dir)) {
            const p = path.join(dir, name);
            const st = fs.statSync(p);
            if (st.isDirectory()) walk(p);
            else if (/\.(js|mjs)$/.test(name)) scan(p);
        }
    }
    function scan(file) {
        const rel = path.relative(__dirname, file);
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            const trimmed = line.trim();
            if (!/(innerHTML|insertAdjacentHTML)\s*=/.test(trimmed) && !/\.insertAdjacentHTML\s*\(/.test(trimmed)) {
                return;
            }
            // Allowed: clearing, static markup literals without i18n calls, sprite icons.
            if (/innerHTML\s*=\s*['"`]\s*['"`]/.test(trimmed)) return;
            if (/innerHTML\s*=\s*['"`]</.test(trimmed) && !(/__NEXUS_T|__NEXUS_TF|\.tf\s*\(|tf\s*\(/.test(trimmed))) {
                // static HTML string — OK unless it embeds tf()/i18n
                if (!/\$\{[^}]*(tf|__NEXUS_T)/.test(trimmed)) return;
            }
            if (/insertAdjacentHTML\s*\(\s*['"][^'"]+['"]\s*,\s*['"`]</.test(trimmed) && !(/__NEXUS_T|tf\s*\(/.test(trimmed))) {
                return;
            }
            // Flag i18n-driven or variable RHS that looks like translated content.
            // locale-ui.js applies trusted data-i18n-html keys — that is the only allowed HTML i18n path.
            if (rel.replace(/\\/g, '/').endsWith('public/js/locale-ui.js')) return;
            if (
                /__NEXUS_T|__NEXUS_TF|\btf\s*\(/.test(trimmed) ||
                /\.includes\s*\(\s*['"]<bdi/.test(trimmed)
            ) {
                hits.push(`${rel}:${i + 1}: ${trimmed.slice(0, 140)}`);
            }
        });
    }
    walk(jsRoot);
    if (hits.length) {
        console.error('Unsafe i18n/HTML assignments found:');
        hits.forEach((h) => console.error('  ', h));
        process.exit(1);
    }
    console.log('Unsafe i18n HTML assignment check passed.');
}

assertI18nParity();
assertNoUnsafeI18nHtml();

function fillRect(data, w, h, x0, y0, x1, y1, rgb) {
    const [r, g, b] = rgb;
    for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
            if (x < 0 || y < 0 || x >= w || y >= h) continue;
            const i = (y * w + x) * 4;
            data[i] = r;
            data[i + 1] = g;
            data[i + 2] = b;
            data[i + 3] = 255;
        }
    }
}

function makeImage(w, h, paint) {
    const data = new Uint8ClampedArray(w * h * 4);
    paint(data, w, h);
    return { width: w, height: h, data };
}

function hexRgb(hex) {
    const h = hex.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function paintHairAndShirt(data, w, h, faceBox, wallRgb, shirtRgb) {
    fillRect(data, w, h, 0, 0, w, h, wallRgb);
    // Dark hair block above the face box, reaching 0.5 × face height upward
    const hairTop = Math.floor(faceBox.y - 0.5 * faceBox.height);
    fillRect(
        data,
        w,
        h,
        Math.floor(faceBox.x),
        Math.max(0, hairTop),
        Math.floor(faceBox.x + faceBox.width),
        Math.floor(faceBox.y),
        [30, 30, 30]
    );
    // Shirt below the chin
    const chinY = Math.floor(faceBox.y + faceBox.height);
    fillRect(data, w, h, 0, chinY, w, h, shirtRgb);
}

function runBackgroundFixtures() {
    const W = 100;
    const H = 120;
    // Face centred; chinY = 70
    const faceBox = { x: 30, y: 20, width: 40, height: 50 };

    const fixtures = [
        {
            name: 'white wall #FFFFFF + dark shirt',
            expect: 'pass',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#FFFFFF'), [40, 40, 40]),
        },
        {
            name: 'white wall #FFFFFF + white shirt',
            expect: 'pass',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#FFFFFF'), hexRgb('#FFFFFF')),
        },
        {
            name: 'off-white #F4F4F2',
            expect: 'pass',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#F4F4F2'), [40, 40, 40]),
        },
        {
            name: 'white wall with light vignetting',
            expect: 'pass',
            paint: (data, w, h) => {
                // Corners 235, centre 255
                for (let y = 0; y < h; y += 1) {
                    for (let x = 0; x < w; x += 1) {
                        const nx = (x / (w - 1)) * 2 - 1;
                        const ny = (y / (h - 1)) * 2 - 1;
                        const r = Math.min(1, Math.sqrt(nx * nx + ny * ny));
                        const v = Math.round(255 - r * 20);
                        const i = (y * w + x) * 4;
                        data[i] = v;
                        data[i + 1] = v;
                        data[i + 2] = v;
                        data[i + 3] = 255;
                    }
                }
                const hairTop = Math.floor(faceBox.y - 0.5 * faceBox.height);
                fillRect(
                    data,
                    w,
                    h,
                    Math.floor(faceBox.x),
                    Math.max(0, hairTop),
                    Math.floor(faceBox.x + faceBox.width),
                    Math.floor(faceBox.y),
                    [30, 30, 30]
                );
                const chinY = Math.floor(faceBox.y + faceBox.height);
                fillRect(data, w, h, 0, chinY, w, h, [40, 40, 40]);
            },
        },
        {
            name: 'light grey #DCDCDC',
            expect: 'warn',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#DCDCDC'), [40, 40, 40]),
        },
        {
            name: 'mid grey #BABCC5 (owner wall)',
            expect: 'warn',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#BABCC5'), [40, 40, 40]),
        },
        {
            name: 'beige #E8DCC8',
            expect: 'warn',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#E8DCC8'), [40, 40, 40]),
        },
        {
            name: 'light blue #CFE3F5',
            expect: 'warn',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#CFE3F5'), [40, 40, 40]),
        },
        {
            name: 'dark #404040',
            expect: 'warn',
            paint: (data, w, h) =>
                paintHairAndShirt(data, w, h, faceBox, hexRgb('#404040'), [20, 20, 20]),
        },
        {
            name: 'white wall with strong side shadow',
            expect: 'warn',
            paint: (data, w, h) => {
                fillRect(data, w, h, 0, 0, Math.floor(w / 2), h, hexRgb('#FFFFFF'));
                fillRect(data, w, h, Math.floor(w / 2), 0, w, h, hexRgb('#B4B4B4'));
                const hairTop = Math.floor(faceBox.y - 0.5 * faceBox.height);
                fillRect(
                    data,
                    w,
                    h,
                    Math.floor(faceBox.x),
                    Math.max(0, hairTop),
                    Math.floor(faceBox.x + faceBox.width),
                    Math.floor(faceBox.y),
                    [30, 30, 30]
                );
                const chinY = Math.floor(faceBox.y + faceBox.height);
                fillRect(data, w, h, 0, chinY, w, h, [40, 40, 40]);
            },
        },
        {
            name: 'hair touching top edge, white side walls',
            expect: 'pass',
            paint: (data, w, h) => {
                fillRect(data, w, h, 0, 0, w, h, hexRgb('#FFFFFF'));
                // Hair from y=0 down into the face box (top band empty; sides decide)
                fillRect(
                    data,
                    w,
                    h,
                    Math.floor(faceBox.x),
                    0,
                    Math.floor(faceBox.x + faceBox.width),
                    Math.floor(faceBox.y),
                    [30, 30, 30]
                );
                const chinY = Math.floor(faceBox.y + faceBox.height);
                fillRect(data, w, h, 0, chinY, w, h, [40, 40, 40]);
            },
        },
    ];

    const readings = [];
    for (const fx of fixtures) {
        const img = makeImage(W, H, fx.paint);
        const result = analyzeBackground(img, faceBox);
        readings.push({ name: fx.name, expect: fx.expect, ...result });
        if (result.status !== fx.expect) {
            throw new Error(
                `Background fixture failed: ${fx.name} expected ${fx.expect}, got ${result.status} ` +
                    `(mean=${result.mean.toFixed(1)}, medianLum=${result.medianLum.toFixed(1)}, ` +
                    `whiteShare=${result.whiteShare.toFixed(3)}, warnKind=${result.warnKind})`
            );
        }
    }
    console.log('Background fixture readings:');
    readings.forEach((r) => {
        console.log(
            `  ${r.name}: status=${r.status}` +
                (r.warnKind ? `/${r.warnKind}` : '') +
                ` mean=${r.mean.toFixed(1)} medianLum=${r.medianLum.toFixed(1)}` +
                ` medianChroma=${r.medianChroma.toFixed(1)} whiteShare=${r.whiteShare.toFixed(3)}`
        );
    });
    console.log('Background fixture tests passed (11/11).');
    return readings;
}

function runFramingUnitTests() {
    // Cover clamp: no blank edges when whiteBackground is off
    const cover = clampCoverTransform({
        srcW: 1000,
        srcH: 800,
        destW: 413,
        destH: 531,
        zoom: 1,
        panX: -5000,
        panY: -5000,
        whiteBackground: false,
    });
    if (cover.x > 0 || cover.y > 0) {
        throw new Error(`cover clamp left blank edge: x=${cover.x} y=${cover.y}`);
    }
    if (cover.x + cover.drawW < 413 - 0.5 || cover.y + cover.drawH < 531 - 0.5) {
        throw new Error(
            `cover clamp does not fill dest: x=${cover.x} y=${cover.y} draw=${cover.drawW}x${cover.drawH}`
        );
    }
    if (cover.zoom < 1) throw new Error('zoom minimum must be 1 (cover)');

    // Pan limits
    const panMax = clampCoverTransform({
        srcW: 1000,
        srcH: 1200,
        destW: 400,
        destH: 500,
        zoom: 2,
        panX: 9999,
        panY: 9999,
        whiteBackground: false,
    });
    if (panMax.x > 0 || panMax.y > 0) {
        throw new Error(`pan max left blank: x=${panMax.x} y=${panMax.y}`);
    }

    // Zoom cannot go below cover
    const zoomLow = clampCoverTransform({
        srcW: 800,
        srcH: 1000,
        destW: 350,
        destH: 450,
        zoom: 0.2,
        panX: 0,
        panY: 0,
        whiteBackground: false,
    });
    if (zoomLow.zoom !== 1) throw new Error(`expected zoom clamp to 1, got ${zoomLow.zoom}`);

    // White-background exception: sides/top may show white; never white below subject
    const white = clampCoverTransform({
        srcW: 400,
        srcH: 500,
        destW: 350,
        destH: 450,
        zoom: 1.2,
        panX: 0,
        panY: -200,
        whiteBackground: true,
    });
    if (white.y + white.drawH < 450 - 0.5) {
        throw new Error(`white-bg bottom clamp failed: y=${white.y} drawH=${white.drawH}`);
    }

    // Bottom clamp specifically
    const bottom = clampCoverTransform({
        srcW: 400,
        srcH: 500,
        destW: 350,
        destH: 450,
        zoom: 1.5,
        panX: 0,
        panY: 400,
        whiteBackground: true,
    });
    if (bottom.y + bottom.drawH < 450 - 0.5) {
        throw new Error(`bottom clamp failed: y=${bottom.y} drawH=${bottom.drawH}`);
    }
    if (bottom.y > 0) {
        throw new Error(`white-bg should not push image below top when oversized: y=${bottom.y}`);
    }

    // Auto-frame: 3 synthetic cases
    const centred = computeAutoFrame({
        srcW: 1000,
        srcH: 1200,
        destW: 413,
        destH: 531,
        faceBox: { x: 400, y: 350, width: 200, height: 260 },
        eyeMidX: 500,
        headShare: 0.75,
        crownInset: 0.09,
        whiteBackground: true,
    });
    if (!(centred.zoom >= 1)) throw new Error('centred frame zoom invalid');

    const faceLow = computeAutoFrame({
        srcW: 1000,
        srcH: 1200,
        destW: 413,
        destH: 531,
        faceBox: { x: 400, y: 700, width: 200, height: 260 },
        eyeMidX: 500,
        headShare: 0.75,
        whiteBackground: false,
    });
    if (!(faceLow.zoom >= 1)) throw new Error('face-low frame zoom invalid');

    const faceOff = computeAutoFrame({
        srcW: 1000,
        srcH: 1200,
        destW: 413,
        destH: 531,
        faceBox: { x: 100, y: 350, width: 200, height: 260 },
        eyeMidX: 180,
        headShare: 0.75,
        whiteBackground: true,
    });
    if (!(faceOff.zoom >= 1)) throw new Error('off-centre frame zoom invalid');

    // Insufficient headroom when crown above source and white BG off
    const tight = computeAutoFrame({
        srcW: 800,
        srcH: 900,
        destW: 413,
        destH: 531,
        faceBox: { x: 300, y: 10, width: 200, height: 300 },
        eyeMidX: 400,
        headShare: 0.75,
        whiteBackground: false,
    });
    if (!tight.insufficientHeadroom) {
        throw new Error('expected insufficientHeadroom when crown above source (white BG off)');
    }

    console.log('Passport framing/clamp unit tests passed.');
}

if (!fs.existsSync(DIST)) {
    console.error('Run npm run build before npm test');
    process.exit(1);
}

runBackgroundFixtures();
runFramingUnitTests();

function runCompressPanelCopyTests() {
    const COMPRESSOR_QUICK = {
        'emirates-id': {
            quality: 80,
            format: 'image/jpeg',
            maxWidth: 1600,
            maxHeight: null,
            targetSizeKb: 200,
        },
        mohre: {
            quality: 75,
            format: 'image/jpeg',
            maxWidth: 1920,
            maxHeight: null,
            targetSizeKb: 500,
        },
        whatsapp: {
            quality: 78,
            format: 'image/jpeg',
            maxWidth: 1600,
            maxHeight: null,
            targetSizeKb: 300,
        },
        web: {
            quality: 85,
            format: 'image/webp',
            maxWidth: 1920,
            maxHeight: null,
            targetSizeKb: 150,
        },
        email: {
            quality: 72,
            format: 'image/jpeg',
            maxWidth: 1920,
            maxHeight: null,
            targetSizeKb: 800,
        },
    };

    const enT = (k, v, fb) => {
        if (!v) return fb;
        let s = fb;
        Object.keys(v).forEach((key) => {
            s = s.split(`{${key}}`).join(String(v[key]));
        });
        return s;
    };
    const arStrings = {
        compressSpecBalanced: 'أصغر بكثير، وما زال حاداً',
        compressSpecCustom: 'اختر الحجم والصيغة والجودة',
        compressSpecUnderKb: '{format}، أقل من {kb} KB',
        compressSpecUpToPx: '{format}، حتى {px} بكسل',
        compressSummaryAutoUnderKb: 'كل صورة تحتفظ بصيغتها وتُحفظ بأقل من {kb} KB.',
        compressSummaryFormatUnderKb: 'كل صورة ستُحفظ بصيغة {format} بأقل من {kb} KB.',
        compressSummaryAutoQuality: 'كل صورة تحتفظ بصيغتها وتُحفظ بجودة تقارب {q}%.',
        compressSummaryFormatMaxWidth: 'كل صورة ستُحفظ بصيغة {format}، بعرض لا يتجاوز {px} بكسل.',
        compressSummaryFormatQuality: 'كل صورة ستُحفظ بصيغة {format} بجودة تقارب {q}%.',
    };
    const arT = (k, v) => {
        let s = arStrings[k] || k;
        if (v) {
            Object.keys(v).forEach((key) => {
                s = s.split(`{${key}}`).join(String(v[key]));
            });
        }
        return s;
    };

    const expectSpec = {
        balanced: 'Much smaller, still sharp',
        custom: 'Pick size, format and quality',
        'emirates-id': 'JPEG, under 200 KB',
        mohre: 'JPEG, under 500 KB',
        whatsapp: 'JPEG, under 300 KB',
        web: 'WebP, under 150 KB',
        email: 'JPEG, under 800 KB',
    };
    for (const id of Object.keys(expectSpec)) {
        const preset =
            id === 'balanced'
                ? { id: 'balanced', ...BALANCED }
                : id === 'custom'
                  ? { id: 'custom' }
                  : { id, ...COMPRESSOR_QUICK[id] };
        const line = generateSpecLine(preset, {
            t: enT,
            balanced: id === 'balanced',
            custom: id === 'custom',
        });
        if (line !== expectSpec[id]) {
            throw new Error(`Spec EN ${id}: expected "${expectSpec[id]}", got "${line}"`);
        }
        const arLine = generateSpecLine(preset, {
            t: arT,
            balanced: id === 'balanced',
            custom: id === 'custom',
        });
        if (!arLine || arLine === expectSpec[id]) {
            throw new Error(`Spec AR ${id} did not use Arabic template: ${arLine}`);
        }
    }

    const summaries = [
        {
            name: 'emirates',
            settings: { format: 'image/jpeg', qualityUi: 80, targetSizeKb: 200 },
            en: 'Each image will be saved as a JPEG under 200 KB.',
        },
        {
            name: 'balanced',
            settings: { format: 'auto', qualityUi: 80, targetSizeKb: null },
            en: 'Each image keeps its format and is saved at about 80% quality.',
        },
        {
            name: 'webp-wide',
            settings: { format: 'image/webp', qualityUi: 85, maxWidth: 1920 },
            en: 'Each image will be saved as WebP, at most 1920 px wide.',
        },
        {
            name: 'custom-png',
            settings: { format: 'image/png', qualityUi: 95 },
            en: 'Each image will be saved as PNG at about 95% quality.',
        },
        {
            name: 'custom-jpeg-limit',
            settings: { format: 'image/jpeg', qualityUi: 70, targetSizeKb: 500 },
            en: 'Each image will be saved as a JPEG under 500 KB.',
        },
        {
            name: 'custom-auto-limit',
            settings: { format: 'auto', qualityUi: 80, targetSizeKb: 100 },
            en: 'Each image keeps its format and will be saved under 100 KB.',
        },
    ];
    for (const row of summaries) {
        const en = generateSummary(row.settings, { t: enT });
        if (en !== row.en) throw new Error(`Summary EN ${row.name}: expected "${row.en}", got "${en}"`);
        const ar = generateSummary(row.settings, { t: arT });
        if (!ar || ar === en) throw new Error(`Summary AR ${row.name} missing Arabic: ${ar}`);
    }
    console.log('Compress panel copy tests passed (EN + AR).');
}

runCompressPanelCopyTests();

const app = express();
app.use(
    express.static(DIST, {
        setHeaders(res, filePath) {
            if (filePath.endsWith('.js')) {
                res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
            }
        },
    })
);

createTestImage().then(() => {
    const server = app.listen(PORT, async () => {
        console.log(`Test server → http://localhost:${PORT}`);

        try {
            const browser = await puppeteer.launch({
                headless: true,
                args: ['--no-sandbox', '--disable-setuid-sandbox'],
            });
            const page = await browser.newPage();
            const testErrors = [];

            page.on('console', (msg) => {
                if (msg.type() !== 'error') return;
                const text = msg.text();
                if (isIgnoredExternal(text)) return;
                console.error('Browser Error:', text);
                testErrors.push(text);
            });
            page.on('pageerror', (err) => {
                const text = String(err);
                if (isIgnoredExternal(text)) return;
                console.error('Page Error:', err);
                testErrors.push(text);
            });
            page.on('requestfailed', (req) => {
                const url = req.url();
                if (isIgnoredExternal(url)) return;
                const detail = `Request failed: ${url} (${req.failure()?.errorText || 'unknown'})`;
                console.error(detail);
                testErrors.push(detail);
            });

            await page.goto(`http://localhost:${PORT}`, { waitUntil: 'domcontentloaded', timeout: 30000 });

            const fileInput = await page.$('#file-input');
            await fileInput.uploadFile(TEST_IMAGE);

            await page.waitForSelector('#start-compress-btn:not([disabled])', { timeout: 10000 });
            await page.click('#start-compress-btn');
            await page.waitForSelector('.download-btn', { timeout: 15000 });

            const summary = await page.$eval('#batch-count', (el) => el.textContent);
            console.log('Batch summary:', summary);

            await page.evaluate(() => {
                localStorage.removeItem('nexuscompress-settings');
            });
            await page.reload({ waitUntil: 'domcontentloaded' });

            await page.select('#uae-preset', 'emirates-id');
            const uaeSettings = await page.evaluate(() => ({
                targetKb: document.getElementById('target-size-kb').value,
                format: document.getElementById('format').value,
                quality: document.getElementById('quality').value,
            }));
            if (uaeSettings.targetKb !== '200' || uaeSettings.format !== 'image/jpeg' || uaeSettings.quality !== '80') {
                throw new Error(`UAE preset mismatch: ${JSON.stringify(uaeSettings)}`);
            }
            console.log('UAE Emirates ID preset applied:', uaeSettings);

            const fileInput2 = await page.$('#file-input');
            await fileInput2.uploadFile(TEST_IMAGE);
            await page.waitForSelector('#start-compress-btn:not([disabled])', { timeout: 10000 });
            await page.click('#start-compress-btn');
            await page.waitForFunction(
                () => {
                    const el = document.querySelector('.result-card:last-of-type .compressed-size');
                    return el && el.textContent && !el.textContent.includes('…');
                },
                { timeout: 15000 }
            );

            const targetBytes = 200 * 1024;
            const compressedSize = await page.evaluate(() => {
                const cards = document.querySelectorAll('.result-card');
                const card = cards[cards.length - 1];
                if (!card) return null;
                const text = card.querySelector('.compressed-size')?.textContent || '';
                const m = text.match(/([\d.]+)\s*(KB|MB|B)/i);
                if (!m) return null;
                const n = parseFloat(m[1]);
                if (m[2].toUpperCase() === 'MB') return n * 1024 * 1024;
                if (m[2].toUpperCase() === 'KB') return n * 1024;
                return n;
            });
            if (compressedSize == null) {
                throw new Error('Could not read compressed size from UI');
            }
            console.log('Compressed size (bytes):', compressedSize, 'target:', targetBytes);
            if (compressedSize > targetBytes * 1.05) {
                throw new Error(`Compressed file exceeds 200KB target: ${compressedSize} bytes`);
            }
            console.log('Target file size (200KB) test passed.');

            await page.select('#format', 'image/png');
            const pngBlocked = await page.evaluate(() => ({
                format: document.getElementById('format').value,
                pngDisabled: document.querySelector('#format option[value="image/png"]')?.disabled,
            }));
            if (!pngBlocked.pngDisabled || pngBlocked.format !== 'image/jpeg') {
                throw new Error(`PNG should be blocked with size cap: ${JSON.stringify(pngBlocked)}`);
            }
            console.log('PNG blocked when 200 KB target active — passed.');

            await page.waitForSelector('.compare-view-btn:not([disabled])', { timeout: 15000 });
            await page.evaluate(() => {
                document.querySelector('.result-card:last-of-type .compare-view-btn')?.click();
            });
            await page.waitForSelector('#compare-modal:not(.is-hidden)', { timeout: 10000 });
            const modalOpen = await page.evaluate(() => {
                const modal = document.getElementById('compare-modal');
                const base = document.getElementById('compare-modal-base');
                const top = document.getElementById('compare-modal-top');
                return Boolean(
                    modal &&
                    !modal.classList.contains('is-hidden') &&
                    base?.src &&
                    top?.src
                );
            });
            if (!modalOpen) throw new Error('Compare modal did not open with image URLs');
            await page.evaluate(() => document.getElementById('compare-modal-close')?.click());
            await page.waitForFunction(
                () => document.getElementById('compare-modal')?.classList.contains('is-hidden'),
                { timeout: 3000 }
            );
            console.log('Compare View modal test passed.');

            await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
            await page.goto(`http://localhost:${PORT}/#photo-studio`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            await page.waitForSelector('#tool-panel-passport-studio:not(.is-hidden)', { timeout: 10000 });
            const photoStudioRoute = await page.evaluate(() => ({
                pathname: location.pathname,
                hash: location.hash,
                tabSelected: document.getElementById('tab-passport-studio')?.getAttribute('aria-selected'),
                panelHidden: document.getElementById('tool-panel-passport-studio')?.classList.contains('is-hidden'),
                title: document.title,
            }));
            if (
                (photoStudioRoute.hash !== '#photo-studio' && photoStudioRoute.pathname !== '/tools/passport-photo/') ||
                photoStudioRoute.tabSelected !== 'true' ||
                photoStudioRoute.panelHidden !== false ||
                !photoStudioRoute.title.includes('Passport')
            ) {
                throw new Error(`#photo-studio routing failed: ${JSON.stringify(photoStudioRoute)}`);
            }
            console.log('#photo-studio mobile routing test passed.');

            const passportLayout = await page.evaluate(() => {
                const presets = document.querySelector('#tool-panel-passport-studio .passport-maker-right, #tool-panel-passport-studio #passport-photo-for');
                const dropZone = document.querySelector('#passport-drop-zone');
                if (!presets || !dropZone) return null;
                // Phase 5: upload / preview first on mobile (same as Photo Checker)
                return dropZone.getBoundingClientRect().top <= presets.getBoundingClientRect().top;
            });
            if (!passportLayout) {
                throw new Error('Passport drop zone should appear above presets on mobile');
            }
            console.log('Passport mobile upload-first order test passed.');

            const compressPanelFlat = await page.evaluate(async () => {
                await window.__NEXUS_NAVIGATE_TOOL('compress');
                const panel = document.getElementById('panel-compress');
                return {
                    hasCard: !!panel?.querySelector('.compress-panel-card'),
                    hasModeToggle: !!panel?.querySelector('.mode-toggle'),
                    hasAccordion: !!panel?.querySelector('[data-settings-card]'),
                    hasRadiogroup: !!panel?.querySelector('#compress-for-group'),
                };
            });
            if (!compressPanelFlat.hasCard || !compressPanelFlat.hasRadiogroup) {
                throw new Error(`Compress panel missing flat card/radiogroup: ${JSON.stringify(compressPanelFlat)}`);
            }
            if (compressPanelFlat.hasModeToggle || compressPanelFlat.hasAccordion) {
                throw new Error(`Compress panel still has mode toggle or accordion: ${JSON.stringify(compressPanelFlat)}`);
            }
            console.log('Mobile compress panel flat structure test passed.');

            // Photo Checker privacy-safe dataLayer funnel events
            await page.setViewport({ width: 1280, height: 900, isMobile: false, hasTouch: false });
            await page.goto(`http://localhost:${PORT}/tools/photo-checker/`, {
                waitUntil: 'domcontentloaded',
                timeout: 30000,
            });
            await page.waitForSelector('#tool-panel-photo-checker:not(.is-hidden)', { timeout: 10000 });
            const dlMark = await page.evaluate(() => {
                window.dataLayer = window.dataLayer || [];
                window.__NEXUS_TEST_DL_MARK = window.dataLayer.length;
                return window.__NEXUS_TEST_DL_MARK;
            });
            const pcInput = await page.$('#pc-file-input');
            if (!pcInput) throw new Error('Photo Checker file input missing');
            await pcInput.uploadFile(TEST_IMAGE);
            await page.waitForFunction(
                () => {
                    const dl = window.dataLayer || [];
                    const mark = window.__NEXUS_TEST_DL_MARK || 0;
                    const slice = dl.slice(mark);
                    const started = slice.some((e) => e && e.event === 'photo_check_started');
                    const result = slice.some((e) => e && e.event === 'photo_check_result');
                    return started && result;
                },
                { timeout: 45000 }
            );
            const fixtureName = path.basename(TEST_IMAGE);
            const dlAudit = await page.evaluate(
                (mark, bannedName) => {
                    const dl = window.dataLayer || [];
                    const slice = dl.slice(mark || 0);
                    const started = slice.find((e) => e && e.event === 'photo_check_started');
                    const result = slice.find((e) => e && e.event === 'photo_check_result');
                    const hasFileNameKey = dl.some(
                        (e) => e && typeof e === 'object' && Object.prototype.hasOwnProperty.call(e, 'file_name')
                    );
                    const hasFixtureName = dl.some((e) => {
                        if (!e || typeof e !== 'object') return false;
                        return Object.values(e).some((v) => v === bannedName);
                    });
                    return {
                        started: Boolean(started),
                        result: Boolean(result),
                        startedPreset: started?.preset || '',
                        resultVerdict: result?.verdict || '',
                        failedChecks: result?.failed_checks || '',
                        hasFileNameKey,
                        hasFixtureName,
                    };
                },
                dlMark,
                fixtureName
            );
            if (!dlAudit.started || !dlAudit.result) {
                throw new Error(`Photo Checker dataLayer events missing: ${JSON.stringify(dlAudit)}`);
            }
            if (dlAudit.hasFileNameKey) {
                throw new Error('dataLayer must not contain file_name keys');
            }
            if (dlAudit.hasFixtureName) {
                throw new Error(`dataLayer must not contain fixture file name ${fixtureName}`);
            }
            // Small fixture has no face (incomplete) but dimensions warn → failed_checks must list warn ids.
            if (!dlAudit.failedChecks || !String(dlAudit.failedChecks).trim()) {
                throw new Error(
                    `photo_check_result failed_checks should include warn items, got: ${JSON.stringify(dlAudit)}`
                );
            }
            console.log('Photo Checker dataLayer funnel test passed.', {
                preset: dlAudit.startedPreset,
                verdict: dlAudit.resultVerdict,
                failed_checks: dlAudit.failedChecks,
            });

            const hasBuiltCss = fs.existsSync(path.join(DIST, 'css', 'app.css'));
            if (!hasBuiltCss) {
                console.error('Missing dist/css/app.css');
                process.exit(1);
            }

            if (testErrors.length > 0) {
                console.error(
                    `Test completed with application errors:\n${testErrors.join('\n')}`
                );
                process.exit(1);
            }

            console.log('Test completed successfully.');
            await browser.close();
            server.close();
            process.exit(0);
        } catch (e) {
            console.error('Test failed:', e);
            server.close();
            process.exit(1);
        }
    });
});
