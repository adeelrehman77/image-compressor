#!/usr/bin/env node
/**
 * Capture Phase 4 review screenshots (not part of npm test).
 * Usage: npm run build && node scripts/qa-screenshots.js
 */
'use strict';

const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');

const PORT = process.env.SCREENSHOT_PORT || 3101;
const DIST = path.join(__dirname, '..', 'dist');
const OUT = path.join(__dirname, '..', 'qa-screenshots');

async function shot(page, name, opts = {}) {
    const file = path.join(OUT, `${name}.png`);
    await page.screenshot({ path: file, fullPage: !!opts.fullPage });
    console.log('  wrote', path.relative(path.join(__dirname, '..'), file));
}

async function main() {
    if (!fs.existsSync(DIST)) {
        console.error('Run npm run build first');
        process.exit(1);
    }
    fs.mkdirSync(OUT, { recursive: true });

    const app = express();
    app.use(express.static(DIST));
    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, () => resolve(s));
    });

    const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage();

    async function goto(urlPath, theme) {
        await page.evaluateOnNewDocument((t) => {
            try {
                localStorage.setItem('nexus-theme', t);
            } catch (e) { /* ignore */ }
        }, theme || 'light');
        await page.goto(`http://localhost:${PORT}${urlPath}`, {
            waitUntil: 'networkidle0',
            timeout: 60000,
        });
        await page.waitForSelector('.site-header', { timeout: 15000 });
    }

    try {
        console.log('QA screenshots →', OUT);

        const pages = [
            { path: '/', name: 'home' },
            { path: '/ar/', name: 'home-ar' },
            { path: '/tools/photo-checker/', name: 'photo-checker' },
            { path: '/ar/tools/photo-checker/', name: 'photo-checker-ar' },
            { path: '/tools/passport-photo/', name: 'passport-photo' },
        ];

        for (const vp of [
            { w: 390, h: 844, tag: '390x844' },
            { w: 1440, h: 900, tag: '1440x900' },
        ]) {
            await page.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 1 });
            for (const p of pages) {
                await goto(p.path, 'light');
                await shot(page, `${p.name}-${vp.tag}-light`);
            }
        }

        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await goto('/', 'dark');
        await shot(page, 'home-1440x900-dark');

        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await goto('/', 'light');
        await page.click('#tools-menu-btn-mobile');
        await page.waitForSelector('#tools-menu-panel-mobile.is-open, #tools-menu-panel-mobile:not([hidden])', {
            timeout: 5000,
        }).catch(() => {});
        await shot(page, 'home-390x844-tools-menu-open');

        // Phase 5a — compressor panel states
        await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
        await goto('/', 'light');
        await page.waitForSelector('#panel-compress .compress-panel-card', { timeout: 10000 });
        await page.$eval('#panel-compress', (el) => el.scrollIntoView({ block: 'start' }));
        await shot(page, 'compress-panel-1440x900-default');

        await page.evaluate(() => {
            document.querySelector('input[name="compress-for"][value="custom"]')?.click();
        });
        await page.waitForSelector('#compress-custom-fields:not(.is-hidden)', { timeout: 5000 });
        await shot(page, 'compress-panel-1440x900-custom');

        await page.evaluate(() => {
            document.getElementById('compress-more-toggle')?.click();
            const wm = document.getElementById('watermark-enabled');
            if (wm && !wm.checked) {
                wm.checked = true;
                wm.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        await page.waitForSelector('#compress-more-options:not(.is-hidden)', { timeout: 5000 });
        await shot(page, 'compress-panel-1440x900-more-watermark');

        await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
        await goto('/', 'light');
        await page.waitForSelector('#panel-compress .compress-panel-card', { timeout: 10000 });
        await page.$eval('#panel-compress', (el) => el.scrollIntoView({ block: 'start' }));
        await shot(page, 'compress-panel-390x844-default');

        console.log('Done.');
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
