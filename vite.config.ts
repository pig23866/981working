import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';
import {DEV_SECURITY_HEADERS, PRODUCTION_SECURITY_HEADERS} from './src/lib/securityHeaders';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'favicon.ico',
          'apple-touch-icon.png',
          'icon.svg',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: '/',
          name: '作業統整管理系統',
          short_name: '作業管理',
          description:
            '智慧作業統整與課表系統，支援離線操作作業清單、深色模式、分權身分登入、Hash資料完整性加密保護與課表/作業備份復原。',
          theme_color: '#4f46e5',
          background_color: '#0f172a',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallback: '/index.html',
          cleanupOutdatedCaches: true,
          clientsClaim: true,
          skipWaiting: true,
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (!normalized.includes('node_modules/')) return undefined;
            if (
              normalized.includes('node_modules/firebase') ||
              normalized.includes('node_modules/@firebase')
            ) {
              return 'vendor-firebase';
            }
            if (
              normalized.includes('node_modules/recharts') ||
              normalized.includes('node_modules/d3-') ||
              normalized.includes('node_modules/victory-vendor') ||
              normalized.includes('node_modules/es-toolkit')
            ) {
              return 'vendor-charts';
            }
            if (
              normalized.includes('node_modules/react-dom') ||
              normalized.includes('node_modules/react/') ||
              normalized.includes('node_modules/scheduler')
            ) {
              return 'vendor-react';
            }
            if (normalized.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
            return undefined;
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      headers: DEV_SECURITY_HEADERS,
      proxy: {
        '/api': {
          target: process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:3001',
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: '0.0.0.0',
      port: 4173,
      headers: PRODUCTION_SECURITY_HEADERS,
    },
  };
});
