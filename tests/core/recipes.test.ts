import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { RecipeError, readRecipe, recipeTextSync, saveRecipe, unpackCode } from '../../src/core/recipes.ts';
import { addRefItem, createRef, readRef, renameRef, trashRef } from '../../src/core/refStore.ts';
import { saveAnalysis } from '../../src/core/analysis.ts';
import { paths } from '../../src/core/config.ts';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { webAnalysis } from '../helpers.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-recipes-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

const META = { made_with: ['remotion'], key: 'shotcraft/exploded-view', credit: 'Video Shotcraft', licence: 'Apache-2.0' };
const codeZip = (files: Record<string, string> = { 'src/A.tsx': 'export const A = 1;\n' }) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])));

const newRef = () =>
  createRef({ category: 'web', title: 'Exploded view', source: { kind: 'link', platform: 'website', url: 'https://a.test' } });

test('unpackCode returns the files and skips folder entries', () => {
  const zip = zipSync({ src: { 'A.tsx': strToU8('a') }, public: { 'a.png': new Uint8Array([1, 2]) }, empty: {} });
  const files = unpackCode(zip);
  expect([...files.keys()].sort()).toEqual(['public/a.png', 'src/A.tsx']);
  expect(new TextDecoder().decode(files.get('src/A.tsx'))).toBe('a');
});

test.each(['../a', '/a', 'C:\\a', 'a/../../b', 'a\0b'])('unpackCode refuses the unsafe name %j', name => {
  const zip = zipSync({ [name]: strToU8('x') });
  expect(() => unpackCode(zip)).toThrow(RecipeError);
});

test('unpackCode refuses more than 2000 files', () => {
  const many = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`f${i}.txt`, strToU8('x')]));
  expect(() => unpackCode(zipSync(many))).toThrow(/2000 files/);
});

test('unpackCode refuses more than 60 MB unpacked', () => {
  const zip = zipSync({ 'a.bin': new Uint8Array(31_000_000), 'b.bin': new Uint8Array(31_000_000) }, { level: 1 });
  expect(() => unpackCode(zip)).toThrow(RecipeError);
});

test('saveRecipe writes the guide, the unpacked code and the zip, and stamps the front matter', async () => {
  const ref = await newRef();
  const zip = codeZip();
  const saved = await saveRecipe(ref.fm.id, { guide: '# Exploded view\n\nParts fly apart.', meta: META, codeZip: zip });
  expect(await fs.readFile(path.join(saved.dir, 'recipe', 'guide.md'), 'utf8')).toContain('Parts fly apart.');
  expect(await fs.readFile(path.join(saved.dir, 'recipe', 'code', 'src', 'A.tsx'), 'utf8')).toBe('export const A = 1;\n');
  expect(new Uint8Array(await fs.readFile(path.join(saved.dir, 'recipe', 'code.zip')))).toEqual(zip);
  const back = await readRef(ref.fm.id);
  expect(back.fm.recipe).toMatchObject(META);
  expect(back.fm.recipe?.updated).toMatch(/^\d{4}-/);
});

test('saving again without code keeps the old code; with code, the old recipe goes to trash', async () => {
  const ref = await newRef();
  await saveRecipe(ref.fm.id, { guide: 'one', meta: META, codeZip: codeZip() });
  await saveRecipe(ref.fm.id, { guide: 'two', meta: META });
  let recipe = await readRecipe(await readRef(ref.fm.id));
  expect(recipe?.guide).toBe('two');
  expect(recipe?.files).toEqual([{ path: 'src/A.tsx', bytes: 20 }]);
  expect(recipe?.hasZip).toBe(true);

  await saveRecipe(ref.fm.id, { guide: 'three', meta: META, codeZip: codeZip({ 'src/B.tsx': 'b' }) });
  recipe = await readRecipe(await readRef(ref.fm.id));
  expect(recipe?.files.map(f => f.path)).toEqual(['src/B.tsx']);
  const trashed = (await fs.readdir(paths().trash)).filter(name => name.startsWith(`${path.basename(ref.dir)}--recipe-`));
  expect(trashed.length).toBeGreaterThanOrEqual(1);
  const guides = await Promise.all(trashed.map(name => fs.readFile(path.join(paths().trash, name, 'guide.md'), 'utf8')));
  expect(guides).toContain('two');
  // no staging folders are left behind
  expect((await fs.readdir(ref.dir)).filter(name => name.startsWith('.recipe-'))).toEqual([]);
});

test.each([['too long', 'x'.repeat(45_001)], ['empty', '  \n ']])('a guide that is %s throws and leaves the old recipe', async (_, guide) => {
  const ref = await newRef();
  await saveRecipe(ref.fm.id, { guide: 'keep me', meta: META, codeZip: codeZip() });
  await expect(saveRecipe(ref.fm.id, { guide, meta: META, codeZip: codeZip({ 'x.ts': 'x' }) })).rejects.toThrow(RecipeError);
  const recipe = await readRecipe(await readRef(ref.fm.id));
  expect(recipe?.guide).toBe('keep me');
  expect(recipe?.files.map(f => f.path)).toEqual(['src/A.tsx']);
});

test('a bad zip or bad meta throws RecipeError and changes nothing', async () => {
  const ref = await newRef();
  await saveRecipe(ref.fm.id, { guide: 'keep me', meta: META });
  await expect(saveRecipe(ref.fm.id, { guide: 'new', meta: META, codeZip: zipSync({ '../x': strToU8('x') }) })).rejects.toThrow(RecipeError);
  await expect(saveRecipe(ref.fm.id, { guide: 'new', meta: { made_with: [] } })).rejects.toThrow(RecipeError);
  await expect(saveRecipe(ref.fm.id, { guide: 'new', meta: { ...META, upstream: 'javascript:alert(1)' } })).rejects.toThrow(RecipeError);
  expect((await readRecipe(await readRef(ref.fm.id)))?.guide).toBe('keep me');
});

test('the recipe stays with a ref that is renamed, given more items and analysed', async () => {
  const ref = await newRef();
  await saveRecipe(ref.fm.id, { guide: 'stays', meta: META, codeZip: codeZip() });
  const before = (await readRef(ref.fm.id)).fm.recipe;
  await renameRef(ref.fm.id, 'Something else');
  await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://b.test' } });
  const result = await saveAnalysis(ref.fm.id, webAnalysis({ family: { new: true, name: 'F', idea: 'i', traits: ['t'], how_to_apply: ['h'] } }));
  expect(result.ok).toBe(true);
  const after = await readRef(ref.fm.id);
  expect(after.fm.recipe).toEqual(before);
  expect((await readRecipe(after))?.guide).toBe('stays');
  expect(recipeTextSync(after.dir)).toBe('stays');
});

test('a trashed ref keeps its recipe folder', async () => {
  const ref = await newRef();
  await saveRecipe(ref.fm.id, { guide: 'stays', meta: META });
  await trashRef(ref.fm.id);
  expect(await fs.readFile(path.join(paths().trash, path.basename(ref.dir), 'recipe', 'guide.md'), 'utf8')).toBe('stays');
});

test('readRecipe and recipeTextSync are empty for a ref without one', async () => {
  const ref = await newRef();
  expect(await readRecipe(ref)).toBeNull();
  expect(recipeTextSync(ref.dir)).toBe('');
});
