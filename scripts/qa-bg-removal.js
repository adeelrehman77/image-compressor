/**
 * Real background-removal smoke test under production CSP from dist/_headers.
 * Asserts NexusTools.removeBackground works via the dedicated module worker,
 * page CSP has no unsafe-eval, worker response has scoped CSP, and the page
 * reports no securitypolicyviolation events. Allow up to 120s for model load.
 */
'use strict';

const puppeteer = require('puppeteer');
const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { createCfHeadersMiddleware } = require('./cf-headers-middleware');

const PORT = process.env.BG_TEST_PORT || 3102;
const DIST = path.join(__dirname, '..', 'dist');
const TIMEOUT_MS = 120000;

function fetchHeaders(urlPath) {
    return new Promise((resolve, reject) => {
        http
            .request(
                {
                    hostname: '127.0.0.1',
                    port: PORT,
                    path: urlPath,
                    method: 'HEAD',
                },
                (res) => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        csp: res.headers['content-security-policy'] || '',
                        type: res.headers['content-type'] || '',
                    });
                }
            )
            .on('error', reject)
            .end();
    });
}

async function main() {
    if (!fs.existsSync(DIST)) {
        console.error('qa-bg-removal: run npm run build first');
        process.exit(1);
    }
    const headersFile = path.join(DIST, '_headers');
    if (!fs.existsSync(headersFile)) {
        console.error('qa-bg-removal: dist/_headers missing');
        process.exit(1);
    }

    const app = express();
    app.use(createCfHeadersMiddleware(headersFile));
    const { mountDistStatic } = require('./serve-dist');
    mountDistStatic(app, DIST, {
        setHeaders(res, fp) {
            if (fp.endsWith('.js') || fp.endsWith('.mjs')) {
                // Don't override Content-Type if middleware already set it (worker path).
                if (!res.getHeader('Content-Type')) {
                    res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
                }
            }
        },
    });

    const server = await new Promise((resolve) => {
        const s = app.listen(PORT, () => resolve(s));
    });

    const started = Date.now();
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox'],
    });
    const page = await browser.newPage();

    try {
        // (a) page CSP must not include unsafe-eval
        const pageHead = await fetchHeaders('/tools/passport-photo/');
        const pageCsp = pageHead.csp || '';
        if (!pageCsp) {
            throw new Error('Page response missing Content-Security-Policy');
        }
        if (/script-src[^;]*'unsafe-eval'/.test(pageCsp)) {
            throw new Error("Page CSP script-src must not include 'unsafe-eval'");
        }
        console.log('  ✓ page CSP has no unsafe-eval');

        // (b) worker response has scoped CSP with unsafe-eval + detach effect
        const workerHead = await fetchHeaders('/js/workers/bg-removal-worker.js');
        const workerCsp = workerHead.csp || '';
        if (!/'unsafe-eval'/.test(workerCsp)) {
            throw new Error(`Worker CSP missing unsafe-eval: ${workerCsp.slice(0, 200)}`);
        }
        if (!/script-src/.test(workerCsp) || /googletagmanager|cdn\.jsdelivr/.test(workerCsp)) {
            throw new Error('Worker CSP looks like the page policy (detach failed)');
        }
        if (!/javascript/i.test(workerHead.type)) {
            throw new Error(`Worker Content-Type not JavaScript: ${workerHead.type}`);
        }
        console.log('  ✓ worker CSP scoped with unsafe-eval');
        console.log('  Worker CSP:', workerCsp);
        console.log('  Page CSP script-src excerpt:', (pageCsp.match(/script-src[^;]+/) || [''])[0]);

        await page.goto(`http://127.0.0.1:${PORT}/tools/passport-photo/`, {
            waitUntil: 'networkidle0',
            timeout: 60000,
        });
        await page.waitForFunction(() => !!window.NexusTools?.removeBackground, {
            timeout: 30000,
        });

        await page.evaluate(() => {
            window.__NEXUS_CSP_VIOLATIONS = [];
            document.addEventListener('securitypolicyviolation', (e) => {
                window.__NEXUS_CSP_VIOLATIONS.push({
                    violatedDirective: e.violatedDirective,
                    blockedURI: e.blockedURI,
                    effectiveDirective: e.effectiveDirective,
                });
            });
        });

        console.log('qa-bg-removal: running removeBackground under production CSP…');
        const result = await Promise.race([
            page.evaluate(async () => {
                const canvas = document.createElement('canvas');
                canvas.width = 64;
                canvas.height = 80;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#4a90d9';
                ctx.fillRect(0, 0, 64, 80);
                ctx.fillStyle = '#f0c8a0';
                ctx.beginPath();
                ctx.arc(32, 28, 14, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = '#2c3e50';
                ctx.fillRect(18, 42, 28, 30);

                const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
                try {
                    const out = await window.NexusTools.removeBackground(blob, {
                        onProgress: () => {},
                    });
                    return {
                        ok: !!(out && out.size > 0),
                        type: out?.type || null,
                        size: out?.size || 0,
                        csp: window.__NEXUS_CSP_VIOLATIONS || [],
                        error: null,
                    };
                } catch (err) {
                    return {
                        ok: false,
                        type: null,
                        size: 0,
                        csp: window.__NEXUS_CSP_VIOLATIONS || [],
                        error: String(err && err.message ? err.message : err),
                    };
                }
            }),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`Timed out after ${TIMEOUT_MS}ms`)), TIMEOUT_MS)
            ),
        ]);

        const elapsed = ((Date.now() - started) / 1000).toFixed(1);

        // (c) no securitypolicyviolation on the page
        if (result.csp && result.csp.length) {
            console.error('qa-bg-removal: page CSP violation(s):', JSON.stringify(result.csp, null, 2));
            process.exit(1);
        }
        console.log('  ✓ no page securitypolicyviolation events');

        if (!result.ok) {
            console.error(`qa-bg-removal FAILED (${elapsed}s):`, result.error || 'no image returned');
            process.exit(1);
        }

        console.log(
            `qa-bg-removal PASS (${elapsed}s) — output type=${result.type} size=${result.size}`
        );
    } finally {
        await browser.close();
        server.close();
    }
}

main().catch((err) => {
    console.error('qa-bg-removal crashed:', err);
    process.exit(1);
});
