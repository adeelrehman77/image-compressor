#!/usr/bin/env node
/**
 * Capture Phase 5 review screenshots (not part of npm test).
 * Usage: npm run build && node scripts/qa-screenshots.js
 */
'use strict';

const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const { createQaFixtures } = require('./test-fixtures');
const { createCfHeadersMiddleware } = require('./cf-headers-middleware');

const PORT = process.env.SCREENSHOT_PORT || 3101;
const DIST = path.join(__dirname, '..', 'dist');
const OUT = path.join(__dirname, '..', 'qa-screenshots');

async function shot(page, name, opts = {}) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, fullPage: !!opts.fullPage });
    console.log('  wrote', path.relative(path.join(__dirname, '..'), file));
}

async function paintCheckerResult(page, kind) {
    await page.evaluate((mode) => {
        const layout = document.querySelector('.photo-checker-layout');
        layout?.classList.add('has-photo');
        document.getElementById('pc-drop-zone')?.classList.add('is-hidden');
        document.getElementById('pc-preview-wrap')?.classList.remove('is-hidden');
        const panel = document.getElementById('pc-results-panel');
        panel?.classList.remove('is-hidden');
        document.getElementById('pc-results-empty')?.classList.add('is-hidden');

        const heading = document.getElementById('pc-verdict-heading');
        const sub = document.getElementById('pc-verdict-sub');
        const issues = document.getElementById('pc-issues-list');
        const cta = document.getElementById('pc-cta-wrap');
        const btn = document.getElementById('pc-cta-btn');
        const secondary = document.getElementById('pc-cta-secondary-btn');
        const passed = document.getElementById('pc-passed-details');
        const passedList = document.getElementById('pc-passed-list');
        const verdict = document.getElementById('pc-verdict');

        if (issues) issues.innerHTML = '';
        if (passedList) passedList.innerHTML = '';
        verdict?.classList.remove('pc-verdict--pass', 'pc-verdict--warn', 'pc-verdict--error', 'pc-verdict--muted');
        heading?.classList.remove('pc-verdict--pass', 'pc-verdict--warn', 'pc-verdict--error', 'pc-verdict--muted');

        const icon = (name, cls) =>
            `<svg class="icon ${cls}" aria-hidden="true"><use href="/icons/sprite.svg#${name}"></use></svg>`;

        if (mode === 'fixable') {
            verdict?.classList.add('pc-verdict--warn');
            heading?.classList.add('pc-verdict--warn');
            if (heading) heading.textContent = '2 things to fix';
            if (sub) sub.textContent = 'As it is, ICA will likely reject this photo.';
            if (issues) {
                issues.innerHTML = `
                  <li class="pc-issue pc-issue--warn"><span class="pc-issue__icon">${icon('alert-triangle', 'icon--warn')}</span><span class="pc-issue__text">Background isn't white</span></li>
                  <li class="pc-issue pc-issue--warn"><span class="pc-issue__icon">${icon('alert-triangle', 'icon--warn')}</span><span class="pc-issue__text">File is 582 KB, the limit is 200 KB</span></li>`;
            }
            if (btn) btn.textContent = 'Fix in ID photo maker';
            secondary?.classList.add('is-hidden');
            cta?.classList.remove('is-hidden');
            if (passed) {
                passed.open = false;
                const sum = passed.querySelector('summary');
                if (sum) sum.textContent = '8 checks passed';
            }
        } else if (mode === 'pass') {
            verdict?.classList.add('pc-verdict--pass');
            heading?.classList.add('pc-verdict--pass');
            if (heading) heading.textContent = 'Ready to upload';
            if (sub) sub.textContent = '';
            if (issues) issues.innerHTML = '';
            if (btn) btn.textContent = 'Download a print sheet';
            if (secondary) {
                secondary.classList.remove('is-hidden');
                secondary.textContent = 'Check another photo';
            }
            cta?.classList.remove('is-hidden');
            if (passed) {
                passed.open = false;
                const sum = passed.querySelector('summary');
                if (sum) sum.textContent = '10 checks passed';
            }
        }
    }, kind);
}

async function main() {
    if (!fs.existsSync(DIST)) {
        console.error('Run npm run build first');
        process.exit(1);
    }
    fs.mkdirSync(OUT, { recursive: true });

    const fixtures = createQaFixtures();
    await fixtures.ready();

    const app = express();
    app.use(createCfHeadersMiddleware(path.join(DIST, '_headers')));
    app.use(express.static(DIST));
    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, () => resolve(s));
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();

    async function goto(urlPath, theme) {
        await page.evaluateOnNewDocument((t) => {
            try {
                localStorage.clear();
                sessionStorage.clear();
                localStorage.setItem('nexus-theme', t === 'dark' ? 'dark' : 'light');
            } catch (e) { /* ignore */ }
        }, theme || 'light');
        await page.goto(`http://localhost:${PORT}${urlPath}`, {
            waitUntil: 'networkidle0',
            timeout: 60000,
        });
        await page.waitForSelector('.site-header', { timeout: 15000 });
        await page.evaluate((t) => {
            try {
                const keepTheme = t === 'dark' ? 'dark' : 'light';
                localStorage.clear();
                sessionStorage.clear();
                localStorage.setItem('nexus-theme', keepTheme);
                document.documentElement.classList.toggle('dark', keepTheme === 'dark');
            } catch (e) { /* ignore */ }
        }, theme || 'light');
    }

    try {
        console.log('QA screenshots →', OUT);

        // Before-upload: checker + maker at both viewports
        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            await goto('/tools/photo-checker/', 'light');
            await shot(page, `photo-checker-empty-${vp.tag}`);
            await goto('/tools/passport-photo/', 'light');
            await shot(page, `passport-photo-upload-${vp.tag}`);
        }

        // Checker fixable + pass (EN) and fixable (AR)
        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            await goto('/tools/photo-checker/', 'light');
            await paintCheckerResult(page, 'fixable');
            await shot(page, `photo-checker-fixable-${vp.tag}`);
            await paintCheckerResult(page, 'pass');
            await shot(page, `photo-checker-pass-${vp.tag}`);
        }
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await goto('/ar/tools/photo-checker/', 'light');
        await paintCheckerResult(page, 'fixable');
        await page.evaluate(() => {
            const h = document.getElementById('pc-verdict-heading');
            const s = document.getElementById('pc-verdict-sub');
            const b = document.getElementById('pc-cta-btn');
            if (h) h.textContent = 'شيئان يحتاجان إلى إصلاح';
            if (s) s.textContent = 'بحالتها الحالية، من المرجح أن ترفض ICA هذه الصورة.';
            if (b) b.textContent = 'إصلاح في صانع صور الهوية';
        });
        await shot(page, 'photo-checker-fixable-1440x900-ar');
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await goto('/ar/tools/photo-checker/', 'light');
        await paintCheckerResult(page, 'fixable');
        await page.evaluate(() => {
            const h = document.getElementById('pc-verdict-heading');
            const b = document.getElementById('pc-cta-btn');
            if (h) h.textContent = 'شيئان يحتاجان إلى إصلاح';
            if (b) b.textContent = 'إصلاح في صانع صور الهوية';
        });
        await shot(page, 'photo-checker-fixable-390x844-ar');

        // ID photo maker: real synthetic portrait → ready + print open (white BG off)
        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            await goto('/tools/passport-photo/', 'light');
            await page.evaluate(() => {
                try {
                    localStorage.removeItem('nexus-passport-preset');
                } catch {
                    /* ignore */
                }
            });
            await page.reload({ waitUntil: 'networkidle0' }).catch(() => {});
            await page.waitForSelector('#passport-photo-input', { timeout: 15000 });
            // Prefer white BG off before upload so no model download during screenshots.
            await page.evaluate(() => {
                const t = document.getElementById('passport-white-bg');
                if (t && t.checked) {
                    t.checked = false;
                    t.dispatchEvent(new Event('change', { bubbles: true }));
                }
            });
            const input = await page.$('#passport-photo-input');
            if (input) {
                await input.uploadFile(fixtures.portrait);
                await page.waitForSelector('#passport-editor:not(.is-hidden)', { timeout: 20000 });
                await page.evaluate(() => {
                    const t = document.getElementById('passport-white-bg');
                    if (t && t.checked) {
                        t.checked = false;
                        t.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    // If face detection missed the synthetic portrait, keep manual framing UI.
                    document.getElementById('passport-editor')?.classList.remove('is-hidden');
                });
                await page.waitForFunction(
                    () => {
                        const pre = document.getElementById('passport-precheck');
                        const exportBtn = document.getElementById('passport-export-digital');
                        const printToggle = document.getElementById('passport-print-toggle');
                        const exportCard = document.getElementById('passport-sidebar-export');
                        const busy = pre?.getAttribute('aria-busy') === 'true';
                        const hasVerdict = pre && !pre.classList.contains('is-hidden') && !!pre.textContent?.trim();
                        const exportVisible = exportCard && !exportCard.classList.contains('is-hidden');
                        return !busy && hasVerdict && exportVisible && !!exportBtn && !!printToggle;
                    },
                    { timeout: 20000 }
                ).catch(() => {});
                // Bring verdict + Download/Print into the viewport (sidebar sits below the fold on 390).
                await page.evaluate(() => {
                    document.getElementById('passport-sidebar-export')?.scrollIntoView({
                        block: 'center',
                        inline: 'nearest',
                    });
                });
                await new Promise((r) => setTimeout(r, 400));
                await shot(page, `passport-photo-ready-${vp.tag}`);
                await page.evaluate(() => {
                    document.getElementById('passport-print-toggle')?.click();
                    window.NexusPassportStudio?.openPrintPanel?.();
                    document.getElementById('passport-print-panel')?.scrollIntoView({
                        block: 'center',
                        inline: 'nearest',
                    });
                });
                await page.waitForSelector('#passport-print-panel:not(.is-hidden)', { timeout: 8000 }).catch(() => {});
                await new Promise((r) => setTimeout(r, 300));
                await shot(page, `passport-photo-print-open-${vp.tag}`);
            }
        }

        // Compressor 390 default
        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await goto('/', 'light');
        await page.waitForSelector('#panel-compress .compress-panel-card', { timeout: 10000 });
        await page.$eval('#panel-compress', (el) => el.scrollIntoView({ block: 'start' }));
        await shot(page, 'compress-panel-390x844-default');

        // Keep a couple of prior reference shots
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await goto('/', 'light');
        await page.$eval('#panel-compress', (el) => el.scrollIntoView({ block: 'start' }));
        await shot(page, 'compress-panel-1440x900-default');
        await goto('/', 'dark');
        await shot(page, 'home-1440x900-dark');

        console.log('Done.');
    } finally {
        fixtures.cleanup();
        await browser.close();
        server.close();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
