const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { writeTestImage } = require('./scripts/test-fixtures');
const { isIgnoredExternal } = require('./scripts/test-ignore-external');
const { analyzeBackground } = require('./public/js/tools/photo-bg-analyze.js');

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

function runBackgroundFixtures() {
    const W = 100;
    const H = 120;
    // Face centred; chin above the bottom 40% shirt band.
    const faceBox = { x: 30, y: 20, width: 40, height: 50 }; // chinY = 70
    const shirtTop = Math.floor(H * 0.6); // 72

    const fixtures = [
        {
            name: 'pure white #FFFFFF',
            expect: 'pass',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#FFFFFF')),
        },
        {
            name: 'off-white #F4F4F2',
            expect: 'pass',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#F4F4F2')),
        },
        {
            name: 'light grey #DCDCDC',
            expect: 'warn',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#DCDCDC')),
        },
        {
            name: 'mid grey #AAAAAA',
            expect: 'warn',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#AAAAAA')),
        },
        {
            name: 'beige #E8DCC8',
            expect: 'warn',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#E8DCC8')),
        },
        {
            name: 'light blue #CFE3F5',
            expect: 'warn',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#CFE3F5')),
        },
        {
            name: 'dark #404040',
            expect: 'warn',
            paint: (data, w, h) => fillRect(data, w, h, 0, 0, w, h, hexRgb('#404040')),
        },
        {
            name: 'white with strong side shadow',
            expect: 'warn',
            paint: (data, w, h) => {
                fillRect(data, w, h, 0, 0, Math.floor(w / 2), h, hexRgb('#FFFFFF'));
                fillRect(data, w, h, Math.floor(w / 2), 0, w, h, hexRgb('#B4B4B4'));
            },
        },
        {
            name: 'white wall + dark shirt bottom 40%',
            expect: 'pass',
            paint: (data, w, h) => {
                fillRect(data, w, h, 0, 0, w, h, hexRgb('#FFFFFF'));
                fillRect(data, w, h, 0, shirtTop, w, h, hexRgb('#404040'));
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
                    `(mean=${result.mean.toFixed(1)}, chroma=${result.chroma.toFixed(1)}, std=${result.stdDev.toFixed(1)})`
            );
        }
    }
    console.log('Background fixture readings:');
    readings.forEach((r) => {
        console.log(
            `  ${r.name}: status=${r.status}` +
                (r.warnKind ? `/${r.warnKind}` : '') +
                ` mean=${r.mean.toFixed(1)} chroma=${r.chroma.toFixed(1)} stdDev=${r.stdDev.toFixed(1)}`
        );
    });
    console.log('Background fixture tests passed (9/9).');
    return readings;
}

if (!fs.existsSync(DIST)) {
    console.error('Run npm run build before npm test');
    process.exit(1);
}

runBackgroundFixtures();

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
                const sidebar = document.querySelector('#tool-panel-passport-studio .passport-sidebar');
                const dropZone = document.querySelector('#passport-drop-zone');
                if (!sidebar || !dropZone) return null;
                return sidebar.getBoundingClientRect().top < dropZone.getBoundingClientRect().top;
            });
            if (!passportLayout) {
                throw new Error('Passport presets should appear before drop zone on mobile');
            }
            console.log('Passport mobile preset order test passed.');

            const compressionExpanded = await page.evaluate(async () => {
                await window.__NEXUS_NAVIGATE_TOOL('compress');
                return document.querySelector('#panel-compress [data-default-collapsed-mobile] [data-settings-toggle]')
                    ?.getAttribute('aria-expanded');
            });
            if (compressionExpanded !== 'false') {
                throw new Error(`Compression settings should be collapsed on mobile, got: ${compressionExpanded}`);
            }
            console.log('Mobile compression settings collapse test passed.');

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
