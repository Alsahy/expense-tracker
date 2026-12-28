import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';
import { cspFor, headersFile } from './csp';

const p = (s: string) => fileURLToPath(new URL(s, import.meta.url));

const csp = (mode: string): Plugin => {
  let env: Record<string, string> = {};
  const cspOf = (asHeader: boolean) => cspFor(env.VITE_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL, { sentryDsn: env.VITE_SENTRY_DSN ?? process.env.VITE_SENTRY_DSN, asHeader });
  return {
    name: 'expense-csp', apply: 'build',
    configResolved() { env = loadEnv(mode, process.cwd(), 'VITE_'); },
    transformIndexHtml(html) { return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${cspOf(false)}" />`); },
    generateBundle() { this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(cspOf(true)) }); },
  };
};
export default defineConfig(({ mode }) => ({
  plugins: [
    react(), csp(mode),
    VitePWA({
      // "prompt": a new version waits until the user taps "تحديث", so a half-typed transaction is never lost to a silent reload
      registerType: 'prompt',
      includeAssets: ['icons/apple-touch-180.png'],
      manifest: {
        name: 'مصاريفي',
        short_name: 'مصاريفي',
        description: 'سجّل مصاريفك ودخلك بسرعة، حتى من غير نت',
        lang: 'ar', dir: 'rtl',
        start_url: '/', scope: '/', id: '/',
        display: 'standalone', orientation: 'portrait',
        theme_color: '#0f766e',
        background_color: '#0f766e',            // Android splash = this colour + the 512 icon
        categories: ['finance', 'productivity'],
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // app shell: every built file is precached (versioned by hash), so the app opens with no network at all
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,ico,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        // the data API is deliberately NOT cached by the service worker: it is authenticated, per user, and must never be served
        // stale to the wrong account. "Last data" is kept per user in IndexedDB by the app (see src/sync/persist.ts).
        runtimeCaching: [
          { urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com', handler: 'StaleWhileRevalidate', options: { cacheName: 'fonts-css' } },
          { urlPattern: ({ url }) => url.origin === 'https://fonts.gstatic.com', handler: 'CacheFirst',
            options: { cacheName: 'fonts-files', expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 }, cacheableResponse: { statuses: [0, 200] } } },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  // 'hidden' maps (no sourceMappingURL comment) exist only in the deploy build, are uploaded to Sentry and deleted before publishing
  define: { 'import.meta.env.VITE_APP_BUILD': JSON.stringify(new Date().toISOString().slice(0, 10) + '-' + Date.now().toString(36)) },
  resolve: { alias: { '@expense/shared': p('../../packages/shared/src/index.ts'), '@': p('./src') } },
  build: { sourcemap: process.env.BUILD_SOURCEMAPS === '1' ? 'hidden' : false, target: 'es2022' },
}));
