// Pass 2 of the extension build: the content script as one classic (IIFE) file, since
// manifest content scripts can't be ES modules. Writes beside pass 1's output.
import path from 'node:path';
import { defineConfig } from 'vite';

const here = import.meta.dirname;

export default defineConfig({
  root: here,
  publicDir: false,
  build: {
    outDir: path.join(here, 'dist'),
    emptyOutDir: false,
    lib: {
      entry: path.join(here, 'src/content/main.ts'),
      name: 'designCurationContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
