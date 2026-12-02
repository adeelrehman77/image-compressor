#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { getVersion, getBuildId, writeVersionJson, swCacheId, shouldBumpOnBuild, autoBumpForBuild } = require('./version');

const root = path.join(__dirname, '..');
const publicDir = path.join(root, 'public');
const distDir = path.join(root, 'dist');

function rimraf(dir) {
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

function copyDir(src, dest, skipRootFiles = new Set()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const name of fs.readdirSync(src)) {
        if (skipRootFiles.has(name)) continue;
        const s = path.join(src, name);
        const d = path.join(dest, name);
        if (fs.statSync(s).isDirectory()) copyDir(s, d);
        else fs.copyFileSync(s, d);
    }
}

function bumpSwCache(buildId, version = getVersion()) {
    const swPath = path.join(distDir, 'sw.js');
    if (!fs.existsSync(swPath)) return;
    const cache = swCacheId(version, buildId);
    let sw = fs.readFileSync(swPath, 'utf8');
    if (!/const CACHE = '[^']+'/.test(sw)) {
        throw new Error('build: dist/sw.js missing const CACHE declaration');
    }
    sw = sw.replace(/const CACHE = '[^']+'/, `const CACHE = '${cache}'`);
    const assets = `const ASSETS = [
    './css/app.css',
    './js/app.js',
    './js/tool-meta.js',
    './js/tools-router.js',
    './js/tools-shared.js',
    './js/worker.js',
    './js/compress-worker.mjs',
    './js/clipboard-paste.js',
    './js/tools/photo-checker.js',
    './js/tools/document-redactor.js',
    './js/compare-slider.js',
    './js/upscaler-worker.mjs',
    './js/tools/ai-upscaler.js',
    './js/sentry-init.js',
    './js/ga-config.js',
    './js/gtm.js',
    './js/ads-config.js',
    './js/ads.js',
    './js/brand-config.js',
    './js/locale.js',
    './js/i18n.js',
    './js/locale-ui.js',
    './js/guide-footer.js',
    './vendor/jszip.min.js',
    './vendor/sentry.bundle.min.js',
    './manifest.json',
];`;
    sw = sw.replace(/const ASSETS = \[[\s\S]*?\];/, assets);
    fs.writeFileSync(swPath, sw);
}

function minifyDistScripts(dir) {
    const esbuild = require('esbuild');
    const skip = (name) => name.endsWith('.min.js') || name.endsWith('.min.mjs');
    const walk = (d) => {
        for (const name of fs.readdirSync(d)) {
            const p = path.join(d, name);
            if (fs.statSync(p).isDirectory()) {
                if (name === 'vendor') continue;
                walk(p);
                continue;
            }
            if (!/\.(js|mjs)$/.test(name) || skip(name)) continue;
            const result = esbuild.buildSync({
                entryPoints: [p],
                outfile: p,
                allowOverwrite: true,
                minify: true,
                // Keep Arabic / non-ASCII as UTF-8 (default \u escapes balloon i18n.js)
                charset: 'utf8',
                target: ['es2018'],
                logLevel: 'silent',
            });
            if (result.errors?.length) {
                throw new Error(`minifyDistScripts failed for ${p}: ${result.errors[0].text}`);
            }
        }
    };
    walk(path.join(dir, 'js'));
    console.log('Minified first-party JS → dist/js/');
}

const { buildArIndex } = require('./generate-ar-index');

console.log('Building NexusCompress…');

const releaseBuild = shouldBumpOnBuild();
const buildVersion = autoBumpForBuild();
const buildId = getBuildId();
console.log(`Release: ${buildVersion} · build ${buildId}`);

if (releaseBuild) {
    require('./sync-version').syncReleaseAssets();
} else {
    console.log('sync-version: skipped (local build — deploy uses BUMP_ON_BUILD=1 or CI)');
}
require('./generate-sitemap');
require('./sync-hero-links').main();
require('./download-esrgan-model');
require('./vendor-background-removal');
require('./patch-guides').patchAll();

// Dev preview copy (dist/ar is regenerated after patch-html below)
buildArIndex();

rimraf(distDir);
// Never copy public/version.json into dist/ — always generate fresh build metadata below.
copyDir(publicDir, distDir, new Set(['version.json']));
const versionMeta = { version: buildVersion, buildId, builtAt: new Date().toISOString() };
writeVersionJson(distDir, versionMeta);
fs.mkdirSync(path.join(distDir, 'css'), { recursive: true });
const legacyCss = path.join(distDir, 'css', 'styles.css');
if (fs.existsSync(legacyCss)) fs.unlinkSync(legacyCss);

execSync('npx postcss src/styles/main.css -o dist/css/app.css', {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production' },
});

const { syncDistAssets, syncPublicAssets } = require('./sync-public-assets');
syncDistAssets(distDir);
syncPublicAssets();
console.log('Copied font files → dist/css/files/ and public/css/files/');

require('./patch-html').patchHtmlFiles(distDir);

minifyDistScripts(distDir);

require('./generate-tool-pages').generate({
    srcIndex: path.join(distDir, 'index.html'),
    outDir: distDir,
});

// Deploy truth: Arabic page generated from patched English dist (not a stale copied public/ar/)
const distAr = path.join(distDir, 'ar', 'index.html');
buildArIndex({
    src: path.join(distDir, 'index.html'),
    dest: distAr,
});
console.log(`Built deploy Arabic page → ${path.relative(root, distAr)}`);

const appCss = path.join(distDir, 'css', 'app.css');
const publicAppCss = path.join(publicDir, 'css', 'app.css');
if (fs.existsSync(appCss)) {
    fs.mkdirSync(path.dirname(publicAppCss), { recursive: true });
    fs.copyFileSync(appCss, publicAppCss);
}

bumpSwCache(buildId, buildVersion);

require('./verify-dist');

console.log(`Done → dist/ (${buildVersion} · build ${buildId})`);
console.log('Deploy: upload dist/ via your usual pipeline (output: dist/)');
