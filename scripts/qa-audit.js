#!/usr/bin/env node
/**
 * Full-app QA audit — runs against dist/ on TEST_PORT (default 3099).
 * Usage: npm run build && node scripts/qa-audit.js
 */
const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { createQaFixtures } = require('./test-fixtures');
const { isIgnoredExternal } = require('./test-ignore-external');

const PORT = process.env.TEST_PORT || 3099;
const DIST = path.join(__dirname, '..', 'dist');

const issues = [];
const passes = [];

function pass(msg) {
    passes.push(msg);
    console.log('  ✓', msg);
}

function fail(msg, detail) {
    const line = detail ? `${msg} — ${detail}` : msg;
    issues.push(line);
    console.log('  ✗', line);
}

async function clickTab(page, tool) {
    await page.evaluate((t) => {
        const menuLink = document.querySelector(`.tools-menu__panel a[data-tool="${t}"]`);
        const headerLink = document.querySelector(`.site-header__link[data-tool="${t}"]`);
        const legacy = document.querySelector(`.tool-nav-link[data-tool="${t}"]`);
        const el = menuLink || headerLink || legacy;
        if (el) el.click();
        else if (typeof window.__NEXUS_NAVIGATE_TOOL === 'function') window.__NEXUS_NAVIGATE_TOOL(t);
    }, tool);
    await page.waitForFunction(
        (t) => !document.querySelector(`[data-tool-panel="${t}"]`)?.classList.contains('is-hidden'),
        { timeout: 5000 },
        tool
    );
}

async function main() {
    if (!fs.existsSync(DIST)) {
        console.error('Run npm run build first');
        process.exit(1);
    }

    const fixtures = createQaFixtures();
    await fixtures.ready();
    const TEST_IMAGE = fixtures.image;
    const TEST_SVG = fixtures.svg;
    const TEST_PDF1 = fixtures.pdf1;
    const TEST_PDF2 = fixtures.pdf2;

    const { createCfHeadersMiddleware } = require('./cf-headers-middleware');
    const { mountDistStatic, distGuideExists } = require('./serve-dist');
    const app = express();
    // Serve production CSP / headers from dist/_headers so QA matches Cloudflare.
    app.use(createCfHeadersMiddleware(path.join(DIST, '_headers')));
    // Mirror Workers html_handling: /guides/foo → guides/foo.html
    mountDistStatic(app, DIST, {
        setHeaders(res, fp) {
            if (fp.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
        },
    });

    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, () => resolve(s));
    });
    console.log(`QA audit → http://localhost:${PORT}\n`);

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    const consoleErrors = [];

    page.on('console', (msg) => {
        if (msg.type() === 'error') {
            const t = msg.text();
            if (isIgnoredExternal(t)) return;
            consoleErrors.push(t);
        }
    });
    page.on('pageerror', (err) => {
        const t = String(err);
        if (isIgnoredExternal(t)) return;
        consoleErrors.push(t);
    });

    async function assertHeaderLayout(pagePath, width, height) {
        await page.setViewport({ width, height, deviceScaleFactor: 1 });
        await page.goto(`http://localhost:${PORT}${pagePath}`, {
            waitUntil: 'domcontentloaded',
            timeout: 30000,
        });
        await page.waitForSelector('.site-header', { timeout: 10000 });
        const result = await page.evaluate(() => {
            const header = document.querySelector('.site-header');
            const h1 = document.querySelector('h1');
            if (!header || !h1) return { ok: false, reason: 'missing header or h1' };
            const hb = header.getBoundingClientRect();
            const h1b = h1.getBoundingClientRect();
            if (Math.abs(hb.height - 56) > 1) {
                return { ok: false, reason: `header height ${hb.height}` };
            }
            const interactive = [...header.querySelectorAll('a, button, [role="button"]')].filter(
                (el) => {
                    const st = getComputedStyle(el);
                    if (st.display === 'none' || st.visibility === 'hidden') return false;
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && r.height > 0;
                }
            );
            for (const el of interactive) {
                const r = el.getBoundingClientRect();
                // Allow tiny subpixel bleed; menus panels are excluded (hidden)
                if (r.top < hb.top - 1 || r.bottom > hb.bottom + 1 || r.left < hb.left - 1 || r.right > hb.right + 1) {
                    if (el.closest('.tools-menu__panel')) continue;
                    return {
                        ok: false,
                        reason: `control outside header: ${el.id || el.className || el.tagName}`,
                        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
                        header: { top: hb.top, bottom: hb.bottom, left: hb.left, right: hb.right },
                    };
                }
            }
            if (hb.bottom > h1b.top + 0.5) {
                return { ok: false, reason: `header bottom ${hb.bottom} > h1 top ${h1b.top}` };
            }
            return { ok: true, controls: interactive.length };
        });
        const label = `Header layout ${pagePath} @ ${width}x${height}`;
        if (result.ok) pass(label);
        else fail(label, JSON.stringify(result));
    }

    try {
        console.log('Header layout (Phase 4.1)');
        for (const size of [
            { w: 390, h: 844 },
            { w: 1440, h: 900 },
        ]) {
            for (const path of ['/', '/ar/', '/tools/photo-checker/', '/ar/tools/photo-checker/']) {
                await assertHeaderLayout(path, size.w, size.h);
            }
        }

        console.log('\nNavigation & routing');
        await page.setViewport({ width: 1400, height: 900 });
        await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        pass('Home page loads');

        const tabs = [
            'compress', 'images-to-pdf', 'pdf-suite', 'svg', 'passport-studio',
            'photo-checker', 'redactor', 'ai-upscaler', 'heic-converter',
            'format-converter', 'image-cropper', 'collage-maker', 'remove-bg'
        ];
        // Open All tools menu once to verify disclosure + crawlable links
        const menuOpened = await page.evaluate(() => {
            const btn = document.getElementById('tools-menu-btn');
            if (!btn) return false;
            btn.click();
            const panel = document.getElementById('tools-menu-panel');
            return panel && !panel.hidden && panel.querySelectorAll('a[data-tool]').length >= 13;
        });
        if (menuOpened) pass('All tools menu opens with 13+ tool links');
        else fail('All tools menu missing or incomplete');
        await page.evaluate(() => document.getElementById('tools-menu-btn')?.click());

        for (const tool of tabs) {
            await clickTab(page, tool);
            const visible = await page.evaluate((t) => {
                const panel = document.querySelector(`[data-tool-panel="${t}"]`);
                const current = document.querySelector(`[data-tools-menu] a[data-tool="${t}"][aria-current="page"], .site-header__link[data-tool="${t}"][aria-current="page"], .tool-nav-link[data-tool="${t}"].active`);
                return panel && !panel.classList.contains('is-hidden') && !!current;
            }, tool);
            if (visible) pass(`Tab switch: ${tool}`);
            else fail(`Tab switch failed: ${tool}`);
        }

        await clickTab(page, 'compress');
        await page.evaluate(() => {
            const chip = [...document.querySelectorAll('.seo-tool-chips a')].find(a => a.textContent.includes('Passport') || a.href.includes('passport'));
            chip?.click();
        });
        await page.waitForFunction(() => {
            const panel = document.getElementById('tool-panel-passport-studio');
            return panel && !panel.classList.contains('is-hidden');
        }, { timeout: 5000 });
        pass('Footer chip navigates to Passport Studio');

        // ── Theme ──
        console.log('\nTheme');
        await clickTab(page, 'compress');
        const beforeTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
        await page.click('#theme-toggle');
        await page.waitForFunction((b) => document.documentElement.getAttribute('data-theme') !== b, {}, beforeTheme);
        const afterTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
        if (afterTheme !== beforeTheme) pass(`Theme toggles (${beforeTheme} → ${afterTheme})`);
        else fail('Theme toggle did not change data-theme');
        await page.click('#theme-toggle');

        // ── Image Compressor ──
        console.log('\nImage Compressor');
        await clickTab(page, 'compress');
        await page.evaluate(() => localStorage.removeItem('nexuscompress-settings'));
        await page.reload({ waitUntil: 'domcontentloaded' });

        const fileInput = await page.$('#file-input');
        await fileInput.uploadFile(TEST_IMAGE);
        await page.click('#start-compress-btn');
        await page.waitForSelector('.download-btn:not(.is-hidden)', { timeout: 15000 });
        pass('Single image compress + download button appears');

        const cardCount = await page.$$eval('.result-card', (els) => els.length);
        if (cardCount >= 1) pass('Result card rendered');
        else fail('No result card after upload');

        await page.evaluate(() => {
            document.getElementById('view-table')?.scrollIntoView({ block: 'center' });
            document.getElementById('view-table')?.click();
        });
        await page.waitForFunction(
            () => document.getElementById('view-table')?.getAttribute('aria-pressed') === 'true',
            { timeout: 3000 }
        );
        const tableVisible = await page.evaluate(
            () => !document.getElementById('results-table-wrap')?.classList.contains('is-hidden')
        );
        if (tableVisible) pass('Table view toggle');
        else fail('Table view not shown');

        await page.evaluate(() => document.getElementById('view-cards')?.click());
        await fileInput.uploadFile(TEST_IMAGE);
        await page.click('#start-compress-btn');
        await page.waitForFunction(() => document.querySelectorAll('.download-btn:not(.is-hidden)').length >= 2, { timeout: 15000 });
        await page.waitForSelector('#download-all-btn:not(.is-hidden)', { timeout: 5000 });
        pass('Download ZIP button visible with 2+ files');

        await page.waitForSelector('.compare-view-btn:not([disabled])', { timeout: 10000 });
        await page.evaluate(() => document.querySelector('.result-card .compare-view-btn')?.click());
        await page.waitForSelector('#compare-modal:not(.is-hidden)', { timeout: 5000 });
        pass('Compare modal opens');
        await page.click('#compare-modal-close');
        await page.waitForFunction(() => document.getElementById('compare-modal')?.classList.contains('is-hidden'), { timeout: 5000 });

        await page.evaluate(() => document.getElementById('clear-all-btn')?.scrollIntoView({ block: 'center' }));
        await page.click('#clear-all-btn');
        await page.waitForFunction(
            () => document.getElementById('results-container')?.classList.contains('is-hidden'),
            { timeout: 5000 }
        );
        pass('Clear all resets results');

        // ── Compress panel (Phase 5a) ──
        console.log('\nCompress panel presets');
        const presetIds = ['balanced', 'emirates-id', 'mohre', 'whatsapp', 'email', 'web'];
        for (const id of presetIds) {
            const ok = await page.evaluate((pid) => {
                window.__NEXUS_SET_COMPRESS_FOR?.(pid, { silent: true });
                const s = window.__NEXUS_GET_SETTINGS?.();
                const q = window.__NEXUS_COMPRESSOR_QUICK || {};
                if (!s) return false;
                if (pid === 'balanced') {
                    return (
                        Math.round(s.quality * 100) === 80 &&
                        s.format === 'auto' &&
                        !s.maxWidth &&
                        !s.targetSizeKb
                    );
                }
                const p = q[pid];
                if (!p) return false;
                return (
                    Math.round(s.quality * 100) === p.quality &&
                    s.format === p.format &&
                    (s.maxWidth || null) === (p.maxWidth || null) &&
                    (s.targetSizeKb || null) === (p.targetSizeKb || null)
                );
            }, id);
            if (ok) pass(`Preset ${id} matches getSettings()`);
            else fail(`Preset ${id} getSettings() mismatch`);
        }

        const customSwitch = await page.evaluate(() => {
            window.__NEXUS_SET_COMPRESS_FOR?.('whatsapp', { silent: true });
            const quality = document.getElementById('quality');
            quality.value = '55';
            quality.dispatchEvent(new Event('input', { bubbles: true }));
            const selected = document.querySelector('input[name="compress-for"]:checked')?.value;
            const s = window.__NEXUS_GET_SETTINGS?.();
            return {
                selected,
                qualityUi: s?.qualityUi || quality.value,
            };
        });
        if (customSwitch.selected === 'custom' && String(customSwitch.qualityUi) === '55') {
            pass('Editing quality on WhatsApp switches to Custom and keeps value');
        } else {
            fail('Custom switch after edit failed', JSON.stringify(customSwitch));
        }

        const legacyLoad = await page.evaluate(() => {
            localStorage.setItem(
                'nexuscompress-settings',
                JSON.stringify({
                    preset: 'custom',
                    uaePreset: 'emirates-id',
                    qualityUi: '80',
                    format: 'image/jpeg',
                    maxWidth: '1600',
                    maxHeight: '',
                    targetSizeValue: '200',
                    targetSizeUnit: 'kb',
                    scalePercent: '100',
                    aspectRatio: '',
                    renamePattern: '{name}-compressed.{ext}',
                    fixOrientation: true,
                })
            );
            return true;
        });
        if (legacyLoad) {
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.waitForFunction(
                () => document.querySelector('input[name="compress-for"]:checked')?.value === 'emirates-id',
                { timeout: 8000 }
            );
            pass('Legacy localStorage maps to Emirates ID row');
        }

        // ── Images to PDF ──
        console.log('\nImages to PDF');
        await clickTab(page, 'images-to-pdf');
        const itpInput = await page.$('#itp-input');
        await itpInput.uploadFile(TEST_IMAGE);
        await page.waitForFunction(() => document.querySelectorAll('#itp-list .tool-file-item').length >= 1, { timeout: 5000 });
        pass('Images to PDF file list populated');

        const buildDisabled = await page.$eval('#itp-build', (el) => el.disabled);
        if (!buildDisabled) pass('Build PDF enabled after adding image');
        else fail('Build PDF still disabled after adding image');

        await page.click('#itp-build');
        await page.waitForFunction(() => {
            const btn = document.getElementById('itp-build');
            return btn && !btn.disabled && btn.textContent.includes('Download PDF');
        }, { timeout: 20000 });
        pass('PDF build completes');

        // ── PDF Merge & Split ──
        console.log('\nPDF Merge & Split');
        await clickTab(page, 'pdf-suite');
        await page.click('[data-pdf-tab="merge"]');

        const mergeInput = await page.$('#pdf-merge-input');
        await mergeInput.uploadFile(TEST_PDF1);
        await mergeInput.uploadFile(TEST_PDF2);
        await page.waitForFunction(() => document.querySelectorAll('#pdf-merge-list .tool-file-item').length >= 2, { timeout: 5000 });
        pass('PDF merge list has 2 files');

        await page.click('#pdf-merge-btn');
        await page.waitForFunction(() => {
            const btn = document.getElementById('pdf-merge-btn');
            return btn && btn.textContent.includes('Download merged PDF');
        }, { timeout: 20000 });
        pass('PDF merge completes');

        await page.click('[data-pdf-tab="split"]');
        const splitInput = await page.$('#pdf-split-input');
        await splitInput.uploadFile(TEST_PDF1);
        await page.waitForFunction(() => {
            const info = document.getElementById('pdf-split-info');
            return info && info.textContent && info.textContent.length > 0;
        }, { timeout: 10000 });
        pass('PDF split shows file info');

        await page.evaluate(() => {
            document.getElementById('pdf-split-btn')?.scrollIntoView({ block: 'center' });
            document.getElementById('pdf-split-btn')?.click();
        });
        await page.waitForFunction(() => {
            const btn = document.getElementById('pdf-split-btn');
            return btn && !btn.disabled;
        }, { timeout: 15000 });
        pass('PDF split completes');

        // ── SVG Optimizer ──
        console.log('\nSVG Optimizer');
        await clickTab(page, 'svg');
        const svgInput = await page.$('#svg-input');
        await svgInput.uploadFile(TEST_SVG);
        await page.waitForFunction(() => {
            const after = document.getElementById('svg-after');
            return after && after.value && after.value.length > 0;
        }, { timeout: 5000 });
        const optimized = await page.$eval('#svg-after', (el) => el.value);
        const stripped = !optimized.includes('<!-- comment -->') && !optimized.includes('metadata');
        if (stripped) pass('SVG optimizer strips comments/metadata');
        else fail('SVG optimizer did not strip bloat', optimized.slice(0, 80));

        const dlDisabled = await page.$eval('#svg-download', (el) => el.disabled);
        if (!dlDisabled) pass('SVG download enabled');
        else fail('SVG download still disabled');

        // ── Passport Studio ──
        console.log('\nPassport Studio');
        await clickTab(page, 'passport-studio');
        await page.select('#passport-preset-select', 'india-passport-seva');
        await page.waitForFunction(() => {
            const w = document.getElementById('passport-warnings');
            return w && !w.classList.contains('is-hidden') && w.textContent.includes('ICAO');
        }, { timeout: 3000 });
        pass('Passport preset shows India warnings');

        // Skip white-BG before upload so CI isn't gated on ONNX / consent races.
        async function disablePassportWhiteBg() {
            await page.evaluate(() => {
                const t = document.getElementById('passport-white-bg');
                if (t && t.checked) {
                    t.checked = false;
                    t.dispatchEvent(new Event('change', { bubbles: true }));
                }
            });
            await page.waitForFunction(
                () => {
                    const t = document.getElementById('passport-white-bg');
                    const prog = document.getElementById('passport-bg-progress');
                    const consent = document.getElementById('passport-bg-consent');
                    const toggleOff = !t || !t.checked;
                    const progIdle = !prog || prog.classList.contains('is-hidden');
                    const consentIdle = !consent || consent.classList.contains('is-hidden');
                    return toggleOff && progIdle && consentIdle;
                },
                { timeout: 15000 }
            ).catch(() => {});
        }

        async function exportPassportDigital(label) {
            await disablePassportWhiteBg();
            await page.waitForSelector('#passport-export-digital:not([disabled])', { timeout: 10000 });
            await page.evaluate(() => {
                document.getElementById('passport-export-digital')?.click();
            });
            await page.waitForFunction(() => {
                const st = document.getElementById('passport-studio-status');
                return st && /Saved:|تم الحفظ|KB/i.test(st.textContent || '');
            }, { timeout: 45000 });
            pass(label);
        }

        await disablePassportWhiteBg();
        const photoInput = await page.$('#passport-photo-input');
        await photoInput.uploadFile(TEST_IMAGE);
        await page.waitForFunction(() => {
            const editor = document.getElementById('passport-editor');
            return editor && !editor.classList.contains('is-hidden');
        }, { timeout: 5000 });
        pass('Passport photo loads editor');

        const exportHidden = await page.evaluate(() => {
            const actions = document.getElementById('passport-export-actions');
            const legacy = document.getElementById('passport-sidebar-export');
            const btn = document.getElementById('passport-export-digital');
            const actionsHidden = actions ? actions.classList.contains('is-hidden') : true;
            const legacyHidden = legacy ? legacy.classList.contains('is-hidden') : false;
            return (actionsHidden && legacyHidden) || !btn;
        });
        if (!exportHidden) pass('Export controls visible after photo');
        else fail('Export sidebar still hidden after photo');

        await exportPassportDigital('Passport digital export succeeds');

        // Phase 8b — Saudi iqama 40×60 export (no KB fail)
        await page.select('#passport-preset-select', 'saudi-iqama');
        await page.waitForFunction(
            () => document.getElementById('passport-preset-select')?.value === 'saudi-iqama',
            { timeout: 3000 }
        );
        const saudiAspect = await page.evaluate(() => {
            return (
                document.getElementById('passport-preview-stage')?.getAttribute('data-aspect') ||
                document.getElementById('passport-preview-wrap')?.getAttribute('data-aspect') ||
                ''
            );
        });
        if (saudiAspect === '40-60') pass('Saudi iqama preset sets 40×60 aspect');
        else fail(`Saudi iqama aspect expected 40-60, got ${saudiAspect}`);
        await exportPassportDigital('Saudi iqama 40×60 digital export succeeds');

        await page.evaluate(() => {
            document.getElementById('passport-clear-photo')?.click();
        });
        await page.waitForFunction(() => {
            const dz = document.getElementById('passport-drop-zone');
            return dz && !dz.classList.contains('is-hidden');
        }, { timeout: 5000 });
        pass('Clear photo resets drop zone');

        // Upload stays enabled: clearing the select restores Emirates ID default
        await page.evaluate(() => {
            window.NexusPassportStudio?.clearPreset?.();
        });
        const restoredPreset = await page.evaluate(() => {
            return document.getElementById('passport-preset-select')?.value || '';
        });
        if (restoredPreset === 'uae-emirates') pass('clearPreset restores Emirates ID default');
        else fail(`clearPreset should restore uae-emirates, got ${restoredPreset}`);
        const lockedHintVisible = await page.evaluate(() => {
            const hint = document.getElementById('passport-drop-locked-hint');
            const dz = document.getElementById('passport-drop-zone');
            return (
                dz?.classList.contains('passport-drop-zone--locked') ||
                (hint && !hint.classList.contains('is-hidden') && !hint.hidden && hint.offsetParent !== null)
            );
        });
        if (!lockedHintVisible) pass('Upload never locked on first visit / after clear');
        else fail('Drop zone still locked or locked hint visible');

        // Phase 8b — Photo Checker Saudi iqama preset
        console.log('\nPhoto Checker Saudi preset');
        await clickTab(page, 'photo-checker');
        const saudiPortal = await page.evaluate(() => {
            const radio = document.querySelector('#pc-portal-list input[value="saudi-iqama"]');
            if (radio) {
                radio.checked = true;
                radio.dispatchEvent(new Event('change', { bubbles: true }));
            }
            const select = document.getElementById('pc-portal-select')?.value || '';
            const manual = document.getElementById('pc-saudi-manual');
            const manualVisible =
                !!manual && !manual.classList.contains('is-hidden') && manual.hidden !== true;
            const option = !!document.querySelector('#pc-portal-select option[value="saudi-iqama"]');
            return { select, manualVisible, option };
        });
        if (saudiPortal.option && saudiPortal.select === 'saudi-iqama') {
            pass('Photo Checker Saudi iqama preset selectable');
        } else {
            fail('Photo Checker Saudi iqama preset missing', JSON.stringify(saudiPortal));
        }
        if (saudiPortal.manualVisible) pass('Saudi manual head-uncovered hint visible');
        else fail('Saudi manual hint not visible after selecting saudi-iqama');

        // Phase 8b.1 — Saudi fixable verdict must not say ICA (EN + AR)
        for (const [locale, pathUrl] of [
            ['en', '/tools/photo-checker/?preset=saudi-iqama'],
            ['ar', '/ar/tools/photo-checker/?preset=saudi-iqama'],
        ]) {
            await page.goto(`http://localhost:${PORT}${pathUrl}`, {
                waitUntil: 'domcontentloaded',
                timeout: 30000,
            });
            await page.waitForSelector('[data-tool-panel="photo-checker"]:not(.is-hidden)', {
                timeout: 10000,
            });
            await page.waitForFunction(
                () => typeof window.NexusPhotoChecker?.paintFixableVerdictForQa === 'function',
                { timeout: 10000 }
            );
            const live = await page.evaluate(() => {
                return window.NexusPhotoChecker.paintFixableVerdictForQa('saudi-iqama');
            });
            if (!/\bICA\b/i.test(live.sub || '')) {
                pass(`Saudi fixable verdict has no ICA (${locale})`);
            } else {
                fail(`Saudi fixable verdict still mentions ICA (${locale})`, live.sub);
            }
            if (/Absher|أبشر/i.test(live.sub || '')) {
                pass(`Saudi fixable verdict names Absher (${locale})`);
            } else {
                fail(`Saudi fixable verdict missing Absher (${locale})`, live.sub);
            }
        }

        // Phase 8b.1 — Saudi guides must resolve extensionlessly (Workers parity)
        console.log('\nSaudi guide routes');
        for (const url of [
            '/guides/saudi-iqama-photo-absher',
            '/guides/saudi-iqama-photo-absher-ar',
        ]) {
            if (!distGuideExists(DIST, url)) {
                fail(`dist missing file for ${url}`);
                continue;
            }
            const res = await page.goto(`http://localhost:${PORT}${url}`, {
                waitUntil: 'domcontentloaded',
                timeout: 20000,
            });
            const status = res?.status?.() || 0;
            const title = await page.title();
            if (status >= 200 && status < 400 && !/Cannot GET/i.test(title) && title) {
                pass(`GET ${url} → ${status} (${title.slice(0, 48)})`);
            } else {
                fail(`GET ${url} failed`, `status=${status} title=${title}`);
            }
        }

        // ── Direct hash load ──
        console.log('\nDirect hash URLs');
        await page.goto(`http://localhost:${PORT}/#passport-studio`, { waitUntil: 'domcontentloaded' });
        const hashTitle = await page.title();
        const hashSeo = await page.evaluate(() => document.getElementById('seo-heading')?.textContent || '');
        const hashAria = await page.evaluate(() => ({
            panelHidden: document.getElementById('tool-panel-passport-studio')?.getAttribute('aria-hidden'),
            tabSelected: document.getElementById('tab-passport-studio')?.getAttribute('aria-selected'),
            tabControls: document.getElementById('tab-passport-studio')?.getAttribute('aria-controls'),
        }));
        if (
            hashTitle.includes('Passport') ||
            hashTitle.includes('Emirates ID') ||
            hashTitle.includes('Photo Maker')
        ) {
            pass('Direct #passport-studio sets document title immediately');
        } else fail('Hash URL title flash', hashTitle);
        if (hashSeo.includes('Passport')) pass('Direct hash sets SEO heading before router');
        else fail('Hash URL SEO heading flash', hashSeo.slice(0, 60));
        if (hashAria.panelHidden === 'false' && hashAria.tabSelected === 'true' && hashAria.tabControls === 'tool-panel-passport-studio') {
            pass('Direct hash ARIA tab/panel wiring correct');
        } else {
            fail('Hash URL ARIA state', JSON.stringify(hashAria));
        }

        await page.goto(`http://localhost:${PORT}/#svg`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(
            () => !document.getElementById('tool-panel-svg')?.classList.contains('is-hidden'),
            { timeout: 8000 }
        );
        pass('Direct #svg hash loads SVG tool');

        // ── Direct tool page URLs ──
        console.log('\nDirect tool page URLs');
        const toolRoutes = [
            { path: '/tools/passport-photo/', title: 'Emirates ID', panelId: 'tool-panel-passport-studio', tabId: 'tab-passport-studio' },
            { path: '/tools/remove-background/', title: 'Background', panelId: 'tool-panel-remove-bg', tabId: 'tab-remove-bg' },
            { path: '/tools/pdf-merge/', title: 'PDF', panelId: 'tool-panel-pdf-suite', tabId: 'tab-pdf-suite' }
        ];
        for (const tr of toolRoutes) {
            await page.goto(`http://localhost:${PORT}${tr.path}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
            const pageTitle = await page.title();
            const pageAria = await page.evaluate((panelId, tabId) => {
                const panel = document.getElementById(panelId);
                const tab = document.getElementById(tabId);
                return {
                    panelHidden: panel ? panel.classList.contains('is-hidden') : true,
                    tabSelected: tab ? tab.getAttribute('aria-selected') : 'false',
                };
            }, tr.panelId, tr.tabId);

            if (pageTitle.includes(tr.title)) pass(`Direct load ${tr.path} sets document title: ${pageTitle}`);
            else fail(`Direct load ${tr.path} title mismatch`, pageTitle);

            if (!pageAria.panelHidden && pageAria.tabSelected === 'true') {
                pass(`Direct load ${tr.path} activates panel and tab correctly`);
            } else {
                fail(`Direct load ${tr.path} ARIA state incorrect`, JSON.stringify(pageAria));
            }
        }

        // ── Phase 6 tool page template (all 13 tools) ──
        console.log('\nPhase 6 tool page template');
        const { pathFor: toolPathFor } = require('./tool-routes');
        const PHASE6 = [
            'compress',
            'photo-checker',
            'passport-studio',
            'images-to-pdf',
            'heic-converter',
            'format-converter',
            'pdf-suite',
            'svg',
            'redactor',
            'ai-upscaler',
            'image-cropper',
            'collage-maker',
            'remove-bg',
        ].map((tool) => ({
            tool,
            path: toolPathFor(tool, 'en'),
            arPath: toolPathFor(tool, 'ar'),
        }));
        const PHASE6A = PHASE6; // alias for check labels below
        const dropHeights = { 1440: [], 390: [] };
        for (const locale of ['en', 'ar']) {
            for (const vp of [
                { w: 1440, h: 900, cols: 2 },
                { w: 390, h: 844, cols: 1 },
            ]) {
                await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
                for (const t of PHASE6A) {
                    const url = locale === 'ar' ? t.arPath : t.path;
                    await page.goto(`http://localhost:${PORT}${url}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
                    await page.waitForSelector(`[data-tool-panel="${t.tool}"]:not(.is-hidden)`, { timeout: 10000 });
                    const report = await page.evaluate((toolId, expectCols) => {
                        const panel = document.querySelector(`[data-tool-panel="${toolId}"]`);
                        if (!panel) return { ok: false, reason: 'missing panel' };
                        const title =
                            panel.querySelector('.tool-page__title') ||
                            panel.querySelector('.compress-hero__title') ||
                            panel.querySelector('.tool-heading');
                        const workspace = panel.querySelector('.tool-page__workspace');
                        const work = panel.querySelector('.tool-page__work');
                        const side = panel.querySelector('.tool-page__panel');
                        const accordion = panel.querySelector(
                            '.tool-page__workspace .settings-card__header[data-settings-toggle], .tool-page__panel .settings-card__header[data-settings-toggle]'
                        );
                        const nestedDetails = panel.querySelector(
                            '.tool-page__workspace details, .tool-page__panel details'
                        );
                        let cols = 1;
                        let secondIsPanel = true;
                        if (workspace && work && side) {
                            const wr = work.getBoundingClientRect();
                            const sr = side.getBoundingClientRect();
                            const sideBySide =
                                Math.abs(wr.top - sr.top) < 64 &&
                                (sr.left >= wr.right - 8 || wr.left >= sr.right - 8);
                            const stacked = sr.top >= wr.bottom - 8 || wr.top >= sr.bottom - 8;
                            if (expectCols === 2) {
                                cols = sideBySide ? 2 : 1;
                                // Panel is the aside column (LTR: right of work; RTL: left of work).
                                secondIsPanel = sideBySide;
                            } else {
                                cols = stacked || !sideBySide ? 1 : 2;
                            }
                        }
                        // Include frame + standard so desktop heights stay equal (400px).
                        const drop = panel.querySelector('.tool-page__work .drop-zone');
                        const dropH = drop ? drop.getBoundingClientRect().height : null;
                        const guides = [...panel.querySelectorAll('.pc-frame-drop__guide')].map((g) => {
                            const r = g.getBoundingClientRect();
                            const frame = g.closest('.pc-frame-drop')?.getBoundingClientRect();
                            return {
                                text: (g.textContent || '').trim(),
                                top: r.top,
                                height: r.height,
                                frameTop: frame?.top || 0,
                                frameHeight: frame?.height || 0,
                            };
                        });
                        const frame = panel.querySelector('.pc-frame-drop');
                        let frameOverlap = false;
                        let frameOverlapPair = null;
                        if (frame) {
                            const textEls = [...frame.querySelectorAll('p, span, label, button, .drop-zone-title, .pc-frame-drop__guide-label')]
                                .filter((el) => {
                                    if (el.closest('.pc-frame-drop__guides') && !el.classList.contains('pc-frame-drop__guide-label')) {
                                        return el.classList.contains('pc-frame-drop__guide-label');
                                    }
                                    const t = (el.textContent || '').trim();
                                    if (!t) return false;
                                    // Skip wrappers that only contain a single measured child.
                                    const kids = [...el.children].filter((c) => (c.textContent || '').trim());
                                    if (kids.length === 1 && (el.tagName === 'LABEL' || el.classList.contains('pc-drop-actions') || el.classList.contains('drop-zone-privacy') || el.classList.contains('pc-privacy-note'))) {
                                        return false;
                                    }
                                    if (el.classList.contains('pc-frame-drop__guide')) return false;
                                    const r = el.getBoundingClientRect();
                                    return r.width > 0 && r.height > 0;
                                });
                            const boxes = textEls.map((el) => {
                                const r = el.getBoundingClientRect();
                                return {
                                    el,
                                    text: (el.textContent || '').trim().slice(0, 40),
                                    left: r.left,
                                    right: r.right,
                                    top: r.top,
                                    bottom: r.bottom,
                                };
                            });
                            for (let i = 0; i < boxes.length; i++) {
                                for (let j = i + 1; j < boxes.length; j++) {
                                    const a = boxes[i];
                                    const b = boxes[j];
                                    // Ignore ancestor/descendant pairs.
                                    if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
                                    const overlap =
                                        !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
                                    if (overlap) {
                                        frameOverlap = true;
                                        frameOverlapPair = [a.text, b.text];
                                        break;
                                    }
                                }
                                if (frameOverlap) break;
                            }
                        }
                        const reqSize = document.getElementById('pc-req-size');
                        const reqSizeText = reqSize ? (reqSize.textContent || '').trim() : '';
                        const reqSizeBdi = reqSize ? !!reqSize.querySelector('bdi[dir="ltr"]') : false;
                        const activeIsTitle = !!(title && document.activeElement === title);
                        return {
                            ok: true,
                            hasTitle: !!title && !!(title.textContent || '').trim(),
                            activeIsTitle,
                            cols,
                            secondIsPanel,
                            hasAccordion: !!accordion,
                            hasNestedDetails: !!nestedDetails,
                            dropH,
                            guides,
                            frameOverlap,
                            frameOverlapPair,
                            reqSizeText,
                            reqSizeBdi,
                            workspaceOk: !!workspace && !!work && !!side,
                        };
                    }, t.tool, vp.cols);

                    const tag = `${t.tool} ${locale} ${vp.w}x${vp.h}`;
                    if (!report.ok) fail(`Phase 6a ${tag}`, report.reason);
                    else {
                        if (report.hasTitle) pass(`Phase 6a title ${tag}`);
                        else fail(`Phase 6a missing title ${tag}`);
                        if (!report.activeIsTitle) pass(`Phase 6a title not focused on load ${tag}`);
                        else fail(`Phase 6a title focused on initial load ${tag}`);
                        if (report.workspaceOk) pass(`Phase 6a workspace ${tag}`);
                        else fail(`Phase 6a workspace missing ${tag}`);
                        if (report.cols === vp.cols) pass(`Phase 6a ${vp.cols}-col ${tag}`);
                        else fail(`Phase 6a expected ${vp.cols} cols ${tag}`, `got ${report.cols}`);
                        if (vp.cols === 2 && report.secondIsPanel) pass(`Phase 6a panel second col ${tag}`);
                        else if (vp.cols === 2) fail(`Phase 6a panel not second col ${tag}`);
                        if (!report.hasAccordion) pass(`Phase 6a no accordion ${tag}`);
                        else fail(`Phase 6a accordion still present ${tag}`);
                        if (!report.hasNestedDetails) pass(`Phase 6a no panel details ${tag}`);
                        else fail(`Phase 6a nested details in panel/workspace ${tag}`);
                        if (report.dropH != null) dropHeights[String(vp.w)].push({ tool: t.tool, h: report.dropH, tag });
                        if (report.guides?.length) {
                            const hair = report.guides.find((g) => /head|رأس|hair|شعر/i.test(g.text));
                            const chin = report.guides.find((g) => /chin|ذقن/i.test(g.text));
                            const hairY = hair ? ((hair.top - hair.frameTop) / hair.frameHeight) * 100 : null;
                            const chinY = chin ? ((chin.top - chin.frameTop) / chin.frameHeight) * 100 : null;
                            // Expected approx positions from CSS: hair ~8%, chin ~52%
                            const hairOk = hairY != null && Math.abs(hairY - 8) <= 12;
                            const chinOk = chinY != null && Math.abs(chinY - 52) <= 12;
                            const noConcat = !report.guides.some((g) => /head.*chin|شعر.*ذقن/i.test(g.text));
                            if (hairOk && chinOk && noConcat) pass(`Phase 6a frame guides ${tag}`);
                            else fail(`Phase 6a frame guide positions ${tag}`, JSON.stringify({ hairY, chinY, guides: report.guides.map((g) => g.text) }));
                            if (!report.frameOverlap) pass(`Phase 6a frame no text overlap ${tag}`);
                            else fail(`Phase 6a frame text overlap ${tag}`, JSON.stringify(report.frameOverlapPair));
                        }
                        if (t.tool === 'photo-checker' && locale === 'ar') {
                            if (report.reqSizeText === '35 × 45 mm' && report.reqSizeBdi) {
                                pass(`Phase 6a AR req size LTR bdi ${vp.w}`);
                            } else {
                                fail(
                                    `Phase 6a AR req size LTR bdi ${vp.w}`,
                                    JSON.stringify({ text: report.reqSizeText, bdi: report.reqSizeBdi })
                                );
                            }
                        }
                    }
                }
            }
        }
        // Desktop only — mobile drop zones are height:auto by design. All tools = 400px (±2).
        {
            const rows = dropHeights['1440'].filter((r) => r.h > 0);
            if (rows.length >= 2) {
                const heights = rows.map((r) => r.h);
                const min = Math.min(...heights);
                const max = Math.max(...heights);
                if (max - min <= 2) pass(`Phase 6 drop min-height ±2px @ 1440`);
                else fail(`Phase 6 drop heights diverge @ 1440`, rows.map((r) => `${r.tool}:${r.h.toFixed(1)}`).join(', '));
            }
        }

        // AR checker fixable results must not leak English (allow-list only).
        {
            console.log('\nPhase 6 AR checker copy');
            await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
            await page.goto(`http://localhost:${PORT}/ar/tools/photo-checker/`, {
                waitUntil: 'domcontentloaded',
                timeout: 30000,
            });
            await page.waitForSelector('[data-tool-panel="photo-checker"]:not(.is-hidden)', { timeout: 10000 });
            await page.evaluate(() => {
                const tf = (key, vars, fallback) => {
                    if (window.__NEXUS_TF) {
                        const v = window.__NEXUS_TF(key, vars);
                        if (v) return v;
                    }
                    return fallback || key;
                };
                document.querySelector('.photo-checker-layout')?.classList.add('has-photo');
                document.getElementById('pc-drop-zone')?.classList.add('is-hidden');
                document.getElementById('pc-preview-wrap')?.classList.remove('is-hidden');
                document.getElementById('pc-results-panel')?.classList.remove('is-hidden');
                document.getElementById('pc-verdict')?.classList.remove('is-hidden');
                const heading = document.getElementById('pc-verdict-heading');
                const sub = document.getElementById('pc-verdict-sub');
                const issues = document.getElementById('pc-issues-list');
                const btn = document.getElementById('pc-cta-btn');
                if (heading) {
                    heading.textContent =
                        tf('pcThingsToFixTwo', { count: 2 }, null) ||
                        tf('pcThingsToFixOther', { count: 2 }, '2 things to fix');
                }
                if (sub) {
                    window.NexusTools.renderText(
                        sub,
                        'pcVerdictFixSub',
                        null,
                        'As it is, ICA will likely reject this photo.'
                    );
                    sub.classList.remove('is-hidden');
                }
                if (issues) {
                    issues.innerHTML = '';
                    issues.classList.remove('is-hidden');
                    const add = (key, vars, fallback) => {
                        const li = document.createElement('li');
                        li.className = 'pc-issue';
                        const body = document.createElement('span');
                        body.className = 'pc-issue__text';
                        window.NexusTools.renderText(body, key, vars, fallback);
                        li.appendChild(body);
                        issues.appendChild(li);
                    };
                    add('pcIssueBg', null, 'The background may not be plain white.');
                    // Same vars as photo-checker issueSpec fileSize: whole "N KB" tokens.
                    add(
                        'pcIssueFileSize',
                        {
                            size: '582 KB',
                            limit: '200 KB',
                            portal: 'ICA',
                            ltr: { size: true, limit: true },
                        },
                        'The file is 582 KB — ICA accepts up to 200 KB.'
                    );
                }
                if (btn) btn.textContent = tf('pcFixStudio', null, 'Fix in ID photo maker');
                document.getElementById('pc-cta-wrap')?.classList.remove('is-hidden');
            });
            const leak = await page.evaluate(() => {
                const allow = new Set([
                    'NexusCompress',
                    'JPEG',
                    'PNG',
                    'WebP',
                    'AVIF',
                    'HEIC',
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
                ]);
                const root = document.getElementById('pc-results-panel');
                const text = (root && root.innerText) || '';
                const words = text.match(/[A-Za-z]{2,}/g) || [];
                return [...new Set(words.filter((w) => !allow.has(w)))];
            });
            if (!leak.length) pass('Phase 6 AR checker fixable has no English leak');
            else fail('Phase 6 AR checker English leak', leak.join(', '));

            // Require whole measure tokens (e.g. "582 KB") inside one bdi — bare "582"
            // next to a sibling " KB" text node is a regression the 6c walker missed.
            const measureLeak = await page.evaluate(() => {
                const fileIssue = [...document.querySelectorAll('.pc-issue__text')].find(
                    (el) => /582/.test(el.textContent || '') && /200/.test(el.textContent || '')
                );
                if (!fileIssue) return ['missing-filesize-issue'];
                const bdis = [...fileIssue.querySelectorAll('bdi[dir="ltr"]')].map((b) =>
                    (b.textContent || '').trim()
                );
                const bad = [];
                if (!bdis.some((t) => /^582\s*KB$/i.test(t))) {
                    bad.push(`missing whole "582 KB" bdi; got [${bdis.join(' | ')}]`);
                }
                if (!bdis.some((t) => /^200\s*KB$/i.test(t))) {
                    bad.push(`missing whole "200 KB" bdi; got [${bdis.join(' | ')}]`);
                }
                return bad;
            });
            if (!measureLeak.length) pass('Phase 6c.1 AR checker file-size measures in bdi');
            else fail('Phase 6c.1 AR checker file-size measure missing bdi', measureLeak.join(' | '));
        }

        // ── Console errors ──
        console.log('\nConsole');
        const uniqueErrors = [...new Set(consoleErrors)];
        if (uniqueErrors.length === 0) pass('No unexpected console errors');
        else uniqueErrors.forEach((e) => fail('Console error', e));

    } catch (err) {
        fail('QA run aborted', err.message);
    } finally {
        await browser.close();
        server.close();
        fixtures.cleanup();
    }

    console.log('\n══════════════════════════════════════');
    console.log(`Passed: ${passes.length}  |  Issues: ${issues.length}`);
    if (issues.length) {
        console.log('\nIssues found:');
        issues.forEach((i, n) => console.log(`  ${n + 1}. ${i}`));
        process.exit(1);
    }
    console.log('\nAll QA checks passed.');
}

main();
