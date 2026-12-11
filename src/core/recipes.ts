import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import { paths } from './config.ts';
import { describeError } from './frontmatter.ts';
import { RecipeMeta } from './schema.ts';
import { updateRef } from './refStore.ts';
import type { Ref } from './refStore.ts';

/**
 * A recipe lives in one `recipe/` folder inside the ref: `guide.md`, `code/` (unpacked) and `code.zip`.
 * Keeping it in one folder means a new recipe replaces the old with a single rename.
 */
export const RECIPE_DIR = 'recipe';
export const RECIPE_LIMITS = { guideChars: 45_000, zipBytes: 30_000_000, unpackedBytes: 60_000_000, files: 2000 };

export class RecipeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecipeError';
  }
}

export type Recipe = { guide: string; files: { path: string; bytes: number }[]; hasZip: boolean };

const MB = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;

/** A zip entry name made safe to write under `code/`, or an error naming why it isn't. */
function safeName(name: string): string {
  if (name.includes('\0')) throw new RecipeError(`The zip has a file name with a null character: ${JSON.stringify(name)}`);
  if (name.includes('\\')) throw new RecipeError(`The zip has a file name with a backslash: ${JSON.stringify(name)}`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new RecipeError(`The zip has an absolute path: ${name}`);
  const parts = name.split('/').filter(part => part !== '' && part !== '.');
  if (parts.includes('..')) throw new RecipeError(`The zip has a path that leaves its folder: ${name}`);
  if (!parts.length) throw new RecipeError(`The zip has an empty file name`);
  return parts.join('/');
}

/** Unpacks a code zip in memory, refusing unsafe paths and archives too large to keep. */
export function unpackCode(zip: Uint8Array): Map<string, Uint8Array> {
  if (zip.byteLength > RECIPE_LIMITS.zipBytes) {
    throw new RecipeError(`The code zip is ${MB(zip.byteLength)}; the limit is ${MB(RECIPE_LIMITS.zipBytes)}`);
  }
  let count = 0;
  let declared = 0;
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(zip, {
      filter: file => {
        if (file.name.endsWith('/')) return false;
        safeName(file.name);
        count++;
        declared += file.originalSize;
        if (count > RECIPE_LIMITS.files) throw new RecipeError(`The code zip has more than ${RECIPE_LIMITS.files} files`);
        if (declared > RECIPE_LIMITS.unpackedBytes) {
          throw new RecipeError(`The code zip unpacks to more than ${MB(RECIPE_LIMITS.unpackedBytes)}`);
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof RecipeError) throw error;
    throw new RecipeError(`The code zip can't be read: ${describeError(error)}`);
  }
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const [name, data] of Object.entries(unzipped)) {
    total += data.byteLength;
    if (total > RECIPE_LIMITS.unpackedBytes) {
      throw new RecipeError(`The code zip unpacks to more than ${MB(RECIPE_LIMITS.unpackedBytes)}`);
    }
    const clean = safeName(name);
    if (files.has(clean)) throw new RecipeError(`The code zip has ${clean} twice`);
    files.set(clean, data);
  }
  return files;
}

function checkGuide(guide: string): void {
  if (!guide.trim()) throw new RecipeError('The recipe guide is empty');
  if (guide.length > RECIPE_LIMITS.guideChars) {
    throw new RecipeError(`The recipe guide is ${guide.length} characters; the limit is ${RECIPE_LIMITS.guideChars}`);
  }
}

function checkMeta(meta: unknown): Omit<RecipeMeta, 'updated'> {
  const parsed = RecipeMeta.omit({ updated: true }).safeParse(meta);
  if (!parsed.success) {
    throw new RecipeError(`Bad recipe details: ${parsed.error.issues.map(i => `${i.path.join('.') || 'meta'}: ${i.message}`).join('; ')}`);
  }
  return parsed.data;
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}

/**
 * Saves a ref's recipe. Without `codeZip` the old code is kept. The new recipe is built in a
 * staging folder and swapped in under the ref's lock; the old one moves to `trash/`, never deleted.
 */
export async function saveRecipe(
  id: number,
  input: { guide: string; meta: unknown; codeZip?: Uint8Array },
): Promise<Ref> {
  checkGuide(input.guide);
  const meta = checkMeta(input.meta);
  const code = input.codeZip ? unpackCode(input.codeZip) : null;

  return updateRef(id, async ref => {
    const live = path.join(ref.dir, RECIPE_DIR);
    const staging = path.join(ref.dir, `.recipe-${randomUUID()}`);
    try {
      await fs.mkdir(staging);
      await fs.writeFile(path.join(staging, 'guide.md'), input.guide, 'utf8');
      if (code && input.codeZip) {
        const codeDir = path.join(staging, 'code');
        for (const [name, data] of code) {
          const target = path.join(codeDir, ...name.split('/'));
          if (!target.startsWith(codeDir + path.sep)) throw new RecipeError(`The zip has a path that leaves its folder: ${name}`);
          await fs.mkdir(path.dirname(target), { recursive: true });
          // Written as plain bytes, so a symlink entry in the zip becomes an ordinary file.
          await fs.writeFile(target, data);
        }
        await fs.writeFile(path.join(staging, 'code.zip'), input.codeZip);
      } else {
        if (await exists(path.join(live, 'code'))) await fs.cp(path.join(live, 'code'), path.join(staging, 'code'), { recursive: true });
        if (await exists(path.join(live, 'code.zip'))) await fs.copyFile(path.join(live, 'code.zip'), path.join(staging, 'code.zip'));
      }
      if (await exists(live)) {
        const { trash } = paths();
        await fs.mkdir(trash, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        await fs.rename(live, path.join(trash, `${path.basename(ref.dir)}--recipe-${stamp}-${randomUUID().slice(0, 8)}`));
      }
      await fs.rename(staging, live);
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true });
      throw error;
    }
    ref.fm.recipe = { ...meta, updated: new Date().toISOString() };
  });
}

async function listFiles(root: string, prefix = ''): Promise<{ path: string; bytes: number }[]> {
  let entries;
  try {
    entries = await fs.readdir(path.join(root, prefix), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const out: { path: string; bytes: number }[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...await listFiles(root, rel));
    else if (entry.isFile()) out.push({ path: rel, bytes: (await fs.stat(path.join(root, rel))).size });
  }
  return out;
}

/** The ref's recipe, or `null` when it has none (or its guide is missing). */
export async function readRecipe(ref: Ref): Promise<Recipe | null> {
  if (!ref.fm.recipe) return null;
  const dir = path.join(ref.dir, RECIPE_DIR);
  let guide: string;
  try {
    guide = await fs.readFile(path.join(dir, 'guide.md'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const files = (await listFiles(path.join(dir, 'code'))).sort((a, b) => a.path.localeCompare(b.path));
  return { guide, files, hasZip: await exists(path.join(dir, 'code.zip')) };
}

/** The guide's text for the search index; `''` when there is none. */
export function recipeTextSync(dir: string): string {
  try {
    return readFileSync(path.join(dir, RECIPE_DIR, 'guide.md'), 'utf8');
  } catch {
    return '';
  }
}
