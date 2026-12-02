#!/usr/bin/env node
/**
 * Capture Phase 6a review screenshots (not part of npm test).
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

async function clearStorage(page) {
    await page.evaluate(() => {
        try {
            localStorage.clear();
            sessionStorage.clear();
        } catch {
            /* ignore */
        }
    });
}

async function paintCheckerResult(page, kind) {
    await page.evaluate((mode) => {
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
        document.getElementById('pc-actions')?.classList.remove('is-hidden');
        document.getElementById('pc-reset-btn')?.classList.remove('is-hidden');
        const panel = document.getElementById('pc-results-panel');
        panel?.classList.remove('is-hidden');
        document.getElementById('pc-verdict')?.classList.remove('is-hidden');

        const heading = document.getElementById('pc-verdict-heading');
        const sub = document.getElementById('pc-verdict-sub');
        const issues = document.getElementById('pc-issues-list');
        const cta = document.getElementById('pc-cta-wrap');
        const btn = document.getElementById('pc-cta-btn');
        const secondary = document.getElementById('pc-cta-secondary-btn');
        const verdict = document.getElementById('pc-verdict');

        if (issues) issues.innerHTML = '';
        verdict?.classList.remove('pc-verdict--pass', 'pc-verdict--warn', 'pc-verdict--error', 'pc-verdict--muted');
        heading?.classList.remove('pc-verdict--pass', 'pc-verdict--warn', 'pc-verdict--error', 'pc-verdict--muted');

        const icon = (name, cls) =>
            `<svg class="icon ${cls}" aria-hidden="true"><use href="/icons/sprite.svg#${name}"></use></svg>`;

        if (mode === 'fixable') {
            verdict?.classList.add('pc-verdict--warn');
            heading?.classList.add('pc-verdict--warn');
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
                issues.classList.remove('is-hidden');
                const mk = (key, vars, fallback) => {
                    const li = document.createElement('li');
                    li.className = 'pc-issue pc-issue--warn';
                    const iconWrap = document.createElement('span');
                    iconWrap.className = 'pc-issue__icon';
                    iconWrap.innerHTML = icon('alert-triangle', 'icon--warn');
                    const body = document.createElement('span');
                    body.className = 'pc-issue__text';
                    window.NexusTools.renderText(body, key, vars, fallback);
                    li.append(iconWrap, body);
                    return li;
                };
                issues.appendChild(mk('pcIssueBg', null, 'The background may not be plain white.'));
                // Same shape as photo-checker issueSpec('fileSize'): full measure tokens in {size}/{limit}.
                issues.appendChild(
                    mk(
                        'pcIssueFileSize',
                        {
                            size: '582 KB',
                            limit: '200 KB',
                            portal: 'ICA',
                            ltr: { size: true, limit: true },
                        },
                        'The file is 582 KB — ICA accepts up to 200 KB.'
                    )
                );
            }
            if (btn) btn.textContent = tf('pcFixStudio', null, 'Fix in ID photo maker');
            secondary?.classList.add('is-hidden');
            cta?.classList.remove('is-hidden');
        } else if (mode === 'pass') {
            verdict?.classList.add('pc-verdict--pass');
            heading?.classList.add('pc-verdict--pass');
            if (heading) heading.textContent = tf('pcVerdictPass', null, 'Ready to upload');
            if (sub) {
                sub.textContent = '';
                sub.classList.add('is-hidden');
            }
            if (issues) issues.innerHTML = '';
            if (btn) btn.textContent = tf('pcCtaPrintSheet', null, 'Download a print sheet');
            if (secondary) {
                secondary.classList.remove('is-hidden');
                secondary.textContent = tf('pcCheckAnother', null, 'Check another photo');
            }
            cta?.classList.remove('is-hidden');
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
    const { mountDistStatic } = require('./serve-dist');
    mountDistStatic(app, DIST);
    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, () => resolve(s));
    });
    console.log(`QA screenshots → ${OUT}`);

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();

    async function goto(urlPath, theme) {
        await page.goto(`http://127.0.0.1:${PORT}${urlPath}`, { waitUntil: 'networkidle0', timeout: 60000 });
        await clearStorage(page);
        await page.evaluate((t) => {
            document.documentElement.classList.toggle('dark', t === 'dark');
            try {
                localStorage.setItem('nexus-theme', t);
            } catch {
                /* ignore */
            }
        }, theme || 'light');
        await page.reload({ waitUntil: 'networkidle0' }).catch(() => {});
        await clearStorage(page);
        await page.evaluate((t) => {
            document.documentElement.classList.toggle('dark', t === 'dark');
        }, theme || 'light');
    }

    try {
        const pages = [
            { path: '/', name: 'compress' },
            { path: '/tools/photo-checker/', name: 'photo-checker' },
            { path: '/tools/passport-photo/', name: 'passport-photo' },
            { path: '/tools/images-to-pdf/', name: 'images-to-pdf' },
            { path: '/tools/heic-converter/', name: 'heic-converter' },
            { path: '/tools/format-converter/', name: 'format-converter' },
            { path: '/tools/pdf-merge/', name: 'pdf-merge' },
            { path: '/tools/svg-optimizer/', name: 'svg-optimizer' },
            { path: '/tools/document-redactor/', name: 'document-redactor' },
            { path: '/tools/ai-upscaler/', name: 'ai-upscaler' },
            { path: '/tools/image-cropper/', name: 'image-cropper' },
            { path: '/tools/collage-maker/', name: 'collage-maker' },
            { path: '/tools/remove-background/', name: 'remove-background' },
            { path: '/guides/saudi-iqama-photo-absher', name: 'saudi-iqama-guide-en' },
            { path: '/guides/saudi-iqama-photo-absher-ar', name: 'saudi-iqama-guide-ar' },
        ];

        // Empty state for all 13 at 1440 and 390 (EN)
        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            for (const p of pages) {
                await goto(p.path, 'light');
                await shot(page, `${p.name}-empty-${vp.tag}`);
            }
        }

        // Checker + maker after-upload EN
        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            await goto('/tools/photo-checker/', 'light');
            await paintCheckerResult(page, 'fixable');
            await shot(page, `photo-checker-fixable-${vp.tag}`);

            await goto('/tools/passport-photo/', 'light');
            await page.waitForSelector('#passport-photo-input', { timeout: 15000 });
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
                });
                await page.waitForFunction(
                    () => {
                        const pre = document.getElementById('passport-precheck');
                        return pre && !pre.classList.contains('is-hidden') && !!pre.textContent?.trim();
                    },
                    { timeout: 20000 }
                ).catch(() => {});
                await page.evaluate(() => {
                    document.getElementById('passport-export-actions')?.scrollIntoView({ block: 'center' });
                    document.getElementById('passport-sidebar-export')?.scrollIntoView({ block: 'center' });
                });
                await new Promise((r) => setTimeout(r, 400));
                await shot(page, `passport-photo-ready-${vp.tag}`);
            }
        }

        // AR 1440: checker empty + fixable, maker empty, remove-bg + redactor empty
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await goto('/ar/tools/photo-checker/', 'light');
        await shot(page, 'photo-checker-empty-1440x900-ar');
        await paintCheckerResult(page, 'fixable');
        await shot(page, 'photo-checker-fixable-1440x900-ar');
        await goto('/ar/tools/passport-photo/', 'light');
        await shot(page, 'passport-photo-empty-1440x900-ar');
        await goto('/ar/tools/remove-background/', 'light');
        await shot(page, 'remove-background-empty-1440x900-ar');
        await goto('/ar/tools/document-redactor/', 'light');
        await shot(page, 'document-redactor-empty-1440x900-ar');

        // Phase 6c: file lists with 3 items (en + ar), collage empty ar, exif viewer
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        for (const [pathUrl, name] of [
            ['/tools/pdf-merge/', 'pdf-merge-3files-1440x900'],
            ['/ar/tools/pdf-merge/', 'pdf-merge-3files-1440x900-ar'],
        ]) {
            await goto(pathUrl, 'light');
            await page.waitForSelector('#pdf-merge-input', { timeout: 15000 });
            const mergeInput = await page.$('#pdf-merge-input');
            if (mergeInput && fixtures.pdf1 && fixtures.pdf2) {
                await mergeInput.uploadFile(fixtures.pdf1, fixtures.pdf2, fixtures.pdf1);
                await page
                    .waitForFunction(
                        () => document.querySelectorAll('#pdf-merge-list .tool-file-item').length >= 3,
                        { timeout: 10000 }
                    )
                    .catch(() => {});
                await shot(page, name);
            }
        }
        for (const [pathUrl, name] of [
            ['/tools/images-to-pdf/', 'images-to-pdf-3files-1440x900'],
            ['/ar/tools/images-to-pdf/', 'images-to-pdf-3files-1440x900-ar'],
        ]) {
            await goto(pathUrl, 'light');
            await page.waitForSelector('#itp-input', { timeout: 15000 });
            const input = await page.$('#itp-input');
            if (input) {
                await input.uploadFile(fixtures.portrait, fixtures.portrait, fixtures.portrait);
                await page
                    .waitForFunction(
                        () => document.querySelectorAll('#itp-list .tool-file-item').length >= 3,
                        { timeout: 10000 }
                    )
                    .catch(() => {});
                await shot(page, name);
            }
        }

        for (const [vpTag, w, h] of [
            ['1440x900', 1440, 900],
            ['390x844', 390, 844],
        ]) {
            await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
            await goto('/tools/collage-maker/', 'light');
            await shot(page, `collage-maker-empty-${vpTag}`);
            await goto('/ar/tools/collage-maker/', 'light');
            await shot(page, `collage-maker-empty-${vpTag}-ar`);
        }

        await goto('/', 'light');
        await page.waitForSelector('#file-input', { timeout: 15000 });
        {
            const fileInput = await page.$('#file-input');
            if (fileInput) {
                await fileInput.uploadFile(fixtures.portrait);
                await page.waitForSelector('.exif-info-btn', { timeout: 20000 }).catch(() => {});
                await page.evaluate(() => document.querySelector('.exif-info-btn')?.click());
                await page.waitForSelector('#exif-modal:not(.is-hidden)', { timeout: 15000 }).catch(() => {});
                await new Promise((r) => setTimeout(r, 800));
                await shot(page, 'exif-viewer-1440x900');
            }
        }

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
