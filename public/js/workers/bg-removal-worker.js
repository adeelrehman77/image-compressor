/**
 * Background-removal module worker.
 * Runs @imgly/background-removal (ONNX) off the page so 'unsafe-eval' can be
 * scoped to this script's CSP only — never the document CSP.
 */
'use strict';

// Reuse the worker's own ?v= query so /vendor/* (immutable) stays cache-busted with the app.
const BG_ASSET_QS = self.location.search || '';
const BG_LIB_URL = `/vendor/background-removal.mjs${BG_ASSET_QS}`;
const BG_DATA_BASE = '/vendor/bg-removal-data/';

let removeBgFn = null;

async function ensureLib() {
    if (removeBgFn) return removeBgFn;
    const mod = await import(BG_LIB_URL);
    if (typeof mod.removeBackground !== 'function') {
        throw new Error('background-removal.mjs missing removeBackground export');
    }
    removeBgFn = mod.removeBackground;
    return removeBgFn;
}

function publicPath() {
    return new URL(BG_DATA_BASE, self.location.href).href;
}

self.onmessage = async (event) => {
    const msg = event.data || {};
    const { type, id, image } = msg;
    if (type !== 'run' || id == null) return;

    try {
        const removeBackground = await ensureLib();
        // Prefer transferred ImageBitmap when present; otherwise Blob/File.
        let input = image;
        if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
            input = image;
        }
        const blob = await removeBackground(input, {
            publicPath: publicPath(),
            model: 'small',
            output: { format: 'image/png', quality: 1 },
            progress: (key, current, total) => {
                self.postMessage({
                    type: 'progress',
                    id,
                    key: String(key || ''),
                    current: current == null ? 0 : current,
                    total: total == null ? 0 : total,
                });
            },
        });
        if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
            try {
                image.close();
            } catch {
                /* ignore */
            }
        }
        self.postMessage({ type: 'done', id, blob });
    } catch (err) {
        if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) {
            try {
                image.close();
            } catch {
                /* ignore */
            }
        }
        self.postMessage({
            type: 'error',
            id,
            message: String(err && err.message ? err.message : err),
            name: err && err.name ? String(err.name) : 'Error',
        });
    }
};
