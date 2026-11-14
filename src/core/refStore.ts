import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { paths } from './config.ts';
import type { Category } from './categories.ts';
import { RefFrontMatter } from './schema.ts';
import type { Source } from './schema.ts';
import { describeError, parseRefFile, stringifyRefFile } from './frontmatter.ts';
import { renderBody } from './body.ts';
import { removeRef, upsertRef } from './searchIndex.ts';

export { renderBody };

export type Ref = { fm: RefFrontMatter; dir: string };

export class RefNotFoundError extends Error {
  idOrSlug: number | string;
  constructor(idOrSlug: number | string) {
    super(`No ref found for ${typeof idOrSlug === 'number' ? 'id' : 'slug'} "${idOrSlug}"`);
    this.name = 'RefNotFoundError';
    this.idOrSlug = idOrSlug;
  }
}

const REF_FILE = 'ref.md';
const DIR_PATTERN = /^(\d+)-(.*)$/;

export function refDirName(id: number, slug: string): string {
  return `${String(id).padStart(4, '0')}-${slug}`;
}

export function slugify(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
}

/** `base`, or `base-2`, `base-3`… when another ref's folder already uses it, so a slug names one ref. */
function uniqueSlug(base: string, folderNames: string[], ownId?: number): string {
  const taken = new Set(folderNames.flatMap(name => {
    const m = DIR_PATTERN.exec(name);
    return m && Number(m[1]) !== ownId ? [m[2]!] : [];
  }));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

export function refFiles(ref: Ref): { source: string; capture: string; frames: string; thumb: string } {
  return {
    source: path.join(ref.dir, 'source'),
    capture: path.join(ref.dir, 'capture'),
    frames: path.join(ref.dir, 'frames'),
    thumb: path.join(ref.dir, 'thumb.webp'),
  };
}

async function dirNames(parent: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(parent, { withFileTypes: true });
    return entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function readRefDir(dir: string): Promise<Ref> {
  const text = await fs.readFile(path.join(dir, REF_FILE), 'utf8');
  return { fm: parseRefFile(text).fm, dir };
}

/** Creates and renames are serialised in-process so two of them can't pick the same id or slug. */
let createQueue: Promise<unknown> = Promise.resolve();

function serialised<T>(job: () => Promise<T>): Promise<T> {
  const run = createQueue.then(job);
  createQueue = run.catch(() => undefined);
  return run;
}

export function createRef(input: {
  category: Category;
  title?: string;
  user_notes?: string;
  source: Source;
}): Promise<Ref> {
  return serialised(() => createRefNow(input));
}

/**
 * Gives a ref the slug made from `name`, moving its folder (and every capture in it) to match.
 * Used when capture finds a title for a ref imported as Untitled.
 */
export function renameRef(id: number, name: string): Promise<Ref> {
  return serialised(async () => {
    const ref = await readRef(id);
    const { refs } = paths();
    const slug = uniqueSlug(slugify(name) || 'untitled', await dirNames(refs), id);
    const dir = path.join(refs, refDirName(id, slug));
    if (slug === ref.fm.slug && dir === ref.dir) return ref;
    if (dir !== ref.dir) await fs.rename(ref.dir, dir);
    const next: Ref = { fm: { ...ref.fm, slug }, dir };
    await writeRef(next);
    return next;
  });
}

async function createRefNow(input: {
  category: Category;
  title?: string;
  user_notes?: string;
  source: Source;
}): Promise<Ref> {
  const p = paths();
  const live = await dirNames(p.refs);
  const used = [...live, ...(await dirNames(p.trash))]
    .map(name => Number(DIR_PATTERN.exec(name)?.[1] ?? 0));
  const id = Math.max(0, ...used) + 1;
  const title = input.title?.trim() || 'Untitled';
  const slug = uniqueSlug(slugify(title) || 'untitled', live);
  const now = new Date().toISOString();
  const fm: RefFrontMatter = {
    id,
    slug,
    title,
    category: input.category,
    status: 'pending',
    added: now,
    source: input.source,
    capture: { state: 'queued', updated: now },
    tags: [],
    palette: [],
    fonts: [],
    sections: {},
    locked_fields: [],
    previous: [],
  };
  if (input.user_notes) fm.user_notes = input.user_notes;
  const ref: Ref = { fm: RefFrontMatter.parse(fm), dir: path.join(p.refs, refDirName(id, slug)) };
  const files = refFiles(ref);
  await Promise.all([files.source, files.capture, files.frames].map(d => fs.mkdir(d, { recursive: true })));
  await writeRef(ref);
  return ref;
}

/** Locate a ref folder by id or slug without opening ref.md, so broken refs can still be found. */
async function findRefDir(idOrSlug: number | string): Promise<string> {
  const { refs } = paths();
  const names = await dirNames(refs);
  const id = typeof idOrSlug === 'number' ? idOrSlug : /^\d+$/.test(idOrSlug) ? Number(idOrSlug) : null;
  const match = names.find(name => {
    const m = DIR_PATTERN.exec(name);
    if (!m) return false;
    return id !== null ? Number(m[1]) === id : m[2] === idOrSlug || name === idOrSlug;
  });
  if (!match) throw new RefNotFoundError(idOrSlug);
  return path.join(refs, match);
}

export async function readRef(idOrSlug: number | string): Promise<Ref> {
  return readRefDir(await findRefDir(idOrSlug));
}

/** Validate, regenerate the body from the front matter, then write atomically. */
export async function writeRef(ref: Ref): Promise<void> {
  const fm = RefFrontMatter.parse(ref.fm);
  const text = stringifyRefFile(fm, renderBody(fm));
  await fs.mkdir(ref.dir, { recursive: true });
  const file = path.join(ref.dir, REF_FILE);
  const tmp = path.join(ref.dir, `.${REF_FILE}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (error) {
    await fs.rm(tmp, { force: true });
    throw error;
  }
  indexSafely(() => upsertRef(fm, ref.dir));
}

/** The index is a cache; the files are the truth, so index trouble never fails a write. */
function indexSafely(update: () => void): void {
  try {
    update();
  } catch (error) {
    console.warn(`Search index not updated (run \`pnpm run reindex\`): ${describeError(error)}`);
  }
}

export async function listRefs(): Promise<{ refs: Ref[]; errors: { dir: string; message: string }[] }> {
  const { refs: root } = paths();
  const refs: Ref[] = [];
  const errors: { dir: string; message: string }[] = [];
  for (const name of await dirNames(root)) {
    const dir = path.join(root, name);
    try {
      refs.push(await readRefDir(dir));
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      errors.push({ dir, message: missing ? `No ${REF_FILE} in this folder` : describeError(error) });
    }
  }
  return { refs, errors };
}

type EditablePatch = Partial<Pick<RefFrontMatter, 'title' | 'category' | 'tags' | 'user_notes'>> & {
  /** `null` (or an empty string) moves the ref to Unsorted by removing its family. */
  family?: string | null;
};

export async function editRef(id: number, patch: EditablePatch, opts: { lock: boolean }): Promise<Ref> {
  const ref = await readRef(id);
  const keys = (Object.keys(patch) as (keyof EditablePatch)[]).filter(key => patch[key] !== undefined);
  const fm = { ...ref.fm, ...Object.fromEntries(keys.map(key => [key, patch[key]])) } as RefFrontMatter;
  if (keys.includes('family') && !patch.family) delete fm.family;
  if (keys.includes('user_notes') && !patch.user_notes?.trim()) delete fm.user_notes;
  if (opts.lock) fm.locked_fields = [...new Set([...ref.fm.locked_fields, ...keys])];
  const next = { fm, dir: ref.dir };
  await writeRef(next);
  return next;
}

export async function trashRef(id: number): Promise<void> {
  const dir = await findRefDir(id);
  const { trash } = paths();
  await fs.mkdir(trash, { recursive: true });
  await fs.rename(dir, path.join(trash, path.basename(dir)));
  indexSafely(() => removeRef(id));
}

const TRACKING_PARAMS = new Set(['fbclid', 'igsh', 'si', 'ref']);

export function normalizeUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return url.trim();
  }
  const host = u.host.toLowerCase().replace(/^www\./, '');
  const kept = [...u.searchParams.entries()]
    .filter(([key]) => !key.startsWith('utm_') && !TRACKING_PARAMS.has(key))
    .sort(([a], [b]) => a.localeCompare(b));
  const search = kept.length ? `?${new URLSearchParams(kept).toString()}` : '';
  return `${u.protocol}//${host}${u.pathname.replace(/\/+$/, '')}${search}`;
}

export async function findDuplicate(query: { url?: string; hash?: string }): Promise<number | null> {
  if (!query.url && !query.hash) return null;
  const url = query.url ? normalizeUrl(query.url) : null;
  const { refs } = await listRefs();
  for (const { fm } of refs) {
    if (url && fm.source.url && normalizeUrl(fm.source.url) === url) return fm.id;
    if (query.hash && fm.source.hash === query.hash) return fm.id;
  }
  return null;
}
