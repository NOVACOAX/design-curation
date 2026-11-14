import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

const APP_ORIGIN = 'http://127.0.0.1:4637';
const DEV_PORT = 4638;
/** Shell files the bundle doesn't list: the page itself and files copied from public/. */
const SHELL_EXTRAS = ['/index.html', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

/**
 * Writes the built file list and a build id into dist/sw.js, so the service worker
 * precaches exactly this build's shell and drops the previous build's cache.
 */
function precacheManifest(): Plugin {
  let files: string[] = [];
  return {
    name: 'dc-precache-manifest',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      // .woff duplicates each .woff2 font for old browsers; Chrome never fetches it.
      files = Object.keys(bundle).filter(name => !/\.(map|woff)$/.test(name)).map(name => `/${name}`);
    },
    async writeBundle(options) {
      const dir = options.dir ?? path.join(import.meta.dirname, 'dist');
      const sw = path.join(dir, 'sw.js');
      const urls = [...new Set([...files, ...SHELL_EXTRAS])].sort();
      // Bundle names already carry a content hash; the extras keep their names, so hash their bytes.
      const hash = createHash('sha256').update(urls.join('\n'));
      for (const url of [...SHELL_EXTRAS].sort()) {
        hash.update(`\n${url}\n`).update(await readFile(path.join(dir, url)));
      }
      const build = hash.digest('hex').slice(0, 12);
      const source = await readFile(sw, 'utf8');
      const out = source
        .replace('/* PRECACHE */ []', JSON.stringify(urls))
        .replace("'dev'", JSON.stringify(build));
      if (out === source) throw new Error('sw.js placeholders not found');
      await writeFile(sw, out);
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [precacheManifest()],
  server: {
    port: DEV_PORT,
    strictPort: true,
    proxy: { '/api': APP_ORIGIN, '/media': APP_ORIGIN },
    // The UI imports src/core/categories.ts from outside web/.
    fs: { allow: [path.resolve(import.meta.dirname, '..')] },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      onwarn(warning, warn) {
        // react-router marks its modules "use client"; that's meaningless in a plain SPA bundle.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
        warn(warning);
      },
    },
  },
});
