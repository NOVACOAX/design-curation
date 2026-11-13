import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { captureWhatships, parseWhatships } from '../../src/capture/whatships.ts';
import { createRef, readRef } from '../../src/core/refStore.ts';
import { CAPTURE_TIMEOUTS } from '../../src/core/config.ts';

const fixtures = path.join(import.meta.dirname, '..', 'fixtures', 'whatships');
const html = await fs.readFile(path.join(fixtures, 'figma-3d-transforms.html'), 'utf8');
const md = await fs.readFile(path.join(fixtures, 'figma-3d-transforms.md'), 'utf8');
const PAGE = 'https://whatships.com/videos/figma-3d-transforms/';

let lib: string;

beforeEach(async () => {
  lib = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-ws-'));
  process.env.DC_LIBRARY_DIR = lib;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(lib, { recursive: true, force: true });
});

test('parseWhatships pulls the X video and original post, never the proxy', () => {
  const m = parseWhatships(html, md);
  expect(m.videoUrl).toMatch(/^https:\/\/video\.twimg\.com\/.+\.mp4/);
  expect(m.videoUrl).not.toContain('proxy.whatships.com');
  expect(m.original_post).toBe('https://x.com/figma/status/2120926665790681354');
  expect(m.title).toBe('Figma — 3D Transforms');
  expect(m.company).toBe('Figma');
  expect(m.category).toBe('Design');
  expect(m.tags).toEqual(['figma', '3d']);
  expect(m.author).toBe('@figma');
  expect(m.duration).toBe(35);
});

test('parseWhatships tolerates a page with no video', () => {
  const m = parseWhatships('<html></html>', '# Some Title\n');
  expect(m.title).toBe('Some Title');
  expect(m.videoUrl).toBeUndefined();
  expect(m.tags).toEqual([]);
});

test('captureWhatships streams the twimg video and records the original post', async () => {
  const requested: { url: string; accept?: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
    requested.push({ url, accept: init?.headers?.Accept });
    if (url === PAGE) {
      const markdown = init?.headers?.Accept === 'text/markdown';
      return new Response(markdown ? md : html, { status: 200 });
    }
    return new Response(new Blob([new Uint8Array([1, 2, 3, 4])]).stream(), { status: 200 });
  });

  const ref = await createRef({
    category: 'motion',
    source: { kind: 'link', platform: 'whatships', url: PAGE },
  });
  const { videoFile, meta } = await captureWhatships(ref);

  expect(videoFile).toBe(path.join(ref.dir, 'source', 'video.mp4'));
  expect([...(await fs.readFile(videoFile))]).toEqual([1, 2, 3, 4]);
  expect(meta.videoUrl).toMatch(/^https:\/\/video\.twimg\.com\//);
  expect(requested.some(r => r.url.includes('proxy.whatships.com'))).toBe(false);
  expect(requested.filter(r => r.url === PAGE).map(r => r.accept).sort()).toEqual(['text/html', 'text/markdown']);

  const saved = await readRef(ref.fm.id);
  expect(saved.fm.source.original_post).toBe('https://x.com/figma/status/2120926665790681354');
  expect(saved.fm.source.author).toBe('@figma');
  expect(await fs.readdir(path.join(ref.dir, 'source'))).toEqual(['video.mp4']);
});

test('every whatships fetch carries an abort signal, and a hung one becomes a clear error', async () => {
  const signals: (AbortSignal | undefined)[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    signals.push(init?.signal);
    if (url === PAGE) {
      return new Response(init?.headers?.Accept === 'text/markdown' ? md : html, { status: 200 });
    }
    // The video request never answers; it only ends when the signal fires.
    return new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason));
    });
  });
  const saved = { ...CAPTURE_TIMEOUTS };
  CAPTURE_TIMEOUTS.whatshipsVideoMs = 50;
  try {
    const ref = await createRef({ category: 'motion', source: { kind: 'link', platform: 'whatships', url: PAGE } });
    await expect(captureWhatships(ref)).rejects.toThrow(/timed out/);
    expect(signals).toHaveLength(3);
    expect(signals.every(signal => signal instanceof AbortSignal)).toBe(true);
    expect(await fs.readdir(path.join(ref.dir, 'source'))).toEqual([]);
  } finally {
    Object.assign(CAPTURE_TIMEOUTS, saved);
  }
  expect(saved.whatshipsVideoMs).toBe(10 * 60_000);
  expect(saved.whatshipsPageMs).toBe(60_000);
});
