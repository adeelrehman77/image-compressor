/**
 * Apply Cloudflare Workers/Pages–style _headers rules to an Express/static server.
 * Matches production: rules in file order; matching blocks combine (comma-join);
 * `! Header-Name` detaches a header set by earlier rules.
 * @see https://developers.cloudflare.com/workers/static-assets/headers/
 */
'use strict';

const fs = require('fs');
const path = require('path');

function parseHeadersFile(filePath) {
    const text = fs.readFileSync(filePath, 'utf8');
    const rules = [];
    let current = null;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*$/, '').trimEnd();
        if (!line.trim()) continue;
        // Path pattern line (not indented, not a header)
        if (!/^\s/.test(line) && !line.includes(':') && !line.trim().startsWith('!')) {
            current = { pattern: line.trim(), ops: [] };
            rules.push(current);
            continue;
        }
        if (!current) continue;
        const trimmed = line.trim();
        // Detach: "! Content-Security-Policy"
        const detach = trimmed.match(/^!\s+(.+)$/);
        if (detach) {
            current.ops.push({ op: 'detach', name: detach[1].trim() });
            continue;
        }
        const m = trimmed.match(/^([^:]+):\s*(.*)$/);
        if (m) {
            current.ops.push({ op: 'set', name: m[1].trim(), value: m[2].trim() });
        }
    }
    return rules;
}

function patternToRegex(pattern) {
    // Cloudflare splat *: greedily match remaining path chars
    let re = '^';
    for (let i = 0; i < pattern.length; i += 1) {
        const ch = pattern[i];
        if (ch === '*') re += '.*';
        else if ('\\.[]{}()+-^$|?'.includes(ch)) re += `\\${ch}`;
        else re += ch;
    }
    re += '$';
    return new RegExp(re);
}

function applyRulesToHeaders(rules, urlPath) {
    /** @type {Map<string, string>} */
    const headers = new Map();
    for (const rule of rules) {
        if (!rule.re.test(urlPath)) continue;
        for (const op of rule.ops) {
            if (op.op === 'detach') {
                headers.delete(op.name);
                continue;
            }
            if (op.op === 'set') {
                if (headers.has(op.name)) {
                    headers.set(op.name, `${headers.get(op.name)}, ${op.value}`);
                } else {
                    headers.set(op.name, op.value);
                }
            }
        }
    }
    return headers;
}

function createCfHeadersMiddleware(headersFile) {
    const file = headersFile || path.join(__dirname, '..', 'dist', '_headers');
    const rules = fs.existsSync(file) ? parseHeadersFile(file) : [];
    const compiled = rules.map((r) => ({
        re: patternToRegex(r.pattern),
        ops: r.ops,
        pattern: r.pattern,
    }));

    return function cfHeadersMiddleware(req, res, next) {
        let urlPath = (req.path || '/').split('?')[0] || '/';
        // Normalize: Cloudflare treats "/foo" and trailing variants; keep as-is for exact patterns
        if (urlPath.length > 1 && urlPath.endsWith('/')) {
            // also try without trailing slash for file patterns — apply both by testing original
        }
        const headers = applyRulesToHeaders(compiled, urlPath);
        for (const [k, v] of headers) {
            res.setHeader(k, v);
        }
        next();
    };
}

module.exports = {
    createCfHeadersMiddleware,
    parseHeadersFile,
    applyRulesToHeaders,
    patternToRegex,
};
