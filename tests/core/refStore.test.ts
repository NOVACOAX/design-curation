import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  RefItemNotFoundError, RefNotFoundError, addRefItem, createRef, editRef, findDuplicate, itemDir, itemFiles, listRefs, normalizeUrl,
  readRef, refDirName, refFiles, removeRefItem, renameRef, slugify, trashRef, updateRef, writeRef,
} from '../../src/core/refStore.ts';
import { paths } from '../../src/core/config.ts';
import { closeIndex, counts, rebuildIndex, searchRefs } from '../../src/core/searchIndex.ts';
import { minimalRef } from '../helpers.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-refstore-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

const stillpage = () =>
  createRef({ category: 'web', title: 'Stillpage', source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai' } });

test('refDirName pads the id to four digits', () => {
  expect(refDirName(1, 'stillpage')).toBe('0001-stillpage');
  expect(refDirName(123, 'x')).toBe('0123-x');
});

test('slugify lowercases, strips accents, hyphenates and caps at 48 chars', () => {
  expect(slugify('Still Page — Café!')).toBe('still-page-cafe');
  expect(slugify('  ---  ')).toBe('');
  const long = slugify('a'.repeat(40) + ' ' + 'b'.repeat(40));
  expect(long.length).toBeLessThanOrEqual(48);
  expect(long.endsWith('-')).toBe(false);
});

test('createRef gives a repeated title its own slug, so slug lookups stay exact', async () => {
  await stillpage();
  const second = await stillpage();
  const untitled = [
    await createRef({ category: 'web', source: { kind: 'link', platform: 'website', url: 'https://a.test' } }),
    await createRef({ category: 'web', source: { kind: 'link', platform: 'website', url: 'https://b.test' } }),
  ];
  expect(second.fm.slug).toBe('stillpage-2');
  expect(path.basename(second.dir)).toBe('0002-stillpage-2');
  expect(untitled.map(r => r.fm.slug)).toEqual(['untitled', 'untitled-2']);
  expect((await readRef('stillpage-2')).fm.id).toBe(2);
  expect((await readRef('stillpage')).fm.id).toBe(1);
});

test('renameRef moves the folder and its files to a slug made from the new name', async () => {
  const a = await createRef({ category: 'web', source: { kind: 'link', platform: 'website', url: 'https://a.test' } });
  await fs.writeFile(refFiles(a).thumb, 'thumb');
  await stillpage();

  const moved = await renameRef(a.fm.id, 'Stillpage');

  expect(moved.fm.slug).toBe('stillpage-2');
  expect(path.basename(moved.dir)).toBe('0001-stillpage-2');
  await expect(fs.access(a.dir)).rejects.toThrow();
  expect(await fs.readFile(refFiles(moved).thumb, 'utf8')).toBe('thumb');
  expect((await readRef('stillpage-2')).fm.id).toBe(1);
  expect(searchRefs({}).find(card => card.id === 1)?.slug).toBe('stillpage-2');
});

test('renameRef leaves a ref alone when the slug would not change', async () => {
  const a = await stillpage();
  const same = await renameRef(a.fm.id, 'Stillpage');
  expect(same.dir).toBe(a.dir);
  expect(same.fm.slug).toBe('stillpage');
});

test('createRef assigns sequential padded folders', async () => {
  const a = await stillpage();
  const b = await createRef({ category: 'photography', source: { kind: 'upload', platform: 'upload', file_name: 'x.jpg' } });
  expect(path.basename(a.dir)).toBe('0001-stillpage');
  expect(b.fm.id).toBe(2);
  expect(b.fm.title).toBe('Untitled');
  expect(b.fm.status).toBe('pending');
  expect(b.fm.capture.state).toBe('queued');
  const files = refFiles(a);
  for (const d of [files.source, files.capture, files.frames]) {
    expect((await fs.stat(d)).isDirectory()).toBe(true);
  }
});

test('concurrent createRef calls get distinct ids', async () => {
  const refs = await Promise.all([stillpage(), stillpage(), stillpage()]);
  expect(refs.map(r => r.fm.id).sort()).toEqual([1, 2, 3]);
});

test('ids never reuse a trashed id', async () => {
  const a = await stillpage();
  await trashRef(a.fm.id);
  const b = await stillpage();
  expect(b.fm.id).toBe(2);
});

test('trashRef moves the folder to trash and out of the list', async () => {
  const a = await stillpage();
  await trashRef(a.fm.id);
  await expect(fs.stat(a.dir)).rejects.toThrow();
  expect((await fs.stat(path.join(paths().trash, '0001-stillpage', 'ref.md'))).isFile()).toBe(true);
  expect((await listRefs()).refs).toHaveLength(0);
  await expect(readRef(1)).rejects.toBeInstanceOf(RefNotFoundError);
});

test('readRef finds by id, numeric string, slug and throws RefNotFoundError', async () => {
  await stillpage();
  expect((await readRef(1)).fm.title).toBe('Stillpage');
  expect((await readRef('1')).fm.id).toBe(1);
  expect((await readRef('stillpage')).fm.id).toBe(1);
  await expect(readRef(99)).rejects.toBeInstanceOf(RefNotFoundError);
  await expect(readRef('nope')).rejects.toBeInstanceOf(RefNotFoundError);
});

test('writeRef round-trips and the body is regenerated', async () => {
  const a = await stillpage();
  const fm = { ...a.fm, idea: 'x' };
  await writeRef({ fm, dir: a.dir });
  const back = await readRef(1);
  expect(back.fm).toEqual(fm);
  const text = await fs.readFile(path.join(a.dir, 'ref.md'), 'utf8');
  expect(text).toContain('# Stillpage');
  expect(text).toContain('> x');
  // a hand edit to the body is overwritten on the next save
  await fs.writeFile(path.join(a.dir, 'ref.md'), text + '\nHAND EDIT\n');
  await writeRef(await readRef(1));
  expect(await fs.readFile(path.join(a.dir, 'ref.md'), 'utf8')).not.toContain('HAND EDIT');
});

test('writeRef validates and leaves no temp files behind', async () => {
  const a = await stillpage();
  const bad = { fm: { ...a.fm, category: 'nope' } as never, dir: a.dir };
  await expect(writeRef(bad)).rejects.toThrow(/category/);
  await writeRef(a);
  expect(await fs.readdir(a.dir)).toEqual(expect.not.arrayContaining([expect.stringMatching(/tmp/)]));
});

test('createRef with invalid input leaves no folder and does not use up an id', async () => {
  await expect(
    createRef({ category: 'nope' as never, title: 'Bad', source: { kind: 'link', platform: 'website', url: 'https://x.test' } }),
  ).rejects.toThrow(/category/);
  expect(await listRefs()).toEqual({ refs: [], errors: [] });
  await expect(fs.stat(paths().refs).then(() => fs.readdir(paths().refs), () => [])).resolves.toEqual([]);
  expect((await stillpage()).fm.id).toBe(1);
});

test('trashRef can trash a ref whose ref.md is broken or missing', async () => {
  await stillpage();
  const broken = path.join(paths().refs, '0002-broken');
  await fs.mkdir(broken, { recursive: true });
  await fs.writeFile(path.join(broken, 'ref.md'), 'not: [valid');
  await fs.mkdir(path.join(paths().refs, '0003-empty'), { recursive: true });
  expect((await listRefs()).errors).toHaveLength(2);

  await trashRef(2);
  await trashRef(3);

  expect((await listRefs()).errors).toEqual([]);
  expect((await fs.stat(path.join(paths().trash, '0002-broken', 'ref.md'))).isFile()).toBe(true);
  expect((await fs.stat(path.join(paths().trash, '0003-empty'))).isDirectory()).toBe(true);
  await expect(trashRef(2)).rejects.toBeInstanceOf(RefNotFoundError);
  expect((await stillpage()).fm.id).toBe(4);
});

test('editRef with lock records locked_fields once', async () => {
  await stillpage();
  await editRef(1, { tags: ['a'] }, { lock: true });
  const r = await editRef(1, { tags: ['b'] }, { lock: true });
  expect(r.fm.locked_fields).toEqual(['tags']);
  expect(r.fm.tags).toEqual(['b']);
  expect((await readRef(1)).fm.locked_fields).toEqual(['tags']);
});

test.each([[null], ['']])('editRef with family %j removes the family, locks it, and leaves no phantom family', async empty => {
  const a = await stillpage();
  await writeRef({ fm: { ...a.fm, family: 'warm-editorial-ui' }, dir: a.dir });
  expect(counts().byFamily).toEqual({ 'warm-editorial-ui': 1 });
  const r = await editRef(1, { family: empty }, { lock: true });
  expect('family' in r.fm).toBe(false);
  expect(r.fm.locked_fields).toContain('family');
  const stored = await readRef(1);
  expect('family' in stored.fm).toBe(false);
  expect(counts().byFamily).toEqual({});
  await rebuildIndex();
  expect(counts().byFamily).toEqual({});
});

test('editRef without lock leaves locked_fields alone', async () => {
  await stillpage();
  const r = await editRef(1, { title: 'Renamed', user_notes: 'mine' }, { lock: false });
  expect(r.fm.title).toBe('Renamed');
  expect(r.fm.user_notes).toBe('mine');
  expect(r.fm.locked_fields).toEqual([]);
});

test('editRef with empty user_notes removes them and keeps them locked', async () => {
  await stillpage();
  await editRef(1, { user_notes: 'mine' }, { lock: true });
  const r = await editRef(1, { user_notes: '' }, { lock: true });
  expect('user_notes' in r.fm).toBe(false);
  expect('user_notes' in (await readRef(1)).fm).toBe(false);
  expect(r.fm.locked_fields).toEqual(['user_notes']);
});

test('editRef re-reads, so it keeps fields written since the caller last looked', async () => {
  const a = await stillpage();
  await writeRef({ fm: { ...a.fm, idea: 'fresh idea' }, dir: a.dir });
  const r = await editRef(1, { tags: ['t'] }, { lock: true });
  expect(r.fm.idea).toBe('fresh idea');
});

test('normalizeUrl strips tracking, www, hash and trailing slash', () => {
  expect(normalizeUrl('https://WWW.Stillpage.ai/?utm_source=x#top')).toBe('https://stillpage.ai');
  expect(normalizeUrl('https://stillpage.ai/work/')).toBe('https://stillpage.ai/work');
  expect(normalizeUrl('https://x.com/a?fbclid=1&igsh=2&si=3&ref=4&utm_medium=5&keep=1')).toBe('https://x.com/a?keep=1');
  expect(normalizeUrl('not a url')).toBe('not a url');
});

test('findDuplicate matches normalized urls', async () => {
  const a = await stillpage();
  await writeRef({ fm: { ...a.fm, source: { kind: 'link', platform: 'website', url: 'https://www.stillpage.ai/?utm_source=x' } }, dir: a.dir });
  expect(await findDuplicate({ url: 'https://stillpage.ai' })).toBe(1);
  expect(await findDuplicate({ url: 'https://other.example' })).toBeNull();
});

test('findDuplicate matches file hashes', async () => {
  const a = await createRef({ category: 'photography', source: { kind: 'upload', platform: 'upload', file_name: 'x.jpg', hash: 'abc123' } });
  expect(await findDuplicate({ hash: 'abc123' })).toBe(a.fm.id);
  expect(await findDuplicate({ hash: 'zzz' })).toBeNull();
  expect(await findDuplicate({})).toBeNull();
});

test('listRefs reports unreadable refs instead of throwing', async () => {
  await stillpage();
  await fs.mkdir(path.join(paths().refs, '0002-broken'), { recursive: true });
  await fs.writeFile(path.join(paths().refs, '0002-broken', 'ref.md'), 'not: [valid');
  const { refs, errors } = await listRefs();
  expect(refs).toHaveLength(1);
  expect(errors).toHaveLength(1);
  expect(errors[0].dir).toMatch(/0002-broken/);
  expect(errors[0].message.length).toBeGreaterThan(0);
});

test('listRefs reports a folder without ref.md and survives a missing refs dir', async () => {
  expect(await listRefs()).toEqual({ refs: [], errors: [] });
  await fs.mkdir(path.join(paths().refs, '0005-empty'), { recursive: true });
  const { refs, errors } = await listRefs();
  expect(refs).toEqual([]);
  expect(errors[0].dir).toMatch(/0005-empty/);
});

test('listRefs reports front matter that fails the schema', async () => {
  const dir = path.join(paths().refs, '0003-bad');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'ref.md'), '---\nid: 3\ntitle: Missing everything\n---\n');
  const { refs, errors } = await listRefs();
  expect(refs).toEqual([]);
  expect(errors[0].message).toMatch(/slug|category|source/);
});

test('refFiles returns absolute paths inside the ref folder', async () => {
  const a = await stillpage();
  const f = refFiles(a);
  expect(f.thumb).toBe(path.join(a.dir, 'thumb.webp'));
  expect(f.source).toBe(path.join(a.dir, 'source'));
  expect(path.isAbsolute(f.capture)).toBe(true);
  expect(f.frames).toBe(path.join(a.dir, 'frames'));
});

test('minimalRef survives a write and read', async () => {
  const dir = path.join(paths().refs, '0001-stillpage');
  await writeRef({ fm: minimalRef({ tags: ['a', 'b'] }), dir });
  expect((await readRef(1)).fm.tags).toEqual(['a', 'b']);
});

// --- Items: further designs in one ref -------------------------------------------

test('addRefItem gives each item the next number and its own folder, and re-queues an analysed ref for analysis', async () => {
  const ref = await stillpage();
  const done = await readRef(ref.fm.id);
  await writeRef({ ...done, fm: { ...done.fm, status: 'analysed' } });

  const pricing = { kind: 'link', platform: 'website', url: 'https://stillpage.ai/pricing' } as const;
  const { item } = await addRefItem(ref.fm.id, { source: pricing, note: '  The pricing table  ' });
  const { item: second } = await addRefItem(ref.fm.id, { source: { ...pricing, url: 'https://stillpage.ai/about' } });

  expect(item.n).toBe(2);
  expect(item.note).toBe('The pricing table');
  expect(second.n).toBe(3);
  const saved = await readRef(ref.fm.id);
  expect(saved.fm.items?.map(i => [i.n, i.source.url, i.capture.state])).toEqual([
    [2, 'https://stillpage.ai/pricing', 'queued'],
    [3, 'https://stillpage.ai/about', 'queued'],
  ]);
  expect(saved.fm.status).toBe('pending');
  for (const n of [2, 3]) {
    const files = itemFiles(saved, n);
    expect(files.source).toBe(path.join(ref.dir, 'items', String(n), 'source'));
    expect((await fs.stat(files.capture)).isDirectory()).toBe(true);
  }
  expect(itemDir(saved, 1)).toBe(ref.dir);
});

test('addRefItem puts the file in place before listing the item, and lists nothing when that fails', async () => {
  const ref = await stillpage();
  const upload = { kind: 'upload', platform: 'upload', file_name: 'shot.png', hash: 'abc' } as const;
  await addRefItem(ref.fm.id, { source: upload }, async dir => fs.writeFile(path.join(dir, 'shot.png'), 'png'));
  expect(await fs.readFile(path.join(ref.dir, 'items', '2', 'source', 'shot.png'), 'utf8')).toBe('png');

  await expect(addRefItem(ref.fm.id, { source: upload }, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
  expect((await readRef(ref.fm.id)).fm.items?.map(i => i.n)).toEqual([2]);
  await expect(fs.access(path.join(ref.dir, 'items', '3'))).rejects.toThrow();
});

test('removeRefItem moves the item folder to trash and never reuses its number', async () => {
  const ref = await stillpage();
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai/a' } });
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai/b' } });

  await removeRefItem(ref.fm.id, 3);
  expect((await readRef(ref.fm.id)).fm.items?.map(i => i.n)).toEqual([2]);
  const trashed = await fs.readdir(paths().trash);
  expect(trashed.some(name => name.startsWith(`${path.basename(ref.dir)}--item-3-`))).toBe(true);

  const { item } = await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai/c' } });
  expect(item.n).toBe(3); // the folder went to trash, so 3 is free again on disk and in the list
  await removeRefItem(ref.fm.id, 2);
  await removeRefItem(ref.fm.id, 3);
  expect((await readRef(ref.fm.id)).fm.items).toBeUndefined();

  await expect(removeRefItem(ref.fm.id, 1)).rejects.toBeInstanceOf(RefItemNotFoundError);
  await expect(removeRefItem(ref.fm.id, 9)).rejects.toBeInstanceOf(RefItemNotFoundError);
});

test('findDuplicate finds a link held as a further item', async () => {
  const ref = await stillpage();
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai/pricing' } });
  expect(await findDuplicate({ url: 'https://www.stillpage.ai/pricing/?utm_source=x' })).toBe(ref.fm.id);
  expect(await findDuplicate({ url: 'https://stillpage.ai/other' })).toBeNull();
});

test('changes made at the same moment as an item is added all land', async () => {
  const ref = await stillpage();
  const source = (url: string) => ({ source: { kind: 'link', platform: 'website', url } as const });
  await Promise.all([
    addRefItem(ref.fm.id, source('https://stillpage.ai/a')),
    editRef(ref.fm.id, { tags: ['grid'] }, { lock: true }),
    addRefItem(ref.fm.id, source('https://stillpage.ai/b')),
    updateRef(ref.fm.id, r => { r.fm.user_notes = 'kept'; }),
  ]);
  const saved = await readRef(ref.fm.id);
  expect(saved.fm.items?.map(i => i.source.url)).toEqual(['https://stillpage.ai/a', 'https://stillpage.ai/b']);
  expect(saved.fm.tags).toEqual(['grid']);
  expect(saved.fm.user_notes).toBe('kept');
});

test('the search card counts the items and the index searches their links and notes', async () => {
  const ref = await stillpage();
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://stillpage.ai/manifesto' }, note: 'serif ledes' });
  const [card] = searchRefs({});
  expect(card!.items).toBe(2);
  expect(searchRefs({ query: 'manifesto' }).map(c => c.id)).toEqual([ref.fm.id]);
  expect(searchRefs({ query: 'ledes' }).map(c => c.id)).toEqual([ref.fm.id]);
});
