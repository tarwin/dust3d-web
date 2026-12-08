import vue from '@vitejs/plugin-vue';
import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';

// Which build is running: the commit, '+changes' when built from uncommitted work, and the date.
function buildVersion(): string {
  const git = (args: string) => execSync(`git ${args}`, { encoding: 'utf8' }).trim();
  let commit = 'unknown';
  try {
    commit = git('rev-parse --short HEAD');
    if (git('status --porcelain --untracked-files=no')) commit += '+changes';
  } catch {
    // not a git checkout
  }
  return `${commit} · ${new Date().toISOString().slice(0, 10)}`;
}

// The engine uses WebAssembly threads (SharedArrayBuffer), which browsers only allow
// on cross-origin isolated pages. Any host serving the build needs these two headers.
const crossOriginIsolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [vue()],
  define: { __APP_VERSION__: JSON.stringify(buildVersion()) },
  server: { headers: crossOriginIsolation },
  preview: { headers: crossOriginIsolation },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
