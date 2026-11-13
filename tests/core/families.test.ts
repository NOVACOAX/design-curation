import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  FamilyNotFoundError, acceptFamily, listFamilies, mergeFamilies, proposeFamily,
  readFamily, renameFamily, updateFamily,
} from '../../src/core/families.ts';
import { createRef, editRef, readRef } from '../../src/core/refStore.ts';
import { paths } from '../../src/core/config.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-families-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

const propose = (name = 'Dither Mono') =>
  proposeFamily({ name, idea: 'i', traits: ['t'], how_to_apply: ['h'] });

async function refIn(family: string | undefined, title = 'R'): Promise<number> {
  const ref = await createRef({ category: 'web', title, source: { kind: 'link', platform: 'website', url: `https://x.test/${title}` } });
  if (family) await editRef(ref.fm.id, { family }, { lock: false });
  return ref.fm.id;
}

test('proposeFamily creates a proposed family with a unique slug', async () => {
  const a = await propose();
  const b = await propose();
  const c = await propose();
  expect(a).toMatchObject({ slug: 'dither-mono', name: 'Dither Mono', status: 'proposed' });
  expect(Number.isNaN(Date.parse(a.created))).toBe(false);
  expect(b.slug).toBe('dither-mono-2');
  expect(c.slug).toBe('dither-mono-3');
});

test('concurrent proposals get distinct slugs', async () => {
  const all = await Promise.all([propose(), propose(), propose()]);
  expect(new Set(all.map(f => f.slug)).size).toBe(3);
});

test('family file has front matter and a readable body', async () => {
  await proposeFamily({ name: 'Dither Mono', idea: 'Grainy halftone', traits: ['one-bit', 'noise'], how_to_apply: ['use a 1px grid'] });
  const text = await fs.readFile(path.join(paths().families, 'dither-mono.md'), 'utf8');
  expect(text).toMatch(/^---\n/);
  expect(text).toContain('slug: dither-mono');
  expect(text).toContain('# Dither Mono');
  expect(text).toContain('Grainy halftone');
  expect(text).toContain('## Traits');
  expect(text).toContain('- one-bit');
  expect(text).toContain('## How to apply');
  expect(text).toContain('- use a 1px grid');
  expect(await readFamily('dither-mono')).toMatchObject({ idea: 'Grainy halftone', traits: ['one-bit', 'noise'] });
});

test('readFamily throws FamilyNotFoundError for an unknown slug', async () => {
  await expect(readFamily('nope')).rejects.toBeInstanceOf(FamilyNotFoundError);
  await expect(readFamily('../etc')).rejects.toBeInstanceOf(FamilyNotFoundError);
});

test('updateFamily patches fields and regenerates the body; acceptFamily flips status', async () => {
  await propose();
  const updated = await updateFamily('dither-mono', { idea: 'new idea', traits: ['a', 'b'] });
  expect(updated).toMatchObject({ idea: 'new idea', traits: ['a', 'b'], how_to_apply: ['h'], status: 'proposed' });
  expect(await fs.readFile(path.join(paths().families, 'dither-mono.md'), 'utf8')).toContain('new idea');
  expect((await acceptFamily('dither-mono')).status).toBe('accepted');
  expect((await readFamily('dither-mono')).status).toBe('accepted');
  await expect(acceptFamily('missing')).rejects.toBeInstanceOf(FamilyNotFoundError);
});

test('members are derived from refs', async () => {
  await propose();
  await propose('Other');
  await refIn('dither-mono');
  await refIn('other');
  await refIn('dither-mono');
  await refIn(undefined);
  const families = await listFamilies();
  expect(families.find(f => f.slug === 'dither-mono')!.members).toEqual([1, 3]);
  expect(families.find(f => f.slug === 'other')!.members).toEqual([2]);
});

test('listFamilies is empty before any family exists', async () => {
  expect(await listFamilies()).toEqual([]);
});

test('renameFamily rewrites member refs and removes the old file', async () => {
  await propose();
  const id = await refIn('dither-mono');
  const renamed = await renameFamily('dither-mono', 'Dither Noir');
  expect(renamed).toMatchObject({ slug: 'dither-noir', name: 'Dither Noir' });
  expect((await readRef(id)).fm.family).toBe('dither-noir');
  await expect(readFamily('dither-mono')).rejects.toBeInstanceOf(FamilyNotFoundError);
  const list = await listFamilies();
  expect(list.map(f => f.slug)).toEqual(['dither-noir']);
  expect(list[0].members).toEqual([id]);
});

test('renameFamily to the same slug only updates the name', async () => {
  await propose();
  const id = await refIn('dither-mono');
  const renamed = await renameFamily('dither-mono', 'DITHER  mono!');
  expect(renamed).toMatchObject({ slug: 'dither-mono', name: 'DITHER  mono!' });
  expect((await readRef(id)).fm.family).toBe('dither-mono');
  expect((await listFamilies()).map(f => f.slug)).toEqual(['dither-mono']);
});

test('renameFamily refuses a slug that another family already holds', async () => {
  await propose();
  await propose('Other');
  await expect(renameFamily('other', 'Dither Mono')).rejects.toThrow(/already exists/);
  expect((await listFamilies()).map(f => f.slug)).toEqual(['dither-mono', 'other']);
});

test('mergeFamilies moves members and deletes the source', async () => {
  await propose();
  await propose('Other');
  const a = await refIn('dither-mono');
  const b = await refIn('other');
  await mergeFamilies('dither-mono', 'other');
  const list = await listFamilies();
  expect(list.map(f => f.slug)).toEqual(['other']);
  expect(list[0].members).toEqual([a, b]);
  expect((await readRef(a)).fm.family).toBe('other');
});

test('mergeFamilies rejects merging into itself or unknown families without changes', async () => {
  await propose();
  const id = await refIn('dither-mono');
  await expect(mergeFamilies('dither-mono', 'dither-mono')).rejects.toThrow();
  await expect(mergeFamilies('dither-mono', 'ghost')).rejects.toBeInstanceOf(FamilyNotFoundError);
  await expect(mergeFamilies('ghost', 'dither-mono')).rejects.toBeInstanceOf(FamilyNotFoundError);
  expect((await listFamilies()).map(f => f.slug)).toEqual(['dither-mono']);
  expect((await readRef(id)).fm.family).toBe('dither-mono');
});

test('unreadable refs are ignored when deriving members', async () => {
  await propose();
  const id = await refIn('dither-mono');
  const broken = await refIn('dither-mono', 'Broken');
  await fs.writeFile(path.join(paths().refs, '0002-broken', 'ref.md'), '---\n: : bad\n---\n');
  expect((await listFamilies())[0].members).toEqual([id]);
  expect(broken).toBe(2);
});
