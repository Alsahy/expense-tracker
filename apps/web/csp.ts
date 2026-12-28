/** Content-Security-Policy for the BUILT app (not dev: HMR needs inline code). Scripts only from our own origin (no inline, no eval),
 *  the API only from the project's Supabase origin + the public FX-rate provider (+ the Sentry ingest host when monitoring is on).
 *  `asHeader` adds the directives a <meta> tag cannot carry (frame-ancestors) for the real HTTP header written to `_headers`. */
export function cspFor(supabaseUrl: string | undefined, opts: { sentryDsn?: string; asHeader?: boolean } = {}): string {
  let api = 'https://*.supabase.co wss://*.supabase.co';
  try { if (supabaseUrl) { const u = new URL(supabaseUrl); api = `${u.origin} ${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`; } } catch { /* keep the default */ }
  let sentry = '';
  try { if (opts.sentryDsn) sentry = ` ${new URL(opts.sentryDsn).origin}`; } catch { /* a bad DSN is simply not allowed through */ }
  return [
    "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:", `connect-src 'self' ${api} https://open.er-api.com${sentry}`, "worker-src 'self'", "manifest-src 'self'",
    "object-src 'none'", "base-uri 'self'", "form-action 'self'", ...(opts.asHeader ? ["frame-ancestors 'none'"] : []),
  ].join('; ');
}

/** the Cloudflare Pages `_headers` file: real HTTP security headers + cache rules (hashed assets are immutable; the shell and the service worker are never cached stale) */
export function headersFile(csp: string): string {
  return `/*
  Content-Security-Policy: ${csp}
  Strict-Transport-Security: max-age=63072000; includeSubDomains
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()
  Cross-Origin-Opener-Policy: same-origin

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/index.html
  Cache-Control: no-cache

/sw.js
  Cache-Control: no-cache

/registerSW.js
  Cache-Control: no-cache

/manifest.webmanifest
  Cache-Control: no-cache
`;
}
