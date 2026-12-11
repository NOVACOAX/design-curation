import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import { strToU8, zipSync } from 'fflate';
import type { CaptureQueue } from '../../src/capture/pipeline.ts';
import { listFamilies } from '../../src/core/families.ts';
import { editRef, listRefs, readRef, updateRef } from '../../src/core/refStore.ts';
import { readRecipe } from '../../src/core/recipes.ts';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { createApp } from '../../src/server/app.ts';
import { EventHub } from '../../src/server/events.ts';
import { checkBundles, importBundles } from '../../scripts/import-recipes.ts';

let tmp: string;
let bundles: string;
let app: Hono;
/** Titles whose capture the fake queue fails. */
let failCapture: Set<string>;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-import-'));
  process.env.DC_LIBRARY_DIR = path.join(tmp, 'library');
  bundles = path.join(tmp, 'bundles');
  failCapture = new Set();
  const queue = {
    enqueue: vi.fn((id: number) => {
      void updateRef(id, ref => {
        const state = failCapture.has(ref.fm.title) ? 'failed' : 'done';
        ref.fm.capture = { state, updated: new Date().toISOString(), ...(state === 'failed' && { error: 'ffmpeg broke' }) };
        if (state === 'failed') ref.fm.status = 'capture_failed';
      });
    }),
    retry: vi.fn(),
    emit: vi.fn(),
  };
  app = createApp({ queue: queue as unknown as CaptureQueue, events: new EventHub(), importCookies: async () => undefined, webDir: tmp, token: () => null });
});
afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

const FAMILY = {
  key: 'shot-camera-space', name: 'Shot: Camera & Space', idea: 'Shots that move the camera through space',
  traits: ['One axis of movement'], how_to_apply: ['Use for reveals'],
};

const ANALYSIS = {
  idea: 'Parts of a product fly apart along one axis, hold, then settle',
  tags: ['shot', 'reveal', 'medium-energy'],
  palette: [{ hex: '#0E0E10', role: 'Ground', confidence: 'measured' }],
  fonts: [],
  sections: {
    look: ['Dark ground, one product, soft key light'],
    type: ['No type in the shot'],
    rhythm: ['5.7s, three beats'],
    transitions: ['Hard cut in and out'],
    movement: ['Parts separate on Z with a 4-frame stagger'],
    holds: ['Hold 2s at full separation'],
    accent_rules: ['None'],
    never_do: ['Pulse the whole frame on the beat'],
    output: ['1920x1080, 30fps'],
  },
  direction_web_app: { carry_over: ['Staggered reveal'], adapt: ['Shorter on the web'], avoid: ['Random motion'] },
  analysis_notes: 'From the upstream guide and code.',
};

async function writeBundle(name: string, overrides: { meta?: Record<string, unknown>; analysis?: Record<string, unknown>; guide?: string; clip?: string; code?: boolean } = {}) {
  const dir = path.join(bundles, 'refs', name);
  await fs.mkdir(dir, { recursive: true });
  const meta = {
    key: `shotcraft/${name}`, title: name.replace(/-/g, ' '), category: 'motion', family: FAMILY.key, made_with: ['remotion'],
    credit: 'Video Shotcraft', licence: 'Apache-2.0', upstream: `https://example.com/${name}.tsx`, page_url: `https://example.com/gallery#${name}`,
    ...overrides.meta,
  };
  await fs.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
  await fs.writeFile(path.join(dir, 'guide.md'), overrides.guide ?? `# ${meta.title}\n\nHow to build it.`);
  await fs.writeFile(path.join(dir, 'clip.mp4'), overrides.clip ?? `video bytes for ${name}`);
  if (overrides.code !== false) await fs.writeFile(path.join(dir, 'code.zip'), zipSync({ [`src/${name}.tsx`]: strToU8('export {};') }));
  await fs.writeFile(path.join(dir, 'analysis.json'), JSON.stringify({ ...ANALYSIS, ...overrides.analysis }));
}

async function writeFamilies(list = [FAMILY]) {
  await fs.mkdir(bundles, { recursive: true });
  await fs.writeFile(path.join(bundles, 'families.json'), JSON.stringify(list));
}

type Fetch = typeof fetch;
const appFetch: Fetch = (input, init) => Promise.resolve(app.request(String(input), init as RequestInit));

/** Throws once, like a dropped connection, on the first request that matches. */
function dropOnce(match: (method: string, url: URL) => boolean): Fetch {
  let dropped = false;
  return (input, init) => {
    const url = new URL(String(input));
    if (!dropped && match((init?.method ?? 'GET').toUpperCase(), url)) {
      dropped = true;
      return Promise.reject(new TypeError('fetch failed'));
    }
    return appFetch(input, init);
  };
}

const run = (fetchImpl: Fetch = appFetch, only?: string[]) =>
  importBundles(bundles, { server: 'http://127.0.0.1:4637', token: null, fetch: fetchImpl, only, pollMs: 2, log: () => {} });

test('two bundles in one family become two analysed refs with recipes in one accepted family', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('exploded-view');

  const report = await run();
  expect(report).toEqual({ added: ['shotcraft/card-stack', 'shotcraft/exploded-view'], resumed: [], skipped: [], failed: [] });

  const { refs } = await listRefs();
  expect(refs).toHaveLength(2);
  for (const ref of refs) {
    expect(ref.fm.status).toBe('analysed');
    expect(ref.fm.category).toBe('motion');
    expect(ref.fm.recipe?.key).toMatch(/^shotcraft\//);
    expect((await readRecipe(ref))?.files).toHaveLength(1);
  }
  const families = await listFamilies();
  expect(families).toHaveLength(1);
  expect(families[0]).toMatchObject({ name: 'Shot: Camera & Space', status: 'accepted' });
  expect(families[0]!.members.sort()).toEqual(refs.map(r => r.fm.id).sort());
});

test('a second run skips both and changes nothing, including a title the user edited', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('exploded-view');
  await run();
  await editRef(1, { title: 'My own title' }, { lock: true });
  const before = await Promise.all([1, 2].map(async id => fs.readFile(path.join((await readRef(id)).dir, 'ref.md'), 'utf8')));

  const report = await run();
  expect(report).toEqual({ added: [], resumed: [], skipped: ['shotcraft/card-stack', 'shotcraft/exploded-view'], failed: [] });
  const after = await Promise.all([1, 2].map(async id => fs.readFile(path.join((await readRef(id)).dir, 'ref.md'), 'utf8')));
  expect(after).toEqual(before);
  expect((await listRefs()).refs).toHaveLength(2);
});

test.each([
  ['after the ref is created', (m: string, u: URL) => m === 'POST' && u.pathname.endsWith('/recipe')],
  ['after the recipe', (m: string, u: URL) => m === 'GET' && /^\/api\/refs\/\d+$/.test(u.pathname)],
  ['before the analysis', (m: string, u: URL) => m === 'POST' && u.pathname === '/mcp'],
])('a run stopped %s is finished by the next run, with no duplicate', async (_, match) => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('exploded-view');

  const first = await run(dropOnce(match));
  expect(first.failed.map(f => f.key)).toEqual(['shotcraft/card-stack']);
  expect(first.added).toEqual(['shotcraft/exploded-view']);

  const second = await run();
  expect(second.failed).toEqual([]);
  expect(second.resumed).toEqual(['shotcraft/card-stack']);
  expect(second.skipped).toEqual(['shotcraft/exploded-view']);
  const { refs } = await listRefs();
  expect(refs).toHaveLength(2);
  expect(refs.every(r => r.fm.status === 'analysed' && r.fm.recipe)).toBe(true);
  expect((await listFamilies()).map(f => f.status)).toEqual(['accepted']);
});

test('a clip already held by an unrelated ref fails that bundle, names the ref, and leaves it alone', async () => {
  await writeFamilies();
  await writeBundle('card-stack', { clip: 'shared bytes' });
  const clipFile = path.join(tmp, 'mine.mp4');
  await fs.writeFile(clipFile, 'shared bytes');
  const form = new FormData();
  form.set('category', 'motion');
  form.set('title', 'My own film');
  form.set('file', new File([await fs.readFile(clipFile)], 'mine.mp4'));
  const res = await app.request('http://127.0.0.1:4637/api/refs', { method: 'POST', body: form });
  const { id } = (await res.json()) as { id: number };
  // The fake queue marks the capture done in the background; let it finish before taking the snapshot.
  await vi.waitFor(async () => expect((await readRef(id)).fm.capture.state).toBe('done'));
  const before = await fs.readFile(path.join((await readRef(id)).dir, 'ref.md'), 'utf8');

  const report = await run();
  expect(report.failed).toEqual([{ key: 'shotcraft/card-stack', reason: expect.stringMatching(new RegExp(`#${id}.*My own film`)) }]);
  expect(await fs.readFile(path.join((await readRef(id)).dir, 'ref.md'), 'utf8')).toBe(before);
  expect((await listRefs()).refs).toHaveLength(1);
});

test('a failed capture is reported and the run carries on', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('exploded-view');
  failCapture.add('card stack');
  const report = await run();
  expect(report.failed).toEqual([{ key: 'shotcraft/card-stack', reason: expect.stringMatching(/capture failed.*ffmpeg broke/i) }]);
  expect(report.added).toEqual(['shotcraft/exploded-view']);
});

test('--only imports the named keys alone', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('exploded-view');
  const report = await run(appFetch, ['shotcraft/exploded-view']);
  expect(report.added).toEqual(['shotcraft/exploded-view']);
  expect((await listRefs()).refs).toHaveLength(1);
});

test('check validates every bundle and names each problem; an import with a bad bundle sends nothing', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await writeBundle('too-long', { guide: 'x'.repeat(45_001) });
  await writeBundle('bad-analysis', { analysis: { palette: [{ hex: 'red', role: 'x', confidence: 'measured' }] } });
  await writeBundle('no-family', { meta: { family: 'unknown-family' } });
  await writeBundle('bad-key', { meta: { key: 'Not A Key' } });
  await fs.rm(path.join(bundles, 'refs', 'card-stack', 'clip.mp4'));

  const problems = await checkBundles(bundles);
  const byName = Object.fromEntries(problems.map(p => [p.bundle, p.errors.join(' | ')]));
  expect(Object.keys(byName).sort()).toEqual(['bad-analysis', 'bad-key', 'card-stack', 'no-family', 'too-long']);
  expect(byName['card-stack']).toMatch(/clip\.mp4/);
  expect(byName['too-long']).toMatch(/45000/);
  expect(byName['bad-analysis']).toMatch(/hex/);
  expect(byName['no-family']).toMatch(/unknown-family/);
  expect(byName['bad-key']).toMatch(/key/);

  const sent = vi.fn(appFetch);
  await expect(run(sent)).rejects.toThrow(/5 bundles have problems/);
  expect(sent).not.toHaveBeenCalled();
  expect((await listRefs()).refs).toHaveLength(0);
});

test('resuming after a 409 only takes over a ref with the same title and no recipe', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  // A ref left half-made by an earlier run: same clip, same title, no recipe.
  const form = new FormData();
  form.set('category', 'motion');
  form.set('title', 'card stack');
  form.set('file', new File([await fs.readFile(path.join(bundles, 'refs', 'card-stack', 'clip.mp4'))], 'card-stack.mp4'));
  await app.request('http://127.0.0.1:4637/api/refs', { method: 'POST', body: form });
  const report = await run();
  expect(report.resumed).toEqual(['shotcraft/card-stack']);
  expect((await listRefs()).refs).toHaveLength(1);
  expect((await readRef(1)).fm.recipe?.key).toBe('shotcraft/card-stack');
});

test('check passes ready bundles and changes nothing', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  expect(await checkBundles(bundles)).toEqual([]);
  expect((await listRefs()).refs).toHaveLength(0);
});

test('a rerun skips a ref the user sent back for re-analysis, and leaves it pending', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await run();
  await app.request('http://127.0.0.1:4637/api/refs/1/reanalyse', { method: 'POST' });
  const report = await run();
  expect(report.skipped).toEqual(['shotcraft/card-stack']);
  expect((await readRef(1)).fm.status).toBe('pending');
});

test('a run stopped before its family was accepted has the family accepted by the next run', async () => {
  await writeFamilies();
  await writeBundle('card-stack');
  await run(dropOnce((m, u) => m === 'POST' && u.pathname.endsWith('/accept')));
  expect((await listFamilies()).map(f => f.status)).toEqual(['proposed']);
  const report = await run();
  expect(report.skipped).toEqual(['shotcraft/card-stack']);
  expect((await listFamilies()).map(f => f.status)).toEqual(['accepted']);
});
