import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

function localWorker(): Plugin {
  return {
    name: 'local-worker', apply: 'build',
    writeBundle(options, bundle) {
      const out = options.dir!;
      const html = readFileSync(resolve(out, 'local/index.html'), 'utf8');
      const assets = new Set(['local/index.html']);
      function visit(file: string) {
        if (assets.has(file)) return;
        assets.add(file);
        const item = bundle[file];
        if (item?.type === 'chunk') item.imports.forEach(visit);
      }
      for (const match of html.matchAll(/(?:src|href)="\/([^"]+)"/g)) visit(match[1]);
      const worker = readFileSync('scripts/local-worker.js', 'utf8');
      const hash = createHash('sha256').update(worker);
      for (const file of assets) hash.update(file).update(readFileSync(resolve(out, file)));
      writeFileSync(resolve(out, 'local/sw.js'), worker
        .replace('__ASSETS__', JSON.stringify([...assets].map(file => '/' + file)))
        .replace('__REVISION__', hash.digest('hex').slice(0, 16)));
    },
  };
}

export default defineConfig({
  plugins: [react(), localWorker()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
  build: {
    rollupOptions: { input: { main: resolve('index.html'), local: resolve('local/index.html') } },
    outDir: 'dist',
    chunkSizeWarningLimit: 1200,
  },
});
