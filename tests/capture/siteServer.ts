import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

const SITE_DIR = path.resolve(import.meta.dirname, '..', 'fixtures', 'site');
const FONT_FILE = path.resolve(
  import.meta.dirname, '..', '..', 'node_modules', '@fontsource', 'instrument-serif', 'files',
  'instrument-serif-latin-400-normal.woff2',
);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

const IMAGE_SIZES: Record<string, [number, number]> = {
  '/img/cover.png': [800, 600],
  '/img/wide.png': [900, 500],
  '/img/small.png': [100, 100],
  '/img/outside.png': [800, 800],
};

/** Extra response headers by path. hostile.html gets a strict CSP (the extension smoke test). */
const HEADERS: Record<string, Record<string, string>> = {
  '/hostile.html': { 'Content-Security-Policy': "default-src 'self'" },
};

/** Serves tests/fixtures/site plus the fixture web font (Instrument Serif, SIL OFL) and generated images. */
export async function startSiteServer(): Promise<{ server: Server; base: string }> {
  const server = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://x').pathname;
      let body: Buffer;
      let file = pathname;
      if (pathname === '/fixture-serif.woff2') {
        body = await readFile(FONT_FILE);
        file = '.woff2';
      } else if (IMAGE_SIZES[pathname]) {
        const [width, height] = IMAGE_SIZES[pathname]!;
        body = await sharp({ create: { width, height, channels: 3, background: '#C2512E' } }).png().toBuffer();
        file = '.png';
      } else {
        body = await readFile(path.join(SITE_DIR, path.basename(pathname)));
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', ...HEADERS[pathname] });
      res.end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { server, base: `http://127.0.0.1:${port}` };
}
