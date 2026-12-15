/**
 * Lazy Sentry loader — stubs NexusSentry immediately, loads SDK after idle.
 */
(function () {
    const DSN =
        'https://92bde2e109b37e9c307e082b3a4d0250@o4509034368598016.ingest.us.sentry.io/4511433026699264';
    const DEFAULT_RELEASE = 'nexuscompress@20260626.1936';
    const BUNDLE_SRC = 'vendor/sentry.bundle.min.js';
    const queue = [];

    // Mobile Safari / third-party often reject with an empty reason; that becomes
    // "Non-Error promise rejection captured with value: undefined" in Sentry.
    window.addEventListener('unhandledrejection', (event) => {
        if (event.reason == null) {
            event.preventDefault();
        }
    });

    function bundleUrl() {
        const path = location.pathname || '/';
        if (path.includes('/tools/')) return `/${BUNDLE_SRC}`;
        const prefix = window.__NEXUS_ASSET_PREFIX || '';
        return prefix + BUNDLE_SRC;
    }

    function releaseId() {
        const ver = document.getElementById('app-version')?.textContent?.trim();
        return ver ? `nexuscompress@${ver}` : DEFAULT_RELEASE;
    }

    function environment() {
        const host = location.hostname;
        if (host === 'localhost' || host === '127.0.0.1') return 'development';
        return 'production';
    }

    function isEmptyRejectionMessage(msg) {
        const s = String(msg || '').trim();
        return (
            !s ||
            s === 'undefined' ||
            s === 'null' ||
            /Non-Error promise rejection captured with value:\s*(undefined|null)?\s*$/i.test(s) ||
            /Non-Error promise rejection captured with keys:\s*\[\s*\]/i.test(s)
        );
    }

    function attachHelpers() {
        const Sentry = window.Sentry;
        if (!Sentry || window.__nexusSentryConfigured) return;

        const tool = (location.hash || '').replace(/^#/, '').trim() || 'compress';
        Sentry.setTag('app', 'nexuscompress');
        Sentry.setTag('tool', tool);

        window.NexusSentry = {
            captureException(error, context) {
                if (!window.Sentry?.getClient?.()) {
                    queue.push(['exception', error, context]);
                    return;
                }
                window.Sentry.withScope((scope) => {
                    if (context && typeof context === 'object') {
                        const { level, fingerprint, ...extras } = context;
                        if (level && typeof scope.setLevel === 'function') {
                            scope.setLevel(level);
                        }
                        if (
                            Array.isArray(fingerprint) &&
                            typeof scope.setFingerprint === 'function'
                        ) {
                            scope.setFingerprint(fingerprint);
                        }
                        Object.entries(extras).forEach(([key, value]) => {
                            scope.setExtra(key, value);
                        });
                    }
                    const err = error instanceof Error ? error : new Error(String(error));
                    window.Sentry.captureException(err);
                });
            },
            captureMessage(message, level) {
                if (!window.Sentry?.getClient?.()) {
                    queue.push(['message', message, level]);
                    return;
                }
                window.Sentry.captureMessage(String(message), level || 'error');
            },
            setTool(toolId) {
                if (!window.Sentry?.getClient?.()) return;
                window.Sentry.setTag('tool', toolId || 'compress');
            },
            setAppVersion(version) {
                if (!window.Sentry?.getClient?.() || !version) return;
                window.Sentry.setTag('app_version', String(version));
            },
        };

        window.__nexusSentryConfigured = true;
        flushQueue();
    }

    function flushQueue() {
        if (!window.Sentry?.getClient?.()) return;
        while (queue.length) {
            const [kind, a, b] = queue.shift();
            if (kind === 'exception') window.NexusSentry.captureException(a, b);
            else window.NexusSentry.captureMessage(a, b);
        }
    }

    function initSentry() {
        const Sentry = window.Sentry;
        if (!Sentry || typeof Sentry.init !== 'function') return false;
        if (Sentry.getClient?.()) {
            attachHelpers();
            return true;
        }

        Sentry.init({
            dsn: DSN,
            sendDefaultPii: false,
            release: releaseId(),
            environment: environment(),
            // Cloudflare Web Analytics (beacon.min.js) uses Array/String.prototype.at,
            // which throws on older browsers; not our app code.
            denyUrls: [
                /beacon\.min\.js/i,
                /static\.cloudflareinsights\.com/i,
                /cdn-cgi\/rum/i,
                /pagead2\.googlesyndication\.com/i,
                /adsbygoogle/i,
                /googletagservices\.com/i,
                /doubleclick\.net/i,
            ],
            ignoreErrors: [
                /t\.entries\.at is not a function/i,
                /this\.i\.at is not a function/i,
                /\.at is not a function/i,
                /ResizeObserver loop/i,
                /NotReadableError/i,
                /requested file could not be read/i,
                // Expected passport-studio UX guards (pre-fix clients may still throw)
                /Load a photo and select a preset first/i,
                /Cannot read properties of null \(reading 'naturalWidth'\)/i,
                // Unreadable/corrupt user uploads — handled in UI
                /source image could not be decoded/i,
                /InvalidStateError.*decoded/i,
                // iOS Google app / WKWebView print bridge
                /webkit\.messageHandlers\.print/i,
                // face-api / tfjs on devices without WebGL
                /WebGL is not supported/i,
                // CDN / network script failures (handled in UI)
                /Failed to load https?:\/\//i,
                /Failed to load vendor\//i,
                // Browser extension / host-bridge noise (not app code)
                /Object Not Found Matching Id/i,
                /Non-Error promise rejection captured with value: Object Not Found/i,
                // Empty promise rejections (common on Mobile Safari / embedded browsers)
                /Non-Error promise rejection captured with value: undefined/i,
                /Non-Error promise rejection captured with value: null/i,
                /Non-Error promise rejection captured with keys: \[\]/i,
            ],
            beforeSend(event) {
                const values = event.exception?.values || [];
                const msg = values[0]?.value || '';
                if (isEmptyRejectionMessage(msg)) {
                    return null;
                }
                const frames = values.flatMap((v) => v.stacktrace?.frames || []) || [];
                if (
                    frames.some((f) =>
                        /beacon\.min\.js|cloudflareinsights|cdn-cgi\/rum|face-api\.min\.js/i.test(
                            f.filename || ''
                        )
                    )
                ) {
                    return null;
                }
                const ua =
                    event.request?.headers?.['User-Agent'] ||
                    (typeof navigator !== 'undefined' ? navigator.userAgent : '') ||
                    '';
                const isBot =
                    /Googlebot|Google-InspectionTool|bingbot|BingPreview|DuckDuckBot|Baiduspider|YandexBot|facebookexternalhit|Slackbot|Twitterbot|LinkedInBot|Applebot|SemrushBot|AhrefsBot|PetalBot|Bytespider|HeadlessChrome|PhantomJS|Puppeteer|Playwright|Lighthouse/i.test(
                        ua
                    );
                if (isBot) {
                    return null;
                }
                return event;
            },
        });

        attachHelpers();
        return !!Sentry.getClient?.();
    }

    let bundlePromise = null;

    function loadBundle() {
        if (typeof window.Sentry !== 'undefined') return Promise.resolve();
        if (bundlePromise) return bundlePromise;
        bundlePromise = new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[data-nexus-src="${BUNDLE_SRC}"]`);
            if (existing) {
                existing.addEventListener('load', () => resolve());
                existing.addEventListener('error', reject);
                return;
            }
            const s = document.createElement('script');
            s.src = bundleUrl();
            s.defer = true;
            s.dataset.nexusSrc = BUNDLE_SRC;
            s.onload = () => resolve();
            s.onerror = () => reject(new Error('Sentry bundle failed to load'));
            document.head.appendChild(s);
        });
        return bundlePromise.then(() => initSentry());
    }

    window.NexusSentry = {
        captureException(error, context) {
            queue.push(['exception', error, context]);
            loadBundle().catch(() => {});
        },
        captureMessage(message, level) {
            queue.push(['message', message, level]);
            loadBundle().catch(() => {});
        },
        setTool() {},
        setAppVersion() {},
    };

    function scheduleLoad() {
        const host = location.hostname || '';
        if (host === 'localhost' || host === '127.0.0.1') return;
        const run = () => loadBundle().catch(() => {});
        if ('requestIdleCallback' in window) {
            requestIdleCallback(run, { timeout: 5000 });
        } else {
            window.addEventListener('load', () => setTimeout(run, 2000));
        }
    }

    scheduleLoad();
})();
