// Pass 1 of the extension build: the HTML pages and the service worker, as ES modules.
// Pass 2 (vite.content.config.ts) adds content.js. `pnpm run build:extension` runs both, this one first.
import { cp, readdir, rename, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

const here = import.meta.dirname;
const src = path.join(here, 'src');
const outDir = path.join(here, 'dist');
const PAGES = ['options', 'popup', 'panel', 'offscreen', 'save'];

/** Moves each page from dist/<name>/<name>.html to dist/<name>.html, and copies the manifest and icons. */
function extensionLayout(): Plugin {
  return {
    name: 'dc-extension-layout',
    apply: 'build',
    async writeBundle() {
      for (const page of PAGES) {
        const dir = path.join(outDir, page);
        await rename(path.join(dir, `${page}.html`), path.join(outDir, `${page}.html`));
        if ((await readdir(dir)).length === 0) await rmdir(dir);
      }
      await cp(path.join(here, 'manifest.json'), path.join(outDir, 'manifest.json'));
      await cp(path.join(here, 'icons'), path.join(outDir, 'icons'), { recursive: true });
    },
  };
}

export default defineConfig(({ mode }) => ({
  root: src,
  // Built pages load /assets/… from the extension's root, where they end up after the move above.
  base: '/',
  publicDir: false,
  plugins: [extensionLayout()],
  build: {
    outDir,
    // In watch mode (dev:extension) keep content.js, which the other pass writes.
    emptyOutDir: mode !== 'development',
    modulePreload: false,
    rolldownOptions: {
      input: {
        ...Object.fromEntries(PAGES.map(page => [page, path.join(src, page, `${page}.html`)])),
        background: path.join(src, 'background/main.ts'),
      },
      output: {
        entryFileNames: chunk => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
}));
