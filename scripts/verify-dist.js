#!/usr/bin/env node
/**
 * Post-build checks — fails CI/deploy if dist/ is missing critical v2.2+ markup.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const distDir = path.join(root, 'dist');
const { getVersion } = require('./version');
const {
    countFaqPage,
    assertHashDocumentHasNoFaqSchema,
    assertToolPanelsHaveNoFaqSchema,
    DEDICATED_FAQ_GUIDES,
} = require('./seo-faq-policy');
const pkgVersion = getVersion();

function assertFile(rel, needles) {
    const file = path.join(distDir, rel);
    if (!fs.existsSync(file)) {
        throw new Error(`verify-dist: missing ${rel}`);
    }
    const html = fs.readFileSync(file, 'utf8');
    for (const needle of needles) {
        if (!html.includes(needle)) {
            throw new Error(`verify-dist: ${rel} missing expected markup: ${needle}`);
        }
    }
}

const enHtmlRaw = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
const arHtmlRaw = fs.readFileSync(path.join(distDir, 'ar/index.html'), 'utf8');

function assertNoEagerOnnx(html, label) {
    if (/onnxruntime-web[^"']*ort\.min\.js/i.test(html) || /cdn\.jsdelivr\.net\/npm\/onnxruntime-web/i.test(html)) {
        throw new Error(
            `verify-dist: ${label} still eager-loads onnxruntime-web — remove the script tag (AI Upscaler lazy-loads it)`
        );
    }
}
assertNoEagerOnnx(enHtmlRaw, 'dist/index.html');
assertNoEagerOnnx(arHtmlRaw, 'dist/ar/index.html');

if (!enHtmlRaw.includes('<main class="app-main">')) {
    throw new Error('verify-dist: dist/index.html missing <main class="app-main"> landmark');
}
if (!arHtmlRaw.includes('<main class="app-main">')) {
    throw new Error('verify-dist: dist/ar/index.html missing <main class="app-main"> landmark');
}
if (!/lang="ar"/i.test(arHtmlRaw)) {
    throw new Error('verify-dist: dist/ar/index.html missing Arabic lang');
}

// Guard: tokens.css must be linked (Phase 2 design tokens)
if (!enHtmlRaw.includes('tokens.css')) throw new Error('verify-dist: dist/index.html missing tokens.css link');
// Guard: old version strings must not appear
if (enHtmlRaw.includes('v2.1.0')) throw new Error('verify-dist: dist/index.html still contains old version string v2.1.0');
// Guard: old wrong UAE portal link must not appear
if (enHtmlRaw.includes('uae-portal-compression.html"')) throw new Error('verify-dist: dist/index.html contains wrong UAE portal link (uae-portal-compression.html)');

assertHashDocumentHasNoFaqSchema(enHtmlRaw, 'dist/index.html');
assertToolPanelsHaveNoFaqSchema(enHtmlRaw, 'dist/index.html');

if (!enHtmlRaw.includes('guides/nexuscompress-image-compressor-faq')) {
    throw new Error('verify-dist: dist/index.html missing compressor FAQ guide link');
}

assertFile('index.html', [
    'id="tab-photo-checker"',
    'id="tab-redactor"',
    'id="tab-ai-upscaler"',
    'id="tab-image-cropper"',
    'id="tab-collage-maker"',
    'id="tab-remove-bg"',
    'id="tools-menu-panel"',
    'data-pdf-tab="to-images"',
    'Compress images in your browser',
    'uae-portal-cards',
    'Check an ID photo',
    'site-header__inner',
    '/icons/sprite.svg',
    `data-app-version="${pkgVersion}"`,
    `id="app-version"`,
]);

if (enHtmlRaw.includes('دليل بوابات الإمارات') && !enHtmlRaw.includes('lang="ar"')) {
    throw new Error('verify-dist: dist/index.html must not contain Arabic hero guide label');
}

const { AR_HERO_SUB, AR_HERO_TITLE } = require('./generate-ar-index');

assertFile('ar/index.html', [
    'id="tab-photo-checker"',
    'فاحص الصور',
    'id="tab-redactor"',
    'تعتيم المستندات',
    'id="tab-ai-upscaler"',
    'تكبير بالذكاء الاصطناعي',
    'id="tab-image-cropper"',
    'id="tab-collage-maker"',
    'id="tab-remove-bg"',
    'id="tools-menu-panel"',
    'data-pdf-tab="to-images"',
    AR_HERO_TITLE || 'اضغط الصور في متصفحك',
    AR_HERO_SUB,
    'uae-portal-cards',
    `data-app-version="${pkgVersion}"`,
    `v${pkgVersion}`,
]);

const arHtml = fs.readFileSync(path.join(distDir, 'ar/index.html'), 'utf8');
assertHashDocumentHasNoFaqSchema(arHtml, 'dist/ar/index.html');
assertToolPanelsHaveNoFaqSchema(arHtml, 'dist/ar/index.html');

if (
    /Compress images in your browser/i.test(arHtml) ||
    /compress images\. Instantly/i.test(arHtml) ||
    /Shrink JPEG, PNG, WebP &amp; AVIF in your browser/i.test(arHtml)
) {
    throw new Error('verify-dist: dist/ar/index.html still contains English compress hero');
}

const versionJson = JSON.parse(fs.readFileSync(path.join(distDir, 'version.json'), 'utf8'));
if (versionJson.version !== pkgVersion) {
    throw new Error(`verify-dist: version.json (${versionJson.version}) !== package.json (${pkgVersion})`);
}
if (!versionJson.buildId) {
    throw new Error('verify-dist: version.json missing buildId');
}
if (!versionJson.builtAt || Number.isNaN(Date.parse(versionJson.builtAt))) {
    throw new Error(`verify-dist: version.json missing or invalid builtAt (${versionJson.builtAt})`);
}

const { swCacheId, getExpectedBuildId } = require('./version');
const expectedBuildId = getExpectedBuildId();
if (expectedBuildId && versionJson.buildId !== expectedBuildId) {
    throw new Error(
        `verify-dist: dist/version.json buildId (${versionJson.buildId}) !== expected (${expectedBuildId}) — run npm run build`
    );
}

const sw = fs.readFileSync(path.join(distDir, 'sw.js'), 'utf8');
const expectedCache = swCacheId(pkgVersion, versionJson.buildId);
if (!sw.includes(`const CACHE = '${expectedCache}'`)) {
    throw new Error(`verify-dist: dist/sw.js cache must be ${expectedCache}`);
}
console.log(`verify-dist: version OK — v${pkgVersion} · build ${versionJson.buildId} · sw ${expectedCache}`);

const worker = path.join(distDir, 'js/compress-worker.mjs');
if (!fs.existsSync(worker)) {
    throw new Error('verify-dist: missing js/compress-worker.mjs');
}

const photoChecker = path.join(distDir, 'js/tools/photo-checker.js');
if (!fs.existsSync(photoChecker)) {
    throw new Error('verify-dist: missing js/tools/photo-checker.js');
}
const faceApiVendor = path.join(distDir, 'vendor/face-api.min.js');
const faceApiModels = path.join(distDir, 'models/face-api/tiny_face_detector_model-shard1');
if (!fs.existsSync(faceApiVendor) || fs.statSync(faceApiVendor).size < 100_000) {
    throw new Error('verify-dist: missing vendor/face-api.min.js — run npm install / scripts/vendor-face-api.js');
}
if (!fs.existsSync(faceApiModels) || fs.statSync(faceApiModels).size < 50_000) {
    throw new Error('verify-dist: missing models/face-api weights — run scripts/vendor-face-api.js');
}
const photoCheckerSrc = fs.readFileSync(photoChecker, 'utf8');
if (/cdn\.jsdelivr\.net\/npm\/face-api\.js/i.test(photoCheckerSrc)) {
    throw new Error('verify-dist: photo-checker still loads face-api from jsDelivr — use vendor/face-api.min.js');
}

const redactor = path.join(distDir, 'js/tools/document-redactor.js');
if (!fs.existsSync(redactor)) {
    throw new Error('verify-dist: missing js/tools/document-redactor.js');
}

const upscalerWorker = path.join(distDir, 'js/upscaler-worker.mjs');
if (!fs.existsSync(upscalerWorker)) {
    throw new Error('verify-dist: missing js/upscaler-worker.mjs');
}

const aiUpscaler = path.join(distDir, 'js/tools/ai-upscaler.js');
if (!fs.existsSync(aiUpscaler)) {
    throw new Error('verify-dist: missing js/tools/ai-upscaler.js');
}

const esrganModel = path.join(distDir, 'models/realesrgan-x4.onnx');
if (!fs.existsSync(esrganModel) || fs.statSync(esrganModel).size < 4_000_000) {
    throw new Error('verify-dist: missing or incomplete models/realesrgan-x4.onnx');
}

const bgRemovalBundle = path.join(distDir, 'vendor/background-removal.mjs');
const bgRemovalResources = path.join(distDir, 'vendor/bg-removal-data/resources.json');
if (!fs.existsSync(bgRemovalBundle)) {
    throw new Error('verify-dist: missing vendor/background-removal.mjs — run npm install');
}
if (!fs.existsSync(bgRemovalResources)) {
    throw new Error('verify-dist: missing vendor/bg-removal-data/resources.json — run npm install');
}

// Guard: dist/_headers CSP — blob: in connect-src; unsafe-eval only on bg-removal worker
{
    const headersPath = path.join(distDir, '_headers');
    if (!fs.existsSync(headersPath)) {
        throw new Error('verify-dist: missing dist/_headers');
    }
    const headersRaw = fs.readFileSync(headersPath, 'utf8');

    const workerBlockRe =
        /\/js\/workers\/bg-removal-worker\.js\s*\n(?:[ \t]+.+\n)*?[ \t]+!\s+Content-Security-Policy\s*\n[ \t]+Content-Security-Policy:\s*[^\n]*'unsafe-eval'/;
    if (!workerBlockRe.test(headersRaw)) {
        throw new Error(
            'verify-dist: dist/_headers must detach CSP for /js/workers/bg-removal-worker.js and set a worker CSP with unsafe-eval'
        );
    }
    if (!fs.existsSync(path.join(distDir, 'js/workers/bg-removal-worker.js'))) {
        throw new Error('verify-dist: missing dist/js/workers/bg-removal-worker.js');
    }

    const enginesSrc = fs.readFileSync(path.join(distDir, 'js/nexus-engines.js'), 'utf8');
    if (!/bg-removal-worker\.js\?v=/.test(enginesSrc)) {
        throw new Error(
            'verify-dist: dist/js/nexus-engines.js must create the bg-removal worker with a ?v= version query'
        );
    }
    const workerSrc = fs.readFileSync(path.join(distDir, 'js/workers/bg-removal-worker.js'), 'utf8');
    if (!/background-removal\.mjs/.test(workerSrc) || !/location\.search/.test(workerSrc)) {
        throw new Error(
            'verify-dist: bg-removal-worker.js must version /vendor/background-removal.mjs via location.search'
        );
    }

    const lines = headersRaw.split(/\r?\n/);
    let currentPath = '';
    let connectSrcCount = 0;
    let sawPageCsp = false;
    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (!/^\s/.test(raw) && !trimmed.includes(':') && !trimmed.startsWith('!')) {
            currentPath = trimmed;
            continue;
        }
        if (/^Content-Security-Policy\s*:/i.test(trimmed)) {
            const policy = trimmed.replace(/^Content-Security-Policy\s*:/i, '');
            const isWorker = currentPath === '/js/workers/bg-removal-worker.js';
            if (!isWorker) {
                sawPageCsp = true;
                if (/script-src[^;]*'unsafe-eval'/.test(policy)) {
                    throw new Error(
                        `verify-dist: dist/_headers script-src must not include 'unsafe-eval' outside the bg-removal worker (path ${currentPath || '/*'})`
                    );
                }
            }
            const directives = policy.split(';').map((d) => d.trim()).filter(Boolean);
            for (const directive of directives) {
                if (/^connect-src\b/i.test(directive)) {
                    connectSrcCount++;
                    const sources = directive.split(/\s+/).slice(1);
                    if (!sources.includes('blob:')) {
                        throw new Error(
                            'verify-dist: dist/_headers Content-Security-Policy connect-src must include blob:'
                        );
                    }
                }
            }
        }
    }
    if (!sawPageCsp) {
        throw new Error('verify-dist: dist/_headers missing page Content-Security-Policy header');
    }
    if (!connectSrcCount) {
        throw new Error('verify-dist: dist/_headers Content-Security-Policy missing connect-src directive');
    }
}

const assetlinks = path.join(distDir, '.well-known/assetlinks.json');
if (!fs.existsSync(assetlinks)) {
    throw new Error('verify-dist: missing .well-known/assetlinks.json (required for TWA)');
}
const assetlinksJson = JSON.parse(fs.readFileSync(assetlinks, 'utf8'));
if (!Array.isArray(assetlinksJson) || !assetlinksJson[0]?.target?.package_name) {
    throw new Error('verify-dist: assetlinks.json must be a JSON array with target.package_name');
}

const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8'));
if (!manifest.icons?.some((i) => i.sizes === '192x192') || !manifest.icons?.some((i) => i.sizes === '512x512')) {
    throw new Error('verify-dist: manifest.json must include 192x192 and 512x512 icons');
}
if (manifest.start_url !== '/' || manifest.scope !== '/') {
    throw new Error('verify-dist: manifest start_url and scope must be "/" for TWA');
}

for (const rel of DEDICATED_FAQ_GUIDES) {
    const file = path.join(distDir, rel);
    if (!fs.existsSync(file)) {
        throw new Error(`verify-dist: missing ${rel}`);
    }
    const html = fs.readFileSync(file, 'utf8');
    const faqCount = countFaqPage(html);
    if (faqCount !== 1) {
        throw new Error(`verify-dist: ${rel} must have exactly one FAQPage (found ${faqCount})`);
    }
}

const removeBgTool = path.join(distDir, 'tools/remove-background/index.html');
if (!fs.existsSync(removeBgTool)) {
    throw new Error('verify-dist: missing dist/tools/remove-background/index.html — run generate-tool-pages');
}
const removeBgHtml = fs.readFileSync(removeBgTool, 'utf8');
if (!removeBgHtml.includes('https://compress.funadventure.ae/tools/remove-background/')) {
    throw new Error('verify-dist: remove-background tool page missing extensionless canonical');
}
if (!removeBgHtml.includes('window.__NEXUS_INITIAL_TOOL')) {
    throw new Error('verify-dist: tool page missing __NEXUS_INITIAL_TOOL bootstrap');
}
assertHashDocumentHasNoFaqSchema(removeBgHtml, 'dist/tools/remove-background/index.html');
assertToolPanelsHaveNoFaqSchema(removeBgHtml, 'dist/tools/remove-background/index.html');

if (!fs.existsSync(path.join(distDir, 'js/tool-routes.js'))) {
    throw new Error('verify-dist: missing js/tool-routes.js');
}

// Guard: every data-i18n key in index.html must exist in both en and ar i18n packs
{
    const i18nPath = path.join(distDir, 'js/i18n.js');
    if (!fs.existsSync(i18nPath)) {
        throw new Error('verify-dist: missing dist/js/i18n.js');
    }
    const i18nSrc = fs.readFileSync(i18nPath, 'utf8');
    const keys = [...new Set([...enHtmlRaw.matchAll(/data-i18n(?:-html)?="([^"]+)"/g)].map((m) => m[1]))];
    const missing = [];
    for (const key of keys) {
        const re = new RegExp(`(?:^|[\\s,{])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
        const matches = i18nSrc.match(new RegExp(re.source, 'g')) || [];
        // Expect at least one en + one ar occurrence (two definitions)
        if (matches.length < 2) missing.push(key);
    }
    if (missing.length) {
        throw new Error(`verify-dist: data-i18n keys missing from i18n en/ar packs: ${missing.slice(0, 20).join(', ')}${missing.length > 20 ? ` (+${missing.length - 20} more)` : ''}`);
    }
}

// Guard: every generated tool page has exactly one <h1>, not the homepage compressor hero
{
    const { ROUTES } = require('./tool-routes');
    const stripTags = (s) =>
        String(s)
            .replace(/<[^>]+>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&nbsp;/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    const enHeroMatch = enHtmlRaw.match(/<h1\b[^>]*class="[^"]*compress-hero__title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
        || enHtmlRaw.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const arHeroMatch = arHtmlRaw.match(/<h1\b[^>]*class="[^"]*compress-hero__title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
        || arHtmlRaw.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
    const enHeroText = enHeroMatch ? stripTags(enHeroMatch[1]) : '';
    const arHeroText = arHeroMatch ? stripTags(arHeroMatch[1]) : '';

    for (const route of ROUTES) {
        for (const locale of ['en', 'ar']) {
            const rel = locale === 'ar'
                ? `ar/tools/${route.slug}/index.html`
                : `tools/${route.slug}/index.html`;
            const file = path.join(distDir, rel);
            if (!fs.existsSync(file)) {
                throw new Error(`verify-dist: missing ${rel}`);
            }
            const html = fs.readFileSync(file, 'utf8');
            const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
            if (h1s.length !== 1) {
                throw new Error(`verify-dist: ${rel} must have exactly one <h1> (found ${h1s.length})`);
            }
            const h1Text = stripTags(h1s[0][1]);
            const banned = locale === 'ar' ? arHeroText : enHeroText;
            if (banned && h1Text === banned) {
                throw new Error(`verify-dist: ${rel} <h1> must not equal homepage compressor hero text`);
            }
            if (!h1Text) {
                throw new Error(`verify-dist: ${rel} <h1> is empty`);
            }
        }
    }
}

/** Resolve same-origin href/src against a page URL path; return true if target exists in dist/. */
function distTargetExists(pagePath, href) {
    if (
        !href ||
        href.startsWith('#') ||
        /^(mailto:|tel:|javascript:|data:)/i.test(href) ||
        /^https?:\/\//i.test(href)
    ) {
        return { skip: true };
    }
    let resolved;
    try {
        resolved = new URL(href, `https://verify.local${pagePath}`);
    } catch {
        return { ok: false };
    }
    if (resolved.hostname !== 'verify.local') return { skip: true };
    let pathname = resolved.pathname || '/';
    const candidates = [];
    if (pathname.endsWith('/')) {
        candidates.push(path.join(distDir, pathname.slice(1), 'index.html'));
    } else {
        candidates.push(path.join(distDir, pathname.slice(1)));
        candidates.push(path.join(distDir, `${pathname.slice(1)}.html`));
        candidates.push(path.join(distDir, pathname.slice(1), 'index.html'));
    }
    // Root index
    if (pathname === '/' || pathname === '') {
        candidates.push(path.join(distDir, 'index.html'));
    }
    for (const c of candidates) {
        if (fs.existsSync(c)) return { ok: true };
    }
    return { ok: false, pathname };
}

function collectHtmlPages() {
    const pages = [
        { rel: 'index.html', url: '/' },
        { rel: 'ar/index.html', url: '/ar/' },
    ];
    for (const locale of ['', 'ar/']) {
        const toolsRoot = path.join(distDir, `${locale}tools`);
        if (!fs.existsSync(toolsRoot)) continue;
        for (const slug of fs.readdirSync(toolsRoot)) {
            const rel = path.join(`${locale}tools`, slug, 'index.html');
            if (fs.existsSync(path.join(distDir, rel))) {
                pages.push({ rel, url: `/${locale}tools/${slug}/` });
            }
        }
    }
    // Guide HTML (extensionless URLs in production via Workers html_handling)
    const guidesRoot = path.join(distDir, 'guides');
    if (fs.existsSync(guidesRoot)) {
        for (const name of fs.readdirSync(guidesRoot).filter((n) => n.endsWith('.html'))) {
            const stem = name.replace(/\.html$/i, '');
            const url = stem === 'index' ? '/guides/' : `/guides/${stem}`;
            pages.push({ rel: path.join('guides', name), url });
        }
    }
    return pages;
}

{
    const attrRe = /\s(?:href|src)="([^"]*)"/g;
    const broken = [];
    for (const page of collectHtmlPages()) {
        const html = fs.readFileSync(path.join(distDir, page.rel), 'utf8');
        let m;
        while ((m = attrRe.exec(html)) !== null) {
            const href = m[1];
            const result = distTargetExists(page.url, href);
            if (result.skip) continue;
            if (!result.ok) broken.push({ page: page.url, href });
        }
    }
    if (broken.length) {
        const sample = broken
            .slice(0, 40)
            .map((b) => `  ${b.page} → ${b.href}`)
            .join('\n');
        throw new Error(
            `verify-dist: ${broken.length} broken same-origin link(s)\n${sample}${
                broken.length > 40 ? `\n  …and ${broken.length - 40} more` : ''
            }`
        );
    }
    console.log(
        `verify-dist: link-check OK — 0 broken links across ${collectHtmlPages().length} pages`
    );
}

/** FAQPage JSON-LD on tool pages must match visible FAQ copy verbatim. */
function assertToolPageFaqJsonLdMatchesVisible() {
    const scriptRe = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/gi;
    let checked = 0;
    for (const page of collectHtmlPages()) {
        if (!page.rel.includes(`${path.sep}tools${path.sep}`) && !page.rel.includes('/tools/')) {
            // Windows-safe: also match tools/ in relative path
            if (!/tools[/\\][^/\\]+[/\\]index\.html$/.test(page.rel)) continue;
        }
        if (!/tools[/\\][^/\\]+[/\\]index\.html$/.test(page.rel)) continue;
        const html = fs.readFileSync(path.join(distDir, page.rel), 'utf8');
        let m;
        scriptRe.lastIndex = 0;
        while ((m = scriptRe.exec(html)) !== null) {
            let data;
            try {
                data = JSON.parse(m[1]);
            } catch (err) {
                throw new Error(`verify-dist: ${page.url} invalid JSON-LD: ${err.message}`);
            }
            const nodes = Array.isArray(data['@graph'])
                ? data['@graph']
                : data['@type'] === 'FAQPage'
                  ? [data]
                  : [];
            for (const node of nodes) {
                if (node['@type'] !== 'FAQPage') continue;
                const entities = node.mainEntity || [];
                if (!entities.length) {
                    throw new Error(`verify-dist: ${page.url} FAQPage has no mainEntity`);
                }
                for (const q of entities) {
                    const question = q.name;
                    const answer = q.acceptedAnswer && q.acceptedAnswer.text;
                    if (!question || !answer) {
                        throw new Error(`verify-dist: ${page.url} FAQPage Question missing name/text`);
                    }
                    if (!html.includes(question)) {
                        throw new Error(
                            `verify-dist: ${page.url} FAQPage question missing from HTML: ${question.slice(0, 80)}`
                        );
                    }
                    if (!html.includes(answer)) {
                        throw new Error(
                            `verify-dist: ${page.url} FAQPage answer missing from HTML: ${answer.slice(0, 80)}`
                        );
                    }
                }
                checked += 1;
            }
        }
    }
    if (checked < 1) {
        throw new Error('verify-dist: expected at least one tool page FAQPage JSON-LD block');
    }
    console.log(`verify-dist: FAQPage match OK — ${checked} tool-page FAQPage block(s)`);
}

assertToolPageFaqJsonLdMatchesVisible();

/** Phase 8a: guide pages must use photo-desk CSS and must not hardcode dark html. */
{
    const distGuides = path.join(distDir, 'guides');
    if (!fs.existsSync(distGuides)) {
        throw new Error('verify-dist: missing dist/guides');
    }
    const guideFiles = fs.readdirSync(distGuides).filter((n) => n.endsWith('.html'));
    if (!guideFiles.length) throw new Error('verify-dist: no guide HTML in dist/guides');
    for (const name of guideFiles) {
        const html = fs.readFileSync(path.join(distGuides, name), 'utf8');
        if (/styles\.css/i.test(html)) {
            throw new Error(`verify-dist: dist/guides/${name} still loads styles.css`);
        }
        if (/<html[^>]*\sclass=["'][^"']*\bdark\b/i.test(html)) {
            throw new Error(`verify-dist: dist/guides/${name} has hardcoded class="dark" on <html>`);
        }
        if (!/guide\.css/i.test(html)) {
            throw new Error(`verify-dist: dist/guides/${name} missing guide.css`);
        }
    }
    for (const required of [
        'saudi-iqama-photo-absher.html',
        'saudi-iqama-photo-absher-ar.html',
    ]) {
        if (!guideFiles.includes(required)) {
            throw new Error(`verify-dist: missing dist/guides/${required}`);
        }
    }
    console.log(`verify-dist: guide chrome OK — ${guideFiles.length} guides (no styles.css / no html.dark)`);
}

/** Phase 7.1: public guides must not expose internal product notes or tolerance strings. */
{
    const guidesDir = path.join(root, 'public', 'guides');
    const banned = ['COMPRESSOR_QUICK', 'Owner note', 'Photo Checker accepts', '55–85'];
    const hits = [];
    function walk(dir) {
        for (const name of fs.readdirSync(dir)) {
            const full = path.join(dir, name);
            const st = fs.statSync(full);
            if (st.isDirectory()) walk(full);
            else if (/\.(html|txt|md)$/i.test(name)) {
                const text = fs.readFileSync(full, 'utf8');
                for (const needle of banned) {
                    if (text.includes(needle)) {
                        hits.push(`${path.relative(root, full)}: ${needle}`);
                    }
                }
            }
        }
    }
    if (fs.existsSync(guidesDir)) walk(guidesDir);
    if (hits.length) {
        throw new Error(
            `verify-dist: banned guide phrasing found:\n  ${hits.slice(0, 20).join('\n  ')}${
                hits.length > 20 ? `\n  …and ${hits.length - 20} more` : ''
            }`
        );
    }
    console.log('verify-dist: guide phrasing OK — no COMPRESSOR_QUICK / Owner note / Photo Checker accepts / 55–85');
}

console.log(`verify-dist: OK (v${pkgVersion}) — dist/index.html & dist/ar/index.html`);
