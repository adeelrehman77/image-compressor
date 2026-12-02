#!/usr/bin/env node
/**
 * Restyle every public/guides/*.html onto the photo-desk chrome.
 * Shared header/footer come from scripts/guide-chrome.js (single source).
 */
const fs = require('fs');
const path = require('path');
const { headerHtml, footerHtml } = require('./guide-chrome');

const root = path.join(__dirname, '..');
const guidesDir = path.join(root, 'public', 'guides');
const VERSION = (() => {
    try {
        return require('./version').getVersion();
    } catch (_) {
        return '20260626.1936';
    }
})();

function listGuideHtml(dir = guidesDir) {
    return fs
        .readdirSync(dir)
        .filter((n) => n.endsWith('.html'))
        .map((n) => path.join(dir, n));
}

function detectAr(html) {
    return /<html[^>]*\slang=["']ar["']/i.test(html) || /<html[^>]*\sdir=["']rtl["']/i.test(html);
}

function pairedLangHref(html, isAr) {
    const want = isAr ? 'en' : 'ar-AE';
    const re = new RegExp(
        `<link[^>]*rel=["']alternate["'][^>]*hreflang=["']${want}["'][^>]*href=["']([^"']+)["']`,
        'i'
    );
    const m = html.match(re) || html.match(
        new RegExp(
            `<link[^>]*hreflang=["']${want}["'][^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']`,
            'i'
        )
    );
    if (m) {
        const href = m[1];
        // Prefer relative guide path when same site
        const abs = href.replace(/^https?:\/\/compress\.funadventure\.ae/, '');
        if (abs.startsWith('/guides/')) {
            const leaf = abs.replace(/^\/guides\//, '').replace(/\/$/, '');
            return leaf || './';
        }
        return abs || (isAr ? './' : './');
    }
    // Fallback: strip -ar suffix / add -ar
    return isAr ? '#' : '#';
}

function basenamePairFallback(filePath, isAr) {
    const base = path.basename(filePath, '.html');
    if (base === 'index') return isAr ? '/ar/' : '/guides/';
    if (isAr && base.endsWith('-ar')) {
        const en = base.slice(0, -3);
        const enPath = path.join(path.dirname(filePath), `${en}.html`);
        return fs.existsSync(enPath) ? en : null;
    }
    if (!isAr) {
        const arPath = path.join(path.dirname(filePath), `${base}-ar.html`);
        return fs.existsSync(arPath) ? `${base}-ar` : null;
    }
    return null;
}

function ensureStyles(html) {
    const links = [
        `<link rel="stylesheet" href="../css/app.css?v=${VERSION}">`,
        `<link rel="stylesheet" href="../css/tokens.css?v=${VERSION}">`,
        `<link rel="stylesheet" href="../css/nexus-extras.css?v=${VERSION}">`,
        `<link rel="stylesheet" href="../css/guide.css?v=${VERSION}">`,
    ].join('\n    ');

    let out = html.replace(
        /<link rel="stylesheet" href="\.\.\/css\/(?:app|styles|tokens|nexus-extras|guide)\.css[^"]*">\s*/gi,
        ''
    );
    // Insert after title or before </head>
    if (/<link rel="icon"/i.test(out)) {
        out = out.replace(/<link rel="icon"[^>]*>/i, `${links}\n    $&`);
    } else if (/<\/head>/i.test(out)) {
        out = out.replace(/<\/head>/i, `    ${links}\n</head>`);
    }
    return out;
}

function ensureHeadScripts(html) {
    let out = html;
    // locale.js sync before paint
    if (!/locale\.js/i.test(out)) {
        out = out.replace(
            /(<meta charset="UTF-8">\s*)/i,
            `$1<script src="../js/locale.js?v=${VERSION}"></script>\n    `
        );
        // locale expects /ar/ path — for guides set locale via inline before locale? 
        // Guide AR pages have lang=ar; locale.js uses pathname. /guides/foo-ar is not /ar/.
        // Keep AR via html attributes; patch locale for guides with a tiny inline bootstrap.
    }
    if (!/guide-chrome\.js/i.test(out) && !/site-header\.js/i.test(out)) {
        // Add site-header + guide chrome before </body> via footer scripts section later
    }
    return out;
}

function stripDark(html, isAr) {
    return html.replace(/<html\b[^>]*>/i, () => {
        const ver = html.match(/data-app-version="([^"]+)"/);
        const v = ver ? ver[1] : VERSION;
        if (isAr) {
            return `<html lang="ar" dir="rtl" data-theme="light" data-app-version="${v}">`;
        }
        return `<html lang="en" data-theme="light" data-app-version="${v}">`;
    });
}

function replaceHeader(html, chrome) {
    if (/<!--nexus-guide-header-->[\s\S]*?<!--\/nexus-guide-header-->/.test(html)) {
        return html.replace(
            /<!--nexus-guide-header-->[\s\S]*?<!--\/nexus-guide-header-->/,
            `<!--nexus-guide-header-->\n${chrome}\n    <!--/nexus-guide-header-->`
        );
    }
    if (/<header class="site-header"[\s\S]*?<\/header>/.test(html)) {
        return html.replace(
            /<header class="site-header"[\s\S]*?<\/header>/,
            `<!--nexus-guide-header-->\n${chrome}\n    <!--/nexus-guide-header-->`
        );
    }
    // Insert after body open / noscript / ambient
    return html.replace(
        /(<body[^>]*>)/i,
        `$1\n    <!--nexus-guide-header-->\n${chrome}\n    <!--/nexus-guide-header-->`
    );
}

function replaceFooter(html, chrome) {
    if (/<!--nexus-guide-footer-->[\s\S]*?<!--\/nexus-guide-footer-->/.test(html)) {
        return html.replace(
            /<!--nexus-guide-footer-->[\s\S]*?<!--\/nexus-guide-footer-->/,
            `<!--nexus-guide-footer-->\n${chrome}\n    <!--/nexus-guide-footer-->`
        );
    }
    if (/<footer class="site-footer"[\s\S]*?<\/footer>/.test(html)) {
        return html.replace(
            /<footer class="site-footer"[\s\S]*?<\/footer>/,
            `<!--nexus-guide-footer-->\n${chrome}\n    <!--/nexus-guide-footer-->`
        );
    }
    return html.replace(
        /(<script src="[^"]*guide-footer\.js[^"]*"><\/script>)/i,
        `<!--nexus-guide-footer-->\n${chrome}\n    <!--/nexus-guide-footer-->\n    $1`
    );
}

function ensureBodyScripts(html) {
    const needed = [
        `<script src="../js/site-header.js?v=${VERSION}" defer></script>`,
        `<script src="../js/guide-chrome.js?v=${VERSION}" defer></script>`,
        `<script src="../js/guide-footer.js?v=${VERSION}" defer></script>`,
    ];
    let out = html;
    // Remove prior copies (with or without defer / other attrs after src)
    out = out.replace(
        /\s*<script\b[^>]*\bsrc="\.\.\/js\/(?:guide-footer|site-header|guide-chrome)\.js[^"]*"[^>]*>\s*<\/script>/gi,
        ''
    );
    // Avoid leftover indentation accumulating across rebuilds
    out = out.replace(/\s*<\/body>/i, `\n    ${needed.join('\n    ')}\n</body>`);
    return out;
}

function stripAmbientDecor(html) {
    return html
        .replace(/\s*<div class="ambient-bg"[^>]*><\/div>\s*/gi, '\n')
        .replace(/\s*<div class="grid-overlay"[^>]*><\/div>\s*/gi, '\n');
}

function ensureGuideLocaleBootstrap(html, isAr) {
    // locale.js keys off /ar/ paths; guide AR files live under /guides/*-ar
    const boot = `<script>window.__NEXUS_GUIDE_LOCALE=${isAr ? "'ar'" : "'en'"};<\/script>`;
    if (/__NEXUS_GUIDE_LOCALE/.test(html)) {
        return html.replace(
            /<script>window\.__NEXUS_GUIDE_LOCALE=[^<]*<\/script>/,
            boot
        );
    }
    if (/locale\.js/i.test(html)) {
        return html.replace(
            /(<script src="[^"]*locale\.js[^"]*"><\/script>)/i,
            `${boot}\n    $1`
        );
    }
    return html.replace(
        /(<meta charset="UTF-8">\s*)/i,
        `$1${boot}\n    <script src="../js/locale.js?v=${VERSION}"></script>\n    `
    );
}

function pairTargetExists(filePath, langHref, isAr) {
    if (!langHref || langHref === '#') return false;
    if (langHref.startsWith('/')) {
        const rel = langHref.replace(/^\//, '').replace(/\/$/, '');
        const abs = path.join(root, 'public', `${rel}.html`);
        const absIndex = path.join(root, 'public', rel, 'index.html');
        return fs.existsSync(abs) || fs.existsSync(absIndex) || fs.existsSync(path.join(root, 'public', rel));
    }
    const leaf = langHref.replace(/^\.\//, '').replace(/\/$/, '');
    const sibling = path.join(path.dirname(filePath), leaf.endsWith('.html') ? leaf : `${leaf}.html`);
    return fs.existsSync(sibling);
}

function patchFile(filePath) {
    let html = fs.readFileSync(filePath, 'utf8');
    const isAr = detectAr(html);
    let langHref = pairedLangHref(html, isAr);
    if (!langHref || langHref === '#') {
        langHref = basenamePairFallback(filePath, isAr);
    }
    if (langHref && !pairTargetExists(filePath, langHref, isAr)) {
        langHref = basenamePairFallback(filePath, isAr);
    }
    if (langHref && !pairTargetExists(filePath, langHref, isAr)) {
        langHref = null;
    }
    const homeHref = isAr ? '/ar/' : '/';
    const base = path.basename(filePath, '.html');
    const arHreflang = /saudi-iqama/i.test(base) ? 'ar-SA' : 'ar-AE';

    html = stripDark(html, isAr);
    html = ensureGuideLocaleBootstrap(html, isAr);
    html = ensureStyles(html);
    html = stripAmbientDecor(html);
    html = replaceHeader(html, headerHtml({ isAr, langHref, homeHref, arHreflang }));
    html = replaceFooter(html, footerHtml({ isAr }));
    html = ensureBodyScripts(html);

    // Soften glass-panel dependency without changing content
    html = html.replace(
        /class="guide-page max-width-wrap glass-panel"/g,
        'class="guide-page max-width-wrap"'
    );

    fs.writeFileSync(filePath, html);
    return path.basename(filePath);
}

function patchAll(targetDir = guidesDir) {
    const files = listGuideHtml(targetDir);
    const names = files.map(patchFile);
    console.log(`patch-guides: updated ${names.length} guide page(s) in ${path.relative(root, targetDir)}`);
    return names.length;
}

if (require.main === module) {
    const arg = process.argv[2];
    const dir = arg ? path.resolve(arg) : guidesDir;
    patchAll(dir);
}

module.exports = { patchAll, patchFile, listGuideHtml };
