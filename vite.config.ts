import { defineConfig } from 'vite';

// GitHub Pages serves this repo at https://<user>.github.io/study-reader/
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/study-reader/' : '/',
  build: { target: 'es2022' },
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['kokoro-js'] },
  server: {
    // Same cross-origin isolation the service worker provides on GitHub Pages.
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  },
  preview: {
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  },
}));
