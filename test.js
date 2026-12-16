const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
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

/** data-i18n-html values may only contain a/strong/em/br/bdi (and text). */
function assertI18nHtmlTagsSafe() {
    const vm = require('vm');
    const i18nPath = path.join(__dirname, 'public/js/i18n.js');
    const src = fs.readFileSync(i18nPath, 'utf8');
    const end = src.indexOf('window.__NEXUS_I18N_META');
    const sandbox = { window: {} };
    vm.runInNewContext(end > 0 ? src.slice(0, end) : src, sandbox);
    const { en, ar } = sandbox.window.__NEXUS_I18N || {};
    if (!en || !ar) {
        console.error('i18n-html tag check: missing en/ar');
        process.exit(1);
    }
    const htmlFiles = [
        path.join(__dirname, 'public/index.html'),
        path.join(__dirname, 'public/ar/index.html'),
    ].filter((p) => fs.existsSync(p));
    const keys = new Set();
    for (const file of htmlFiles) {
        const html = fs.readFileSync(file, 'utf8');
        for (const m of html.matchAll(/data-i18n-html="([^"]+)"/g)) keys.add(m[1]);
    }
    const allowed = new Set(['a', 'strong', 'em', 'br', 'bdi']);
    const bad = [];
    for (const key of keys) {
        for (const [lang, bag] of [
            ['en', en],
            ['ar', ar],
        ]) {
            const val = bag[key];
            if (val == null) {
                bad.push(`${lang}.${key}: missing`);
                continue;
            }
            const tags = String(val).match(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b/g) || [];
            for (const raw of tags) {
                const name = raw.replace(/[<>/]/g, '').toLowerCase();
                if (!allowed.has(name)) bad.push(`${lang}.${key}: disallowed <${name}>`);
            }
        }
    }
    if (bad.length) {
        console.error('data-i18n-html tag check failed:');
        bad.forEach((b) => console.error('  ', b));
        process.exit(1);
    }
    console.log(`data-i18n-html tag check passed (${keys.size} keys).`);
}

assertI18nHtmlTagsSafe();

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
                !(
                    photoStudioRoute.title.includes('Passport') ||
                    photoStudioRoute.title.includes('Emirates ID') ||
                    photoStudioRoute.title.includes('Photo Maker')
                )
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

            // Verify loadScript retry behaviour (first fails, second succeeds -> resolves; both fail -> rejects once).
            const retryUrls = [];
            let okAttempt = 0;
            let failAttempt = 0;
            await page.setRequestInterception(true);
            page.on('request', (req) => {
                const url = req.url();
                if (url.includes('js/test-retry-ok.js')) {
                    retryUrls.push(url);
                    okAttempt += 1;
                    if (okAttempt === 1) return req.abort('failed');
                    return req.respond({
                        status: 200,
                        contentType: 'application/javascript',
                        body: 'window.__nexusRetryOk = true;',
                    });
                }
                if (url.includes('js/test-retry-fail.js')) {
                    failAttempt += 1;
                    return req.abort('failed');
                }
                return req.continue();
            });

            const retryResult = await page.evaluate(async () => {
                await window.NexusTools.loadScript('js/test-retry-ok.js');
                const okLoaded = window.__nexusRetryOk === true;
                const okReady =
                    document.querySelector('script[data-nexus-src="js/test-retry-ok.js"]')?.dataset
                        .ready === '1';

                let rejections = 0;
                let rejectMsg = '';
                try {
                    await window.NexusTools.loadScript('js/test-retry-fail.js');
                } catch (err) {
                    rejections += 1;
                    rejectMsg = err?.message || '';
                }
                const failEl = document.querySelector('script[data-nexus-src="js/test-retry-fail.js"]');
                return { okLoaded, okReady, rejections, rejectMsg, failElExists: Boolean(failEl) };
            });
            await page.setRequestInterception(false);

            if (!retryResult.okLoaded || !retryResult.okReady) {
                throw new Error(`loadScript retry-ok failed: ${JSON.stringify(retryResult)}`);
            }
            if (!retryUrls.some((u) => /[?&]retry=1\b/.test(u))) {
                throw new Error(`loadScript retry URL missing retry=1: ${JSON.stringify(retryUrls)}`);
            }
            if (
                retryResult.rejections !== 1 ||
                retryResult.rejectMsg !== 'Failed to load js/test-retry-fail.js' ||
                retryResult.failElExists
            ) {
                throw new Error(`loadScript retry-fail unexpected: ${JSON.stringify(retryResult)}`);
            }
            console.log('loadScript retry tests passed.');

            // Verify sentry-init.js bot regex (drops ALL events for bots) and denyUrls.
            let sentryInitCfg = null;
            let sentryClient = null;
            const sentrySrc = fs.readFileSync(
                path.join(__dirname, 'public', 'js', 'sentry-init.js'),
                'utf8'
            );
            const sentrySandbox = {
                location: { hostname: 'compress.funadventure.ae', pathname: '/', hash: '' },
                navigator: { userAgent: 'Mozilla/5.0' },
                document: {
                    getElementById: () => null,
                    querySelector: () => null,
                    createElement: () => ({ dataset: {} }),
                    head: {
                        appendChild(s) {
                            sentrySandbox.window.Sentry = {
                                init(cfg) {
                                    sentryInitCfg = cfg;
                                    sentryClient = {};
                                },
                                getClient: () => sentryClient,
                                setTag: () => {},
                                withScope: (fn) => fn({ setExtra: () => {} }),
                                captureException: () => {},
                                captureMessage: () => {},
                            };
                            if (typeof s.onload === 'function') s.onload();
                        },
                    },
                },
                window: {
                    addEventListener: () => {},
                    requestIdleCallback: (fn) => fn(),
                },
                requestIdleCallback: (fn) => fn(),
                setTimeout,
                Error,
            };
            sentrySandbox.window.window = sentrySandbox.window;
            vm.runInNewContext(sentrySrc, sentrySandbox);
            await new Promise((r) => setTimeout(r, 20));
            if (!sentryInitCfg || typeof sentryInitCfg.beforeSend !== 'function') {
                throw new Error('Failed to capture Sentry.init config from sentry-init.js');
            }
            const botUAs = [
                'Mozilla/5.0 HeadlessChrome/120.0.0.0 Safari/537.36',
                'Mozilla/5.0 PhantomJS/2.1.1',
                'Puppeteer',
                'Playwright/1.40',
                'Chrome-Lighthouse',
                'Googlebot/2.1',
            ];
            for (const ua of botUAs) {
                const dropped = sentryInitCfg.beforeSend({
                    exception: { values: [{ value: 'TypeError: Cannot read properties of null' }] },
                    request: { headers: { 'User-Agent': ua } },
                });
                if (dropped !== null) {
                    throw new Error(`Expected beforeSend to drop bot event for UA: ${ua}`);
                }
            }
            const humanEvent = {
                exception: { values: [{ value: 'TypeError: real bug' }] },
                request: { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' } },
            };
            if (sentryInitCfg.beforeSend(humanEvent) !== humanEvent) {
                throw new Error('Expected beforeSend to keep non-bot event');
            }
            const adUrls = [
                'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js',
                'https://www.googletagservices.com/tag/js/gpt.js',
                'https://securepubads.g.doubleclick.net/tag/js/gpt.js',
            ];
            for (const adUrl of adUrls) {
                if (!sentryInitCfg.denyUrls.some((re) => re.test(adUrl))) {
                    throw new Error(`Expected denyUrls to match ${adUrl}`);
                }
            }
            console.log('Sentry bot filter & denyUrls tests passed.');

            // 1. SW BG_MODEL_CACHE survives a cache-version change.
            {
                const swSrc = fs.readFileSync(path.join(__dirname, 'public', 'sw.js'), 'utf8');
                const cacheKeys = new Set(['nexus-vOLD', 'nexus-vNEW', 'nexus-bg-model-v1']);
                const listeners = {};
                const swSandbox = {
                    self: {
                        location: { origin: 'https://compress.funadventure.ae' },
                        addEventListener: (type, fn) => {
                            listeners[type] = fn;
                        },
                        clients: { claim: () => Promise.resolve() },
                        skipWaiting: () => Promise.resolve(),
                    },
                    caches: {
                        keys: async () => Array.from(cacheKeys),
                        delete: async (k) => cacheKeys.delete(k),
                        open: async () => ({ addAll: async () => {}, match: async () => null, put: async () => {} }),
                    },
                    URL,
                    Promise,
                };
                swSandbox.self.CACHE = undefined;
                const patchedSw = swSrc.replace(
                    /const CACHE = '[^']+';/,
                    "const CACHE = 'nexus-vNEW';"
                );
                vm.runInNewContext(patchedSw, swSandbox);
                let activatePromise = null;
                listeners.activate({
                    waitUntil: (p) => {
                        activatePromise = p;
                    },
                });
                await activatePromise;
                if (cacheKeys.has('nexus-vOLD')) {
                    throw new Error('Expected SW activate to delete old versioned cache nexus-vOLD');
                }
                if (!cacheKeys.has('nexus-vNEW') || !cacheKeys.has('nexus-bg-model-v1')) {
                    throw new Error(
                        `Expected nexus-vNEW and nexus-bg-model-v1 to survive SW activate, got: ${JSON.stringify(Array.from(cacheKeys))}`
                    );
                }
                console.log('SW BG_MODEL_CACHE survival test passed.');
            }

            // 2. Chunk pre-fetch retries a failed chunk and succeeds on 2nd attempt + verifyBgModelCached.
            {
                page.removeAllListeners('request');
                let chunk1Attempts = 0;
                const manifestJson = JSON.stringify({
                    '/models/small': {
                        chunks: [{ hash: 'test-chunk-1', offsets: [0, 4] }],
                        size: 4,
                    },
                    '/onnxruntime-web/ort-wasm-simd.wasm': {
                        chunks: [{ hash: 'test-wasm-1', offsets: [0, 4] }],
                        size: 4,
                    },
                    '/onnxruntime-web/ort-wasm.wasm': {
                        chunks: [{ hash: 'test-wasm-1', offsets: [0, 4] }],
                        size: 4,
                    },
                });
                await page.setRequestInterception(true);
                page.on('request', (req) => {
                    const url = req.url();
                    if (url.endsWith('/vendor/bg-removal-data/resources.json')) {
                        return req.respond({
                            status: 200,
                            contentType: 'application/json',
                            body: manifestJson,
                        });
                    }
                    if (url.endsWith('/vendor/bg-removal-data/test-chunk-1')) {
                        chunk1Attempts += 1;
                        if (chunk1Attempts === 1) return req.abort('failed');
                        return req.respond({
                            status: 200,
                            contentType: 'application/octet-stream',
                            body: 'abcd',
                        });
                    }
                    if (url.endsWith('/vendor/bg-removal-data/test-wasm-1')) {
                        return req.respond({
                            status: 200,
                            contentType: 'application/octet-stream',
                            body: 'wxyz',
                        });
                    }
                    return req.continue();
                });

                const chunkRetryRes = await page.evaluate(async () => {
                    await window.NexusTools.loadScript('js/nexus-engines.js');
                    await caches.delete('nexus-bg-model-v1');
                    localStorage.removeItem('nexus-bg-model-cached');
                    const events = [];
                    const ok = await window.NexusTools.ensureBgModel({
                        onProgress: (p) => events.push(p),
                    });
                    const flag = localStorage.getItem('nexus-bg-model-cached');
                    const verifiedWhenPresent = await window.NexusTools.verifyBgModelCached();
                    await caches.delete('nexus-bg-model-v1');
                    const verifiedWhenMissing = await window.NexusTools.verifyBgModelCached();
                    const flagAfterMissing = localStorage.getItem('nexus-bg-model-cached');
                    return {
                        ok,
                        flag,
                        verifiedWhenPresent,
                        verifiedWhenMissing,
                        flagAfterMissing,
                        sawDownloadProgress: events.some((e) => e.phase === 'download' && e.pct > 0),
                    };
                });
                await page.setRequestInterception(false);
                page.removeAllListeners('request');

                if (
                    !chunkRetryRes.ok ||
                    chunk1Attempts !== 2 ||
                    chunkRetryRes.flag !== '1' ||
                    !chunkRetryRes.verifiedWhenPresent ||
                    chunkRetryRes.verifiedWhenMissing ||
                    chunkRetryRes.flagAfterMissing !== null ||
                    !chunkRetryRes.sawDownloadProgress
                ) {
                    throw new Error(
                        `Chunk pre-fetch retry / verifyBgModelCached test failed: attempts=${chunk1Attempts}, res=${JSON.stringify(chunkRetryRes)}`
                    );
                }
                console.log('Chunk pre-fetch retry & verifyBgModelCached tests passed.');
            }

            // 3 & 4. Passport Studio: export/print disabled while whiteBgBusy; failed white pass shows warning, not silent download.
            {
                await page.evaluate(async () => {
                    await window.__NEXUS_NAVIGATE_TOOL('passport-studio');
                });
                const passportGuardRes = await page.evaluate(async () => {
                    let rejectPending = null;
                    let downloadCalls = 0;
                    const origRemoveBg = window.NexusTools.removeBackground;
                    const origDownloadBlob = window.NexusTools.downloadBlob;
                    const origVerify = window.NexusTools.verifyBgModelCached;

                    window.NexusTools.verifyBgModelCached = async () => true;
                    window.NexusTools.downloadBlob = () => {
                        downloadCalls += 1;
                    };
                    window.NexusTools.removeBackground = () =>
                        new Promise((_, reject) => {
                            rejectPending = reject;
                        });

                    const c = document.createElement('canvas');
                    c.width = 120;
                    c.height = 150;
                    const ctx = c.getContext('2d');
                    ctx.fillStyle = '#dde3ea';
                    ctx.fillRect(0, 0, 120, 150);
                    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
                    const file = new File([blob], 'portrait.jpg', { type: 'image/jpeg' });

                    // Start loading photo with whiteBackground=true without awaiting completion yet.
                    const loadPromise = window.NexusPassportStudio.loadPhoto(file, 'uae-emirates', {
                        whiteBackground: true,
                        runPrecheck: true,
                    });

                    // Wait until removeBackground is in-flight (whiteBgBusy === true).
                    for (let i = 0; i < 50 && !rejectPending; i++) {
                        await new Promise((r) => setTimeout(r, 20));
                    }

                    const exportBtn = document.getElementById('passport-export-digital');
                    const printBtn = document.getElementById('passport-print-sheet');
                    const printWinBtn = document.getElementById('passport-print-window');
                    const busyReason = document.getElementById('passport-export-busy-reason');

                    const busyState = {
                        exportDisabled: exportBtn?.disabled,
                        printDisabled: printBtn?.disabled,
                        printWinDisabled: printWinBtn?.disabled,
                        reasonVisible: busyReason && !busyReason.classList.contains('is-hidden'),
                        reasonText: busyReason?.textContent || '',
                    };

                    // Fail the white-background pass.
                    rejectPending(new Error('Failed to fetch'));
                    await loadPromise;

                    const afterFailExportDisabled = exportBtn?.disabled;
                    const warnEl = document.getElementById('passport-export-warn');
                    const warnHiddenBeforeClick = warnEl?.classList.contains('is-hidden');

                    // Click export — must show warning and NOT download silently.
                    exportBtn.click();
                    await new Promise((r) => setTimeout(r, 20));

                    const downloadsAfterWarn = downloadCalls;
                    const warnVisibleAfterClick = warnEl && !warnEl.classList.contains('is-hidden');

                    // Click "Download anyway" — must proceed with download.
                    document.getElementById('passport-export-warn-anyway')?.click();
                    for (let i = 0; i < 50 && downloadCalls === 0; i++) {
                        await new Promise((r) => setTimeout(r, 20));
                    }

                    window.NexusTools.removeBackground = origRemoveBg;
                    window.NexusTools.downloadBlob = origDownloadBlob;
                    window.NexusTools.verifyBgModelCached = origVerify;

                    return {
                        busyState,
                        afterFailExportDisabled,
                        warnHiddenBeforeClick,
                        downloadsAfterWarn,
                        warnVisibleAfterClick,
                        downloadsAfterAnyway: downloadCalls,
                    };
                });

                if (
                    !passportGuardRes.busyState.exportDisabled ||
                    !passportGuardRes.busyState.printDisabled ||
                    !passportGuardRes.busyState.printWinDisabled ||
                    !passportGuardRes.busyState.reasonVisible ||
                    !passportGuardRes.busyState.reasonText.trim() ||
                    passportGuardRes.afterFailExportDisabled !== false ||
                    passportGuardRes.warnHiddenBeforeClick !== true ||
                    passportGuardRes.downloadsAfterWarn !== 0 ||
                    !passportGuardRes.warnVisibleAfterClick ||
                    passportGuardRes.downloadsAfterAnyway < 1
                ) {
                    throw new Error(
                        `Passport whiteBgBusy/failed-export guard test failed: ${JSON.stringify(passportGuardRes)}`
                    );
                }
                console.log('Passport whiteBgBusy & failed-export warning tests passed.');
            }

            // 5. Stall watchdog unit test (fake timers) & second-tap/autofit guard.
            {
                const watchdogRes = await page.evaluate(() => {
                    const createStallWatchdog = window.NexusTools._createStallWatchdog;
                    if (typeof createStallWatchdog !== 'function') {
                        return { ok: false, reason: 'missing _createStallWatchdog' };
                    }
                    let nextId = 1;
                    const timers = new Map();
                    const fakeSetTimer = (fn, ms) => {
                        const id = nextId++;
                        timers.set(id, { fn, ms });
                        return id;
                    };
                    const fakeClearTimer = (id) => {
                        timers.delete(id);
                    };

                    // Case A: reset() prevents timeout, then inactivity fires once.
                    let timedOut = 0;
                    const wd1 = createStallWatchdog({
                        timeoutMs: 25000,
                        onTimeout: () => {
                            timedOut += 1;
                        },
                        setTimer: fakeSetTimer,
                        clearTimer: fakeClearTimer,
                    });
                    wd1.reset();
                    const firstId = Array.from(timers.keys())[0];
                    wd1.reset(); // simulates progress arriving -> clears firstId, schedules second
                    const clearedFirst = !timers.has(firstId);
                    const activeAfterReset = timers.size;
                    // Fire active timer -> should trigger onTimeout once
                    const activeFn = Array.from(timers.values())[0]?.fn;
                    timers.clear();
                    activeFn?.();

                    // Case B: stop() prevents timeout from firing.
                    let stoppedTimedOut = 0;
                    const wd2 = createStallWatchdog({
                        timeoutMs: 25000,
                        onTimeout: () => {
                            stoppedTimedOut += 1;
                        },
                        setTimer: fakeSetTimer,
                        clearTimer: fakeClearTimer,
                    });
                    wd2.reset();
                    wd2.stop();
                    const activeAfterStop = timers.size;

                    return {
                        ok:
                            clearedFirst &&
                            activeAfterReset === 1 &&
                            timedOut === 1 &&
                            activeAfterStop === 0 &&
                            stoppedTimedOut === 0,
                        clearedFirst,
                        activeAfterReset,
                        timedOut,
                        activeAfterStop,
                        stoppedTimedOut,
                    };
                });
                if (!watchdogRes.ok) {
                    throw new Error(`Stall watchdog unit test failed: ${JSON.stringify(watchdogRes)}`);
                }
                console.log('Stall watchdog unit test passed.');
            }

            // 6. Split first-byte vs stall timeout, adaptive concurrency (< 1 MB/s -> 1),
            //    Sentry warning + fingerprint, and retry skipping chunks already in BG_MODEL_CACHE.
            {
                // 6a. Verify sentry-init.js forwards level and fingerprint to Sentry scope.
                const sentrySrc = fs.readFileSync(
                    path.join(__dirname, 'public', 'js', 'sentry-init.js'),
                    'utf8'
                );
                let capturedLevel = null;
                let capturedFingerprint = null;
                const capturedExtras = {};
                const scopeSandbox = {
                    location: { hostname: 'compress.funadventure.ae', pathname: '/', hash: '' },
                    navigator: { userAgent: 'Mozilla/5.0' },
                    document: {
                        getElementById: () => null,
                        querySelector: () => null,
                        createElement: () => ({ dataset: {} }),
                        head: {
                            appendChild(s) {
                                scopeSandbox.window.Sentry = {
                                    init() {},
                                    getClient: () => ({}),
                                    setTag: () => {},
                                    withScope: (fn) =>
                                        fn({
                                            setLevel: (lvl) => {
                                                capturedLevel = lvl;
                                            },
                                            setFingerprint: (fp) => {
                                                capturedFingerprint = fp;
                                            },
                                            setExtra: (k, v) => {
                                                capturedExtras[k] = v;
                                            },
                                        }),
                                    captureException: () => {},
                                    captureMessage: () => {},
                                };
                                if (typeof s.onload === 'function') s.onload();
                            },
                        },
                    },
                    window: {
                        addEventListener: () => {},
                        requestIdleCallback: (fn) => fn(),
                    },
                    requestIdleCallback: (fn) => fn(),
                    setTimeout,
                    Error,
                };
                scopeSandbox.window.window = scopeSandbox.window;
                vm.runInNewContext(sentrySrc, scopeSandbox);
                await new Promise((r) => setTimeout(r, 20));
                scopeSandbox.window.NexusSentry.captureException(new Error('Download stalled'), {
                    level: 'warning',
                    fingerprint: ['bg-model-download', 'stall'],
                    phase: 'download',
                    bytesDone: 1024,
                });
                if (
                    capturedLevel !== 'warning' ||
                    JSON.stringify(capturedFingerprint) !==
                        JSON.stringify(['bg-model-download', 'stall']) ||
                    capturedExtras.phase !== 'download' ||
                    capturedExtras.bytesDone !== 1024
                ) {
                    throw new Error(
                        `NexusSentry level/fingerprint test failed: level=${capturedLevel}, fp=${JSON.stringify(capturedFingerprint)}, extras=${JSON.stringify(capturedExtras)}`
                    );
                }
                console.log('Sentry level & fingerprint forwarding test passed.');

                // 6b. Slow first byte (> stallTimeout, < firstByteTimeout) succeeds;
                //     low throughput (< 1 MB/s) drops concurrency to 1;
                //     failed download attaches warning + fingerprint; retry skips cached chunks.
                page.removeAllListeners('request');
                const manifestJson = JSON.stringify({
                    '/models/small': {
                        chunks: [
                            { hash: 'adapt-a', offsets: [0, 4] },
                            { hash: 'adapt-b', offsets: [4, 8] },
                            { hash: 'adapt-c', offsets: [8, 12] },
                        ],
                        size: 12,
                    },
                    '/onnxruntime-web/ort-wasm-simd.wasm': {
                        chunks: [{ hash: 'adapt-w', offsets: [0, 4] }],
                        size: 4,
                    },
                    '/onnxruntime-web/ort-wasm.wasm': {
                        chunks: [{ hash: 'adapt-w', offsets: [0, 4] }],
                        size: 4,
                    },
                });
                let inFlight = 0;
                let aCompleted = false;
                let maxConcurrentAfterA = 0;
                const reqCounts = { 'adapt-a': 0, 'adapt-b': 0, 'adapt-c': 0, 'adapt-w': 0 };
                let failAdaptC = false;

                await page.setRequestInterception(true);
                page.on('request', async (req) => {
                    const url = req.url();
                    if (url.endsWith('/vendor/bg-removal-data/resources.json')) {
                        return req.respond({
                            status: 200,
                            contentType: 'application/json',
                            body: manifestJson,
                        });
                    }
                    const match = url.match(/\/vendor\/bg-removal-data\/(adapt-[abcw])$/);
                    if (!match) return req.continue();
                    const key = match[1];
                    reqCounts[key] += 1;

                    if (key === 'adapt-c' && failAdaptC) {
                        return req.abort('failed');
                    }

                    inFlight += 1;
                    if (aCompleted && inFlight > maxConcurrentAfterA) {
                        maxConcurrentAfterA = inFlight;
                    }
                    // Slow first byte (250ms > stallTimeoutMs 120ms, < firstByteTimeoutMs 600ms)
                    // and < 1 MB/s throughput (4 bytes in 250ms = 16 B/s).
                    await new Promise((r) => setTimeout(r, key === 'adapt-a' ? 250 : 60));
                    inFlight -= 1;
                    if (key === 'adapt-a') aCompleted = true;
                    return req.respond({
                        status: 200,
                        contentType: 'application/octet-stream',
                        body: 'abcd',
                    });
                });

                // Test slow first byte + adaptive concurrency drop to 1.
                const adaptRes = await page.evaluate(async () => {
                    await caches.delete('nexus-bg-model-v1');
                    localStorage.removeItem('nexus-bg-model-cached');
                    // Reset internal bgReady by reloading nexus-engines or testing fresh via ensureBgModel?
                    // Note: in previous test ensureBgModel set bgReady = true, so load a fresh iframe/page or test directly.
                    return true;
                });

                // Use a fresh page so nexus-engines.js starts with bgReady = false.
                const page2 = await browser.newPage();
                page2.on('request', async (req) => {
                    const url = req.url();
                    if (url.endsWith('/vendor/bg-removal-data/resources.json')) {
                        return req.respond({
                            status: 200,
                            contentType: 'application/json',
                            body: manifestJson,
                        });
                    }
                    const match = url.match(/\/vendor\/bg-removal-data\/(adapt-[abcw])$/);
                    if (!match) return req.continue();
                    const key = match[1];
                    reqCounts[key] += 1;
                    if (key === 'adapt-c' && failAdaptC) {
                        return req.abort('failed');
                    }
                    inFlight += 1;
                    if (aCompleted && inFlight > maxConcurrentAfterA) {
                        maxConcurrentAfterA = inFlight;
                    }
                    await new Promise((r) => setTimeout(r, key === 'adapt-a' ? 250 : 60));
                    inFlight -= 1;
                    if (key === 'adapt-a') aCompleted = true;
                    return req.respond({
                        status: 200,
                        contentType: 'application/octet-stream',
                        body: 'abcd',
                    });
                });
                await page2.setRequestInterception(true);
                await page2.goto(`http://localhost:${PORT}/tools/passport-photo/`, {
                    waitUntil: 'networkidle2',
                });

                // Part 1: slow first byte + adaptive concurrency drop.
                const part1 = await page2.evaluate(async () => {
                    await window.NexusTools.loadScript('js/nexus-engines.js');
                    await caches.delete('nexus-bg-model-v1');
                    localStorage.removeItem('nexus-bg-model-cached');
                    const ok = await window.NexusTools.ensureBgModel({
                        firstByteTimeoutMs: 600,
                        stallTimeoutMs: 120,
                    });
                    return { ok };
                });
                if (!part1.ok || maxConcurrentAfterA !== 1) {
                    throw new Error(
                        `Adaptive concurrency / slow first-byte test failed: ok=${part1.ok}, maxConcurrentAfterA=${maxConcurrentAfterA}`
                    );
                }
                console.log('Slow first-byte & adaptive concurrency (<1 MB/s -> 1) tests passed.');

                // Part 2: fail on adapt-c -> Sentry warning + fingerprint; retry skips cached adapt-a/b.
                await page2.evaluate(async () => {
                    await caches.delete('nexus-bg-model-v1');
                    localStorage.removeItem('nexus-bg-model-cached');
                });
                await page2.close();
                const page3 = await browser.newPage();
                reqCounts['adapt-a'] = 0;
                reqCounts['adapt-b'] = 0;
                reqCounts['adapt-c'] = 0;
                reqCounts['adapt-w'] = 0;
                failAdaptC = true;
                await page3.setRequestInterception(true);
                page3.on('request', async (req) => {
                    const url = req.url();
                    if (url.endsWith('/vendor/bg-removal-data/resources.json')) {
                        return req.respond({
                            status: 200,
                            contentType: 'application/json',
                            body: manifestJson,
                        });
                    }
                    const match = url.match(/\/vendor\/bg-removal-data\/(adapt-[abcw])$/);
                    if (!match) return req.continue();
                    const key = match[1];
                    reqCounts[key] += 1;
                    if (key === 'adapt-c' && failAdaptC) {
                        return req.abort('failed');
                    }
                    return req.respond({
                        status: 200,
                        contentType: 'application/octet-stream',
                        body: 'abcd',
                    });
                });
                await page3.goto(`http://localhost:${PORT}/tools/passport-photo/`, {
                    waitUntil: 'networkidle2',
                });
                const failRes = await page3.evaluate(async () => {
                    await window.NexusTools.loadScript('js/nexus-engines.js');
                    await caches.delete('nexus-bg-model-v1');
                    localStorage.removeItem('nexus-bg-model-cached');
                    try {
                        // Use short totalDownloadTimeoutMs so 6-attempt backoff finishes quickly in test.
                        await window.NexusTools.ensureBgModel({ totalDownloadTimeoutMs: 1500 });
                        return { threw: false };
                    } catch (err) {
                        return {
                            threw: true,
                            sentryContext: err.sentryContext || null,
                            bytesDone: err.bytesDone,
                        };
                    }
                });
                if (
                    !failRes.threw ||
                    failRes.sentryContext?.level !== 'warning' ||
                    failRes.sentryContext?.fingerprint?.[0] !== 'bg-model-download'
                ) {
                    throw new Error(
                        `Expected warning + bg-model-download fingerprint on failure: ${JSON.stringify(failRes)}`
                    );
                }

                // Now allow adapt-c to succeed and retry — adapt-a and adapt-b must be skipped (served from BG_MODEL_CACHE).
                failAdaptC = false;
                const aBeforeRetry = reqCounts['adapt-a'];
                const bBeforeRetry = reqCounts['adapt-b'];
                const retryOk = await page3.evaluate(async () => {
                    return window.NexusTools.ensureBgModel();
                });
                await page3.close();
                await page.setRequestInterception(false);
                page.removeAllListeners('request');

                if (
                    !retryOk ||
                    reqCounts['adapt-a'] !== aBeforeRetry ||
                    reqCounts['adapt-b'] !== bBeforeRetry
                ) {
                    throw new Error(
                        `Retry did not skip cached chunks: retryOk=${retryOk}, counts=${JSON.stringify(reqCounts)}, before=${aBeforeRetry}/${bBeforeRetry}`
                    );
                }
                console.log('Sentry warning/fingerprint & cache-skipping retry tests passed.');
            }

            // 7. Inference timeout terminates worker, next call creates new worker;
            //    concurrent job cancels first; 4000x3000 passport white-bg downscales to <=1800 JPEG
            //    and produces exact preset digital export (630x810) & print sheet (1800x1200).
            {
                const page4 = await browser.newPage();
                await page4.goto(`http://localhost:${PORT}/tools/passport-photo/`, {
                    waitUntil: 'networkidle2',
                });

                const inferRes = await page4.evaluate(async () => {
                    await window.NexusTools.loadScript('js/nexus-engines.js');
                    await window.NexusTools.loadScript('js/passport-studio.js');

                    // Make a tiny valid 16x16 PNG blob for fake worker replies.
                    const tc = document.createElement('canvas');
                    tc.width = 16;
                    tc.height = 16;
                    tc.getContext('2d').fillRect(0, 0, 16, 16);
                    const tinyPng = await new Promise((r) => tc.toBlob(r, 'image/png'));

                    // Spy on Worker and NexusSentry.captureException.
                    const OrigWorker = window.Worker;
                    const workers = [];
                    const sentryCalls = [];
                    const origCapture = window.NexusSentry?.captureException;
                    window.NexusSentry = window.NexusSentry || {};
                    window.NexusSentry.captureException = (err, ctx) => {
                        sentryCalls.push({ msg: err?.message || '', ctx });
                    };

                    let workerMode = 'hang'; // 'hang' | 'succeed'
                    const postedImages = [];
                    window.Worker = function FakeWorker() {
                        const w = {
                            terminated: false,
                            posted: 0,
                            onmessage: null,
                            onerror: null,
                            terminate() {
                                w.terminated = true;
                            },
                            postMessage(msg) {
                                w.posted += 1;
                                if (msg.image) {
                                    createImageBitmap(msg.image).then((b) => {
                                        postedImages.push({
                                            type: msg.image.type,
                                            w: b.width,
                                            h: b.height,
                                        });
                                        b.close();
                                    });
                                }
                                if (workerMode === 'succeed') {
                                    setTimeout(async () => {
                                        if (!w.terminated && w.onmessage) {
                                            // Return a downscaled transparent cutout matching msg.image dimensions
                                            // with an opaque centered subject (25%..75%) and transparent background.
                                            let replyBlob = tinyPng;
                                            if (msg.image) {
                                                const ib = await createImageBitmap(msg.image);
                                                const mc = document.createElement('canvas');
                                                mc.width = ib.width;
                                                mc.height = ib.height;
                                                const mctx = mc.getContext('2d');
                                                mctx.fillStyle = '#000000';
                                                mctx.fillRect(
                                                    Math.round(ib.width * 0.25),
                                                    Math.round(ib.height * 0.25),
                                                    Math.round(ib.width * 0.5),
                                                    Math.round(ib.height * 0.5)
                                                );
                                                ib.close();
                                                replyBlob = await new Promise((r) =>
                                                    mc.toBlob(r, 'image/png')
                                                );
                                            }
                                            w.onmessage({
                                                data: { type: 'done', id: msg.id, blob: replyBlob },
                                            });
                                        }
                                    }, 20);
                                }
                            },
                        };
                        workers.push(w);
                        return w;
                    };

                    // Seed cache so ensureBgModel() succeeds immediately without network.
                    const origEnsure = window.NexusTools.ensureBgModel;
                    window.NexusTools.ensureBgModel = async () => true;
                    window.NexusTools.verifyBgModelCached = async () => true;

                    // (a) Timeout terminates worker #0, attaches warning + bg-processing-timeout fingerprint.
                    let timeoutErr = null;
                    workerMode = 'hang';
                    try {
                        await window.NexusTools.removeBackground(tinyPng, {
                            inferenceTimeoutMs: 80,
                            featherPx: 0,
                        });
                    } catch (e) {
                        timeoutErr = e;
                    }
                    const worker0Terminated = workers[0]?.terminated === true;

                    // (b) Next call creates worker #1 and succeeds.
                    workerMode = 'succeed';
                    const okOut = await window.NexusTools.removeBackground(tinyPng, {
                        inferenceTimeoutMs: 2000,
                        featherPx: 0,
                    });
                    const worker1CreatedAndOk = workers.length === 2 && okOut && okOut.size > 0;

                    // (c) Starting a second job while one is in flight cancels the first.
                    workerMode = 'hang';
                    const p1 = window.NexusTools.removeBackground(tinyPng, {
                        inferenceTimeoutMs: 5000,
                        featherPx: 0,
                    }).catch((e) => e);
                    for (let i = 0; i < 30 && (workers[1]?.posted || 0) < 2; i++) {
                        await new Promise((r) => setTimeout(r, 10));
                    }
                    workerMode = 'succeed';
                    const p2Out = await window.NexusTools.removeBackground(tinyPng, {
                        inferenceTimeoutMs: 2000,
                        featherPx: 0,
                    });
                    const p1Err = await p1;
                    const cancelledOk =
                        p1Err instanceof Error &&
                        p1Err.bgCancelled === true &&
                        /cancelled/i.test(p1Err.message) &&
                        workers[1]?.terminated === true &&
                        workers.length === 3 &&
                        p2Out &&
                        p2Out.size > 0;

                    // (d) 4000x3000 landscape & 3000x4000 portrait passport white-bg:
                    //     worker receives <=1800 JPEG, state.bitmap stays full-res, crop >= 810,
                    //     background is pure white (255,255,255) and subject keeps source colour.
                    const bigC = document.createElement('canvas');
                    bigC.width = 4000;
                    bigC.height = 3000;
                    const bigCtx = bigC.getContext('2d');
                    bigCtx.fillStyle = '#334455';
                    bigCtx.fillRect(0, 0, 4000, 3000);
                    bigCtx.fillStyle = '#2a6fdb';
                    bigCtx.fillRect(1000, 750, 2000, 1500);
                    const bigBlob = await new Promise((r) => bigC.toBlob(r, 'image/jpeg', 0.95));
                    const bigFile = new File([bigBlob], 'big-portrait.jpg', {
                        type: 'image/jpeg',
                    });

                    postedImages.length = 0;
                    workerMode = 'succeed';
                    await window.NexusPassportStudio.loadPhoto(bigFile, 'india-passport-seva', {
                        whiteBackground: true,
                        runPrecheck: true,
                    });
                    await new Promise((r) => setTimeout(r, 30));
                    const passportWorkerInput = postedImages[0] || null;
                    const landscapeBitmapSize = window.NexusPassportStudio.getBitmapSize();
                    const landscapeCropRect = window.NexusPassportStudio.getExportCropRect();

                    const digitalBlob = await window.NexusPassportStudio.renderDigitalExport({
                        allowOversize: true,
                    });
                    const digitalBmp = await createImageBitmap(digitalBlob);
                    const digitalDims = { w: digitalBmp.width, h: digitalBmp.height };
                    const sampleC = document.createElement('canvas');
                    sampleC.width = digitalBmp.width;
                    sampleC.height = digitalBmp.height;
                    const sampleCtx = sampleC.getContext('2d');
                    sampleCtx.drawImage(digitalBmp, 0, 0);
                    const bgPx = Array.from(sampleCtx.getImageData(5, 5, 1, 1).data);
                    const subjPx = Array.from(
                        sampleCtx.getImageData(
                            Math.floor(digitalBmp.width / 2),
                            Math.floor(digitalBmp.height / 2),
                            1,
                            1
                        ).data
                    );
                    digitalBmp.close();

                    let sheetBlob = null;
                    const origDl = window.NexusTools.downloadBlob;
                    window.NexusTools.downloadBlob = (b) => {
                        sheetBlob = b;
                    };
                    await window.NexusPassportStudio.generatePrintSheet();
                    window.NexusTools.downloadBlob = origDl;
                    const sheetBmp = await createImageBitmap(sheetBlob);
                    const sheetDims = { w: sheetBmp.width, h: sheetBmp.height };
                    sheetBmp.close();

                    // Portrait 3000x4000 source
                    const portC = document.createElement('canvas');
                    portC.width = 3000;
                    portC.height = 4000;
                    const portCtx = portC.getContext('2d');
                    portCtx.fillStyle = '#334455';
                    portCtx.fillRect(0, 0, 3000, 4000);
                    portCtx.fillStyle = '#2a6fdb';
                    portCtx.fillRect(750, 1000, 1500, 2000);
                    const portBlob = await new Promise((r) => portC.toBlob(r, 'image/jpeg', 0.95));
                    const portFile = new File([portBlob], 'port-3000x4000.jpg', {
                        type: 'image/jpeg',
                    });
                    postedImages.length = 0;
                    await window.NexusPassportStudio.loadPhoto(portFile, 'india-passport-seva', {
                        whiteBackground: true,
                        runPrecheck: true,
                    });
                    await new Promise((r) => setTimeout(r, 30));
                    const portraitWorkerInput = postedImages[0] || null;
                    const portraitBitmapSize = window.NexusPassportStudio.getBitmapSize();

                    // (e) Processing timeout in passport-studio reports level=warning + bg-processing-timeout.
                    workerMode = 'hang';
                    window.NexusTools.removeBackground = async () => {
                        const e = new Error('Background removal processing timed out');
                        e.bgPhase = 'processing';
                        e.bgTimedOut = true;
                        e.elapsedMs = 120001;
                        e.sentryContext = {
                            level: 'warning',
                            fingerprint: ['bg-processing-timeout'],
                            phase: 'processing',
                            elapsedMs: 120001,
                            inputWidth: 4000,
                            inputHeight: 3000,
                            lowSpec: false,
                            deviceMemory: null,
                            hardwareConcurrency: 4,
                        };
                        throw e;
                    };
                    sentryCalls.length = 0;
                    document.getElementById('passport-bg-retry-btn')?.click();
                    for (let i = 0; i < 40 && sentryCalls.length === 0; i++) {
                        await new Promise((r) => setTimeout(r, 20));
                    }
                    const continueVisible = !document
                        .getElementById('passport-bg-continue-btn')
                        ?.classList.contains('is-hidden');

                    window.Worker = OrigWorker;
                    window.NexusTools.ensureBgModel = origEnsure;
                    if (origCapture) window.NexusSentry.captureException = origCapture;

                    return {
                        worker0Terminated,
                        timeoutLevel: timeoutErr?.sentryContext?.level,
                        timeoutFp: timeoutErr?.sentryContext?.fingerprint,
                        worker1CreatedAndOk,
                        cancelledOk,
                        passportWorkerInput,
                        landscapeBitmapSize,
                        landscapeCropRect,
                        bgPx,
                        subjPx,
                        portraitWorkerInput,
                        portraitBitmapSize,
                        digitalDims,
                        sheetDims,
                        passportSentry: sentryCalls[0]?.ctx || null,
                        continueVisible,
                    };
                });
                await page4.close();

                const isPureWhite = (px) => px && px[0] >= 253 && px[1] >= 253 && px[2] >= 253;
                const isSubjectBlue = (px) =>
                    px &&
                    Math.abs(px[0] - 42) <= 15 &&
                    Math.abs(px[1] - 111) <= 15 &&
                    Math.abs(px[2] - 219) <= 15;

                if (
                    !inferRes.worker0Terminated ||
                    inferRes.timeoutLevel !== 'warning' ||
                    JSON.stringify(inferRes.timeoutFp) !==
                        JSON.stringify(['bg-processing-timeout']) ||
                    !inferRes.worker1CreatedAndOk ||
                    !inferRes.cancelledOk ||
                    !inferRes.passportWorkerInput ||
                    inferRes.passportWorkerInput.type !== 'image/jpeg' ||
                    Math.max(inferRes.passportWorkerInput.w, inferRes.passportWorkerInput.h) >
                        1800 ||
                    inferRes.landscapeBitmapSize?.w !== 4000 ||
                    inferRes.landscapeBitmapSize?.h !== 3000 ||
                    !inferRes.landscapeCropRect ||
                    inferRes.landscapeCropRect.h < 810 ||
                    !isPureWhite(inferRes.bgPx) ||
                    !isSubjectBlue(inferRes.subjPx) ||
                    !inferRes.portraitWorkerInput ||
                    inferRes.portraitWorkerInput.type !== 'image/jpeg' ||
                    Math.max(inferRes.portraitWorkerInput.w, inferRes.portraitWorkerInput.h) >
                        1800 ||
                    inferRes.portraitBitmapSize?.w !== 3000 ||
                    inferRes.portraitBitmapSize?.h !== 4000 ||
                    inferRes.digitalDims.w !== 630 ||
                    inferRes.digitalDims.h !== 810 ||
                    inferRes.sheetDims.w !== 1800 ||
                    inferRes.sheetDims.h !== 1200 ||
                    inferRes.passportSentry?.level !== 'warning' ||
                    JSON.stringify(inferRes.passportSentry?.fingerprint) !==
                        JSON.stringify(['bg-processing-timeout']) ||
                    !inferRes.continueVisible
                ) {
                    throw new Error(
                        `Inference timeout / cancellation / downscale test failed: ${JSON.stringify(inferRes)}`
                    );
                }
                console.log(
                    'Worker termination, cancellation, full-res composite & timeout UX tests passed.',
                    { landscapeCropH: Math.round(inferRes.landscapeCropRect.h) }
                );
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
