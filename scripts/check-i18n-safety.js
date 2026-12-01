#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function assertI18nParity() {
    const i18nPath = path.join(ROOT, 'public/js/i18n.js');
    const src = fs.readFileSync(i18nPath, 'utf8');
    const end = src.indexOf('window.__NEXUS_I18N_META');
    const sandbox = { window: {} };
    vm.runInNewContext(end > 0 ? src.slice(0, end) : src, sandbox);
    const { en, ar } = sandbox.window.__NEXUS_I18N || {};
    if (!en || !ar) {
        console.error('i18n parity: missing en/ar objects');
        process.exit(1);
    }
    const allowExact = new Set([
        'NexusCompress',
        'JPEG',
        'PNG',
        'WebP',
        'AVIF',
        'HEIC',
        'HEIF',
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
        'A4',
        'EN',
        'English',
        'العربية',
        'ع',
        'Passport Seva Digital',
        'OCI / e-Visa / VFS',
        '1:1',
        '4:3',
        '3:2',
        '16:9',
        '9:16',
        '100',
    ]);
    function allowedIdentical(val) {
        const s = String(val).trim();
        if (!s) return true;
        if (allowExact.has(s)) return true;
        const stripped = s
            .replace(
                /NexusCompress|JPEG|PNG|WebP|AVIF|HEIC|HEIF|PDF|SVG|KB|MB|px|mm|ICA|MOHRE|RTA|OCI|VFS|UAE|A4|OCR|DPI|ZIP|Ctrl|⌘/g,
                ''
            )
            .replace(/[0-9×xX\s·.,:;(){}\/%+\-–—'"«»?¿!¡#@_\[\]\\|<>/=~`]/g, '');
        return stripped.length === 0;
    }
    const bad = [];
    for (const key of Object.keys(en)) {
        if (!(key in ar)) {
            bad.push(`${key}: missing in ar`);
            continue;
        }
        const ev = en[key];
        const av = ar[key];
        if (String(ev).trim() === '' && String(av).trim() === '') continue;
        if (String(av).trim() === '' && String(ev).trim() !== '') {
            bad.push(`${key}: empty in ar`);
            continue;
        }
        if (av === ev && !allowedIdentical(ev)) {
            bad.push(`${key}: identical to en (${JSON.stringify(String(ev).slice(0, 60))})`);
        }
    }
    if (bad.length) {
        console.error('i18n parity failed:');
        bad.forEach((b) => console.error('  ', b));
        process.exit(1);
    }
    console.log(`i18n parity check passed (${Object.keys(en).length} keys).`);
}

function assertNoUnsafeI18nHtml() {
    const jsRoot = path.join(ROOT, 'public/js');
    const hits = [];
    function walk(dir) {
        for (const name of fs.readdirSync(dir)) {
            const p = path.join(dir, name);
            const st = fs.statSync(p);
            if (st.isDirectory()) walk(p);
            else if (/\.(js|mjs)$/.test(name)) scan(p);
        }
    }
    function scan(file) {
        const rel = path.relative(ROOT, file);
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        lines.forEach((line, i) => {
            const trimmed = line.trim();
            if (!/(innerHTML|insertAdjacentHTML)\s*=/.test(trimmed) && !/\.insertAdjacentHTML\s*\(/.test(trimmed)) {
                return;
            }
            if (/innerHTML\s*=\s*['"`]\s*['"`]/.test(trimmed)) return;
            if (/innerHTML\s*=\s*['"`]</.test(trimmed) && !(/__NEXUS_T|__NEXUS_TF|\.tf\s*\(|tf\s*\(/.test(trimmed))) {
                if (!/\$\{[^}]*(tf|__NEXUS_T)/.test(trimmed)) return;
            }
            if (
                /insertAdjacentHTML\s*\(\s*['"][^'"]+['"]\s*,\s*['"`]</.test(trimmed) &&
                !(/__NEXUS_T|tf\s*\(/.test(trimmed))
            ) {
                return;
            }
            if (rel.replace(/\\/g, '/').endsWith('public/js/locale-ui.js')) return;
            if (
                /__NEXUS_T|__NEXUS_TF|\btf\s*\(/.test(trimmed) ||
                /\.includes\s*\(\s*['"]<bdi/.test(trimmed)
            ) {
                hits.push(`${rel}:${i + 1}: ${trimmed.slice(0, 140)}`);
            }
        });
    }
    walk(jsRoot);
    if (hits.length) {
        console.error('Unsafe i18n/HTML assignments found:');
        hits.forEach((h) => console.error('  ', h));
        process.exit(1);
    }
    console.log('Unsafe i18n HTML assignment check passed.');
}

assertI18nParity();
assertNoUnsafeI18nHtml();
