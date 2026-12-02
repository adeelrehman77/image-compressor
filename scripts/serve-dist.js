/**
 * Shared Express static helpers that mirror Cloudflare Workers html_handling
 * for local QA / preview: extensionless /guides/foo → guides/foo.html.
 */
'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');

/**
 * @param {string} distDir
 * @param {{ setHeaders?: Function }} [opts]
 */
function mountDistStatic(app, distDir, opts = {}) {
    app.use(
        express.static(distDir, {
            extensions: ['html'],
            setHeaders: opts.setHeaders,
        })
    );
}

/**
 * Assert an extensionless (or .html) guide URL resolves under dist/.
 * @param {string} distDir
 * @param {string} urlPath e.g. /guides/saudi-iqama-photo-absher-ar
 */
function distGuideExists(distDir, urlPath) {
    const clean = String(urlPath || '')
        .replace(/^https?:\/\/[^/]+/i, '')
        .split('?')[0]
        .split('#')[0];
    const rel = clean.replace(/^\//, '').replace(/\/$/, '');
    const candidates = [
        path.join(distDir, rel),
        path.join(distDir, `${rel}.html`),
        path.join(distDir, rel, 'index.html'),
    ];
    return candidates.some((c) => fs.existsSync(c));
}

module.exports = { mountDistStatic, distGuideExists };
