import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';

// The engine uses WebAssembly threads (SharedArrayBuffer), which browsers only allow
// on cross-origin isolated pages. Any host serving the build needs these two headers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [vue()],
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
