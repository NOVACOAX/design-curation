import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { paths } from './config.ts';
import { CATEGORIES } from './categories.ts';
import type { Category } from './categories.ts';
import { overallCapture } from './captureState.ts';
import type { RefFrontMatter } from './schema.ts';
import { listRefs } from './refStore.ts';
import { recipeTextSync } from './recipes.ts';

// The index is a disposable cache of the ref.md files; those stay the source of truth.
// The app server and the MCP server are separate processes sharing one WAL-mode file.

export type RefCard = {
  id: number;
  slug: string;
  title: string;
  category: Category;
  family?: string;
  tags: string[];
  idea?: string;
  status: RefFrontMatter['status'];
  capture_state: RefFrontMatter['capture']['state'];
  /** Path relative to the library root, set only when thumb.webp exists. */
  thumb?: string;
  /**
   * A video the grid plays while the card is under the pointer, relative to the library root:
   * a website's scroll video, else the first item's source video. Unset when there is neither.
   */
  preview?: string;
  added: string;
  hexes: string[];
  /** How many designs the ref holds, set only when there is more than one. */
  items?: number;
  /** Set when the ref holds a recipe (a full guide, and code where attached). */
  recipe?: { key?: string };
};

export type SearchQuery = {
  query?: string;
  category?: Category;
  family?: string;
  tags?: string[];
  status?: RefFrontMatter['status'] | 'needs_attention';
  /** Only refs that hold a recipe. */
  recipe?: boolean;
  limit?: number;
};

export type Counts = {
  total: number;
  byCategory: Record<Category, number>;
  byFamily: Record<string, number>;
  pending: number;
  needsAttention: number;
};

const NEEDS_ATTENTION = `(status in ('pending', 'capture_failed') or capture_state = 'signin_needed')`;

// Column order matters: bm25 weights below line up with it.
const FTS_COLUMNS = ['title', 'tags', 'idea', 'fonts', 'palette', 'sections', 'family', 'notes', 'source', 'recipe'] as const;
const BM25_WEIGHTS = [10, 6, 4, 3, 3, 1, 3, 2, 1, 0.5].join(', ');

/** Bumped whenever the tables change; an index of any other version is dropped and rebuilt from the files. */
const INDEX_VERSION = 3;

const SCHEMA = `
  create table if not exists refs (
    id integer primary key,
    category text not null,
    family text,
    status text not null,
    capture_state text not null,
    added text not null,
    tags text not null,
    has_recipe integer not null default 0,
    card text not null
  );
  create index if not exists refs_added on refs (added desc, id desc);
  create virtual table if not exists refs_fts using fts5(${FTS_COLUMNS.join(', ')});
`;

const handles = new Map<string, DatabaseSync>();

/** Handles are keyed by index path so tests that switch DC_LIBRARY_DIR stay isolated. */
function db(): DatabaseSync {
  const file = paths().index;
  const cached = handles.get(file);
  if (cached) {
    // The index is disposable: if someone deleted the file, drop the stale handle and start fresh.
    if (existsSync(file)) return cached;
    handles.delete(file);
    try { cached.close(); } catch { /* already unusable */ }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const handle = new DatabaseSync(file);
  try {
    handle.exec('pragma busy_timeout = 5000');
    handle.exec('pragma journal_mode = wal');
    migrate(handle);
  } catch (error) {
    handle.close();
    throw error;
  }
  handles.set(file, handle);
  return handle;
}

function userVersion(handle: DatabaseSync): number {
  return (handle.prepare('pragma user_version').get() as { user_version: number }).user_version;
}

/** An index from another version is dropped and made again empty; the next rebuild fills it. */
function migrate(handle: DatabaseSync): void {
  if (userVersion(handle) === INDEX_VERSION) {
    handle.exec(SCHEMA);
    return;
  }
  inTransaction(handle, () => {
    if (userVersion(handle) === INDEX_VERSION) return; // another process got there first
    handle.exec('drop table if exists refs_fts; drop table if exists refs;');
    handle.exec(SCHEMA);
    handle.exec(`pragma user_version = ${INDEX_VERSION}`);
  });
}

/** Whether the index holds no refs, as after a version change. The MCP rebuilds it then. */
export function indexIsEmpty(): boolean {
  return (db().prepare('select count(*) as n from refs').get() as { n: number }).n === 0;
}

export function closeIndex(): void {
  for (const handle of handles.values()) {
    try { handle.close(); } catch { /* already closed */ }
  }
  handles.clear();
}

function inTransaction(handle: DatabaseSync, work: () => void): void {
  handle.exec('begin immediate');
  try {
    work();
    handle.exec('commit');
  } catch (error) {
    handle.exec('rollback');
    throw error;
  }
}

const PREVIEW_VIDEO = /\.(mp4|m4v|webm|mov)$/i;

/** The first item's scroll video, else its first source video, as a path under `dir`. */
function previewFile(dir: string): string | undefined {
  const scroll = path.join(dir, 'capture', 'scroll.mp4');
  if (existsSync(scroll)) return scroll;
  try {
    const video = readdirSync(path.join(dir, 'source')).filter(name => PREVIEW_VIDEO.test(name)).sort()[0];
    return video ? path.join(dir, 'source', video) : undefined;
  } catch {
    return undefined;
  }
}

const libraryRelative = (file: string): string => path.relative(paths().library, file).split(path.sep).join('/');

function toCard(fm: RefFrontMatter, dir: string): RefCard {
  const thumbFile = path.join(dir, 'thumb.webp');
  const card: RefCard = {
    id: fm.id,
    slug: fm.slug,
    title: fm.title,
    category: fm.category,
    family: fm.family,
    tags: fm.tags,
    idea: fm.idea,
    status: fm.status,
    capture_state: overallCapture(fm).state,
    added: fm.added,
    hexes: fm.palette.map(p => p.hex),
  };
  if (fm.items?.length) card.items = fm.items.length + 1;
  if (fm.recipe) card.recipe = fm.recipe.key ? { key: fm.recipe.key } : {};
  if (existsSync(thumbFile)) card.thumb = libraryRelative(thumbFile);
  const preview = previewFile(dir);
  if (preview) card.preview = libraryRelative(preview);
  return card;
}

function ftsRow(fm: RefFrontMatter, dir: string): Record<(typeof FTS_COLUMNS)[number], string> {
  return {
    title: fm.title,
    tags: fm.tags.join(' '),
    idea: fm.idea ?? '',
    fonts: fm.fonts.map(f => `${f.name} ${f.role}`).join(' '),
    palette: fm.palette.map(p => `${p.hex} ${p.role}`).join(' '),
    sections: Object.values(fm.sections).flat().join(' '),
    family: fm.family ?? '',
    notes: [fm.user_notes, fm.analysis_notes, ...(fm.items ?? []).map(item => item.note)].filter(Boolean).join(' '),
    source: [fm.source, ...(fm.items ?? []).map(item => item.source)]
      .flatMap(s => [s.url, s.author, s.file_name])
      .concat((fm.items ?? []).map(item => item.title))
      .filter(Boolean)
      .join(' '),
    recipe: fm.recipe ? recipeTextSync(dir) : '',
  };
}

function write(handle: DatabaseSync, fm: RefFrontMatter, dir: string): void {
  const card = toCard(fm, dir);
  const fts = ftsRow(fm, dir);
  handle.prepare('delete from refs where id = ?').run(fm.id);
  handle.prepare('delete from refs_fts where rowid = ?').run(fm.id);
  handle
    .prepare('insert into refs (id, category, family, status, capture_state, added, tags, has_recipe, card) values (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(fm.id, fm.category, fm.family ?? null, fm.status, overallCapture(fm).state, fm.added, JSON.stringify(fm.tags), fm.recipe ? 1 : 0, JSON.stringify(card));
  handle
    .prepare(`insert into refs_fts (rowid, ${FTS_COLUMNS.join(', ')}) values (?, ${FTS_COLUMNS.map(() => '?').join(', ')})`)
    .run(fm.id, ...FTS_COLUMNS.map(column => fts[column]));
}

export function upsertRef(fm: RefFrontMatter, dir: string): void {
  const handle = db();
  inTransaction(handle, () => write(handle, fm, dir));
}

export function removeRef(id: number): void {
  const handle = db();
  inTransaction(handle, () => {
    handle.prepare('delete from refs where id = ?').run(id);
    handle.prepare('delete from refs_fts where rowid = ?').run(id);
  });
}

/** Replace the whole index from the files on disk. Broken refs are skipped and reported. */
export async function rebuildIndex(): Promise<{ count: number; errors: { dir: string; message: string }[] }> {
  const { refs, errors } = await listRefs();
  const handle = db();
  inTransaction(handle, () => {
    handle.exec('delete from refs');
    handle.exec('delete from refs_fts');
    for (const ref of refs) write(handle, ref.fm, ref.dir);
  });
  return { count: refs.length, errors };
}

/**
 * Turn user text into a safe FTS5 expression: each word becomes a quoted prefix term,
 * so characters like - " : ( * can never be parsed as query syntax. A hex like #C2512E
 * matches because the tokenizer drops the '#'. Returns null when nothing searchable remains.
 */
function toMatchExpression(text: string): string | null {
  const words = text.match(/[\p{L}\p{M}\p{N}]+/gu);
  return words ? words.map(word => `"${word}"*`).join(' ') : null;
}

export function searchRefs(q: SearchQuery): RefCard[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const match = q.query ? toMatchExpression(q.query) : null;

  if (match) {
    where.push('refs_fts match ?');
    args.push(match);
  }
  if (q.category) {
    where.push('r.category = ?');
    args.push(q.category);
  }
  if (q.family) {
    where.push('r.family = ?');
    args.push(q.family);
  }
  if (q.recipe) where.push('r.has_recipe = 1');
  for (const tag of q.tags ?? []) {
    where.push('exists (select 1 from json_each(r.tags) where lower(value) = lower(?))');
    args.push(tag);
  }
  if (q.status === 'needs_attention') {
    where.push(NEEDS_ATTENTION.replace(/\b(status|capture_state)\b/g, 'r.$1'));
  } else if (q.status) {
    where.push('r.status = ?');
    args.push(q.status);
  }

  const order = match ? `bm25(refs_fts, ${BM25_WEIGHTS}), r.id desc` : 'r.added desc, r.id desc';
  const from = match ? 'refs_fts join refs r on r.id = refs_fts.rowid' : 'refs r';
  const sql = `select r.card from ${from}${where.length ? ` where ${where.join(' and ')}` : ''} order by ${order}${q.limit !== undefined ? ' limit ?' : ''}`;
  if (q.limit !== undefined) args.push(Math.max(0, Math.floor(q.limit)));

  const rows = db().prepare(sql).all(...args) as { card: string }[];
  return rows.map(row => JSON.parse(row.card) as RefCard);
}

export function counts(): Counts {
  const handle = db();
  const byCategory = Object.fromEntries(CATEGORIES.map(c => [c, 0])) as Record<Category, number>;
  for (const row of handle.prepare('select category, count(*) as n from refs group by category').all() as { category: Category; n: number }[]) {
    byCategory[row.category] = row.n;
  }
  const byFamily: Record<string, number> = {};
  for (const row of handle.prepare('select family, count(*) as n from refs where family is not null group by family').all() as { family: string; n: number }[]) {
    byFamily[row.family] = row.n;
  }
  const totals = handle
    .prepare(`select count(*) as total, coalesce(sum(status = 'pending'), 0) as pending, coalesce(sum(${NEEDS_ATTENTION}), 0) as attention from refs`)
    .get() as { total: number; pending: number; attention: number };
  return { total: totals.total, byCategory, byFamily, pending: totals.pending, needsAttention: totals.attention };
}
