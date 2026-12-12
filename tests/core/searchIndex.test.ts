import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { closeIndex, counts, indexIsEmpty, rebuildIndex, removeRef, searchRefs, upsertRef } from '../../src/core/searchIndex.ts';
import { refDirName, trashRef, writeRef } from '../../src/core/refStore.ts';
import { paths } from '../../src/core/config.ts';
import type { RefFrontMatter } from '../../src/core/schema.ts';
import { minimalRef } from '../helpers.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-index-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  closeIndex();
  vi.restoreAllMocks();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

const put = (overrides: Partial<RefFrontMatter>) => {
  const fm = minimalRef(overrides);
  return writeRef({ fm, dir: path.join(paths().refs, refDirName(fm.id, fm.slug)) });
};

const seed = async () => {
  await put({
    id: 1,
    slug: 'stillpage',
    title: 'Stillpage',
    category: 'web',
    status: 'analysed',
    family: 'dither-mono',
    idea: 'A quiet editorial landing page',
    tags: ['halftone dot texture', 'serif'],
    fonts: [{ name: 'GT Sectra', role: 'display', confidence: 'confirmed' }],
    palette: [{ hex: '#C2512E', role: 'accent', confidence: 'measured' }],
    sections: { layout: ['Single column with wide margins'] },
    capture: { state: 'done', updated: '2026-11-13T09:00:00.000Z' },
  });
  await put({
    id: 2,
    slug: 'night-roll',
    title: 'Night roll',
    category: 'photography',
    added: '2026-11-13T10:00:00.000Z',
    tags: ['neon', 'serif'],
    user_notes: 'grain from the lantern shots',
  });
};

test('search finds by tag, font and hex', async () => {
  await seed();
  expect(searchRefs({ query: 'halftone' })[0].id).toBe(1);
  expect(searchRefs({ query: 'Sectra' })[0].id).toBe(1);
  expect(searchRefs({ query: 'C2512E' })[0].id).toBe(1);
  expect(searchRefs({ query: 'lantern' })[0].id).toBe(2);
  expect(searchRefs({ query: 'margins' })[0].id).toBe(1);
  expect(searchRefs({ query: 'nonexistentword' })).toEqual([]);
});

test('search ranks title matches above other matches', async () => {
  await put({ id: 1, slug: 'a', title: 'Plain', idea: 'mentions orbit once' });
  await put({ id: 2, slug: 'b', title: 'Orbit', idea: 'something else' });
  expect(searchRefs({ query: 'orbit' }).map(c => c.id)).toEqual([2, 1]);
});

test('search input with FTS syntax characters never throws', async () => {
  await seed();
  expect(searchRefs({ query: '"C2512E"' })[0].id).toBe(1);
  expect(searchRefs({ query: '#C2512E' })[0].id).toBe(1);
  expect(() => searchRefs({ query: 'half-tone' })).not.toThrow();
  for (const q of ['"', 'a:b', '(', '*', 'NEAR(', '-', 'AND', 'x OR', '^foo', '   ']) {
    expect(() => searchRefs({ query: q })).not.toThrow();
  }
  // Punctuation-only input behaves like no query rather than matching nothing.
  expect(searchRefs({ query: '--' })).toHaveLength(2);
});

test('with no query results are newest first', async () => {
  await seed();
  expect(searchRefs({}).map(c => c.id)).toEqual([2, 1]);
  expect(searchRefs({ limit: 1 }).map(c => c.id)).toEqual([2]);
});

test('filters combine', async () => {
  await seed();
  await put({ id: 3, slug: 'other-web', title: 'Other web', category: 'web', family: 'brutal-grid', tags: ['serif'] });
  expect(searchRefs({ category: 'web', family: 'dither-mono' }).map(c => c.id)).toEqual([1]);
  expect(searchRefs({ category: 'web' }).map(c => c.id).sort()).toEqual([1, 3]);
  expect(searchRefs({ category: 'photography', family: 'dither-mono' })).toEqual([]);
  expect(searchRefs({ tags: ['serif', 'neon'] }).map(c => c.id)).toEqual([2]);
  expect(searchRefs({ tags: ['SERIF'], category: 'web' }).map(c => c.id).sort()).toEqual([1, 3]);
  expect(searchRefs({ query: 'serif', category: 'web', status: 'analysed' }).map(c => c.id)).toEqual([1]);
  expect(searchRefs({ status: 'pending' }).map(c => c.id).sort()).toEqual([2, 3]);
});

test('needs_attention covers pending, capture_failed and signin_needed', async () => {
  await put({ id: 1, slug: 'a', status: 'analysed', capture: { state: 'done', updated: 'x' } });
  await put({ id: 2, slug: 'b', status: 'pending' });
  await put({ id: 3, slug: 'c', status: 'capture_failed', capture: { state: 'failed', updated: 'x' } });
  await put({ id: 4, slug: 'd', status: 'analysed', capture: { state: 'signin_needed', updated: 'x' } });
  expect(searchRefs({ status: 'needs_attention' }).map(c => c.id).sort()).toEqual([2, 3, 4]);
  expect(counts().needsAttention).toBe(3);
});

test('cards carry the fields the library grid needs', async () => {
  await seed();
  await fs.writeFile(path.join(paths().refs, '0001-stillpage', 'thumb.webp'), 'x');
  upsertRef(minimalRef({ id: 1, slug: 'stillpage', title: 'Stillpage', family: 'dither-mono', idea: 'i',
    palette: [{ hex: '#C2512E', role: 'accent', confidence: 'measured' }] }), path.join(paths().refs, '0001-stillpage'));
  const [withThumb] = searchRefs({ query: 'stillpage' });
  expect(withThumb).toMatchObject({
    id: 1, slug: 'stillpage', title: 'Stillpage', category: 'web', family: 'dither-mono', idea: 'i',
    status: 'pending', capture_state: 'queued', hexes: ['#C2512E'], thumb: 'refs/0001-stillpage/thumb.webp',
  });
  const noThumb = searchRefs({ query: 'night' })[0];
  expect(noThumb.thumb).toBeUndefined();
  expect(noThumb.tags).toEqual(['neon', 'serif']);
});

test('a card names the video to preview: the scroll video, else the first source video', async () => {
  await seed();
  const dir = path.join(paths().refs, '0001-stillpage');
  const reindex = () => upsertRef(minimalRef({ id: 1, slug: 'stillpage', title: 'Stillpage' }), dir);
  const preview = () => searchRefs({ query: 'stillpage' })[0]!.preview;

  reindex();
  expect(preview()).toBeUndefined();

  await fs.mkdir(path.join(dir, 'source'), { recursive: true });
  await fs.writeFile(path.join(dir, 'source', 'still.jpg'), 'x');
  await fs.writeFile(path.join(dir, 'source', 'clip.mov'), 'x');
  reindex();
  expect(preview()).toBe('refs/0001-stillpage/source/clip.mov');

  await fs.mkdir(path.join(dir, 'capture'), { recursive: true });
  await fs.writeFile(path.join(dir, 'capture', 'scroll.mp4'), 'x');
  reindex();
  expect(preview()).toBe('refs/0001-stillpage/capture/scroll.mp4');
});

test('counts by category, family and pending', async () => {
  await seed();
  const c = counts();
  expect(c.total).toBe(2);
  expect(c.byCategory.web).toBe(1);
  expect(c.byCategory.photography).toBe(1);
  expect(c.byCategory.motion).toBe(0);
  expect(c.byFamily).toEqual({ 'dither-mono': 1 });
  expect(c.pending).toBe(1);
  expect(c.needsAttention).toBe(1);
});

test('writeRef keeps the index current, upsert replaces, removeRef and trashRef drop', async () => {
  await seed();
  await put({ id: 1, slug: 'stillpage', title: 'Renamed', tags: ['fresh'] });
  expect(searchRefs({ query: 'halftone' })).toEqual([]);
  expect(searchRefs({ query: 'fresh' })[0].title).toBe('Renamed');
  expect(counts().total).toBe(2);
  removeRef(1);
  expect(counts().total).toBe(1);
  expect(searchRefs({ query: 'fresh' })).toEqual([]);
  await trashRef(2);
  expect(counts().total).toBe(0);
  expect(searchRefs({ query: 'neon' })).toEqual([]);
});

test('index errors never fail writeRef or trashRef', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // A directory where the index file should be makes every open fail.
  await fs.mkdir(paths().index, { recursive: true });
  await put({ id: 1, slug: 'a' });
  expect((await fs.stat(path.join(paths().refs, '0001-a', 'ref.md'))).isFile()).toBe(true);
  await trashRef(1);
  expect((await fs.stat(path.join(paths().trash, '0001-a', 'ref.md'))).isFile()).toBe(true);
  expect(warn).toHaveBeenCalledTimes(2);
});

test('rebuildIndex skips broken refs and reports them', async () => {
  await seed();
  await fs.rm(path.join(paths().refs, '0002-night-roll'), { recursive: true });
  await fs.mkdir(path.join(paths().refs, '0003-broken'), { recursive: true });
  await fs.writeFile(path.join(paths().refs, '0003-broken', 'ref.md'), 'not: [valid');
  const r = await rebuildIndex();
  expect(r.errors).toHaveLength(1);
  expect(r.errors[0].dir).toMatch(/0003-broken/);
  expect(r.count).toBe(1);
  expect(searchRefs({}).map(c => c.id)).toEqual([1]);
});

test('rebuildIndex drops index rows whose ref no longer exists', async () => {
  await seed();
  await fs.rm(path.join(paths().refs, '0002-night-roll'), { recursive: true });
  await rebuildIndex();
  expect(counts().total).toBe(1);
  expect(searchRefs({ query: 'neon' })).toEqual([]);
});

test('index file can be deleted and rebuilt', async () => {
  await seed();
  await fs.rm(paths().index, { force: true });
  await fs.rm(`${paths().index}-wal`, { force: true });
  await fs.rm(`${paths().index}-shm`, { force: true });
  expect(searchRefs({ query: 'halftone' })).toEqual([]);
  const r = await rebuildIndex();
  expect(r.count).toBe(2);
  expect(searchRefs({ query: 'halftone' })[0].id).toBe(1);
  expect(searchRefs({ query: 'C2512E' })[0].id).toBe(1);
});

test('each library dir gets its own index', async () => {
  await seed();
  const other = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-index-other-'));
  try {
    process.env.DC_LIBRARY_DIR = other;
    expect(searchRefs({})).toEqual([]);
    process.env.DC_LIBRARY_DIR = tmp;
    expect(searchRefs({})).toHaveLength(2);
  } finally {
    closeIndex();
    await fs.rm(other, { recursive: true, force: true });
  }
});

const withRecipe = async (overrides: Partial<RefFrontMatter>, guide: string) => {
  const fm = minimalRef({ recipe: { made_with: ['remotion'], key: 'shotcraft/x', updated: '2026-12-11T00:00:00.000Z' }, ...overrides });
  const dir = path.join(paths().refs, refDirName(fm.id, fm.slug));
  await fs.mkdir(path.join(dir, 'recipe'), { recursive: true });
  await fs.writeFile(path.join(dir, 'recipe', 'guide.md'), guide);
  await writeRef({ fm, dir });
};

test('a word only in a recipe guide finds the ref, below a ref with it in the title', async () => {
  await withRecipe({ id: 1, slug: 'a', title: 'Card stack' }, 'Panels scatter like an exploded diagram');
  await put({ id: 2, slug: 'b', title: 'Exploded diagram' });
  expect(searchRefs({ query: 'exploded' }).map(card => card.id)).toEqual([2, 1]);
});

test('recipe: true keeps only refs with recipes, and their cards carry the key', async () => {
  await withRecipe({ id: 1, slug: 'a', title: 'Card stack' }, 'guide');
  await put({ id: 2, slug: 'b', title: 'Plain' });
  const cards = searchRefs({ recipe: true });
  expect(cards.map(card => card.id)).toEqual([1]);
  expect(cards[0].recipe).toEqual({ key: 'shotcraft/x' });
  expect(searchRefs({}).find(card => card.id === 2)?.recipe).toBeUndefined();
});

test('an index made by the old schema is replaced, and a rebuild restores every ref', async () => {
  await seed();
  closeIndex();
  await fs.rm(paths().index, { force: true });
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(paths().index);
  old.exec(`create table refs (id integer primary key, category text not null, family text, status text not null,
    capture_state text not null, added text not null, tags text not null, card text not null);
    create virtual table refs_fts using fts5(title, tags, idea, fonts, palette, sections, family, notes, source);
    insert into refs values (1, 'web', null, 'pending', 'queued', '2026', '[]', '{"id":1}');`);
  old.close();

  expect(() => searchRefs({})).not.toThrow();
  expect(indexIsEmpty()).toBe(true);
  await rebuildIndex();
  expect(indexIsEmpty()).toBe(false);
  expect(searchRefs({}).map(card => card.id).sort()).toEqual([1, 2]);
  expect(searchRefs({ query: 'halftone' })[0].id).toBe(1);
});
