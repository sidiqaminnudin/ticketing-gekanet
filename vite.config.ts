import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [react(), tailwindcss()],
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: {
        // Ignore whatsapp-web.js session & auth folders so Vite HMR
        // does NOT trigger a page reload when WA writes session cookies.
        ignored: [
          '**/.wwebjs_auth/**',
          '**/.wwebjs_cache/**',
          '**/uploads/**',
          '**/data/**',
          '**/*.db',
          '**/*.db-*',
          '**/*.sqlite*',
        ],
      },
      proxy: {
        // Forward all /api requests to the Express backend during dev
        '/api': {
          target: `http://localhost:${env.PORT || 3000}`,
          changeOrigin: true,
        },
      },
    },
  };
});