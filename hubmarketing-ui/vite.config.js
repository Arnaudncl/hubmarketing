import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import selfsigned from 'selfsigned'

const APP_VERSION = String(process.env.VITE_APP_VERSION || process.env.npm_package_version || '').trim();
const USE_HTTPS = String(process.env.VITE_DEV_HTTPS || '').trim() === '1';

const createHttpsConfig = () => {
  if (!USE_HTTPS) return undefined;
  const attrs = [{ name: 'commonName', value: '192.168.28.113' }];
  const pems = selfsigned.generate(attrs, {
    algorithm: 'sha256',
    days: 30,
    keySize: 2048,
    extensions: [
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 2, value: '192.168.28.113' },
          { type: 7, ip: '127.0.0.1' },
          { type: 7, ip: '192.168.28.113' },
        ],
      },
    ],
  });
  return {
    key: pems.private,
    cert: pems.cert,
  };
};

const httpsConfig = createHttpsConfig();

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    exclude: ['@imgly/background-removal'],
  },
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(APP_VERSION),
  },
  server: {
    host: '0.0.0.0',
    port: USE_HTTPS ? 5443 : 5173,
    strictPort: true,
    https: httpsConfig,
    watch: {
      ignored: [
        '**/server/**',
        '**/.offline-cache/**',
        '**/desktop-dist/**',
        '**/dist/**',
        '**/*.log',
        '**/tmp/**',
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4000',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
