import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { markForReanalysis } from '../core/analysis.ts';
import { RECIPE_DIR, RecipeError, readRecipe, saveRecipe } from '../core/recipes.ts';
import { renderBrief } from '../core/brief.ts';
import { CATEGORIES } from '../core/categories.ts';
import { REPO_ROOT, authToken, paths, publicUrl } from '../core/config.ts';
import { FamilyNotFoundError, acceptFamily, listFamilies, mergeFamilies, readFamily, renameFamily } from '../core/families.ts';
import {
  RefItemNotFoundError, RefNotFoundError, addRefItem, createRef, editRef, findDuplicate, itemDir, readRef, refFiles,
  removeRefItem, renderBody, sameSource, trashRef,
} from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import { CategoryEnum } from '../core/schema.ts';
import type { Source } from '../core/schema.ts';
import { counts, searchRefs } from '../core/searchIndex.ts';
import type { SearchQuery } from '../core/searchIndex.ts';
import { makeLinker } from '../mcp/links.ts';
import { createMcpServer } from '../mcp/server.ts';
import { attachFileToRef } from '../capture/pipeline.ts';
import type { Cookie } from 'playwright';
import { cookieMatchesHost } from '../capture/browser.ts';
import type { CaptureQueue } from '../capture/pipeline.ts';
import { detectSource } from '../capture/detect.ts';
import { sha256File } from '../capture/media.ts';
import type { FramesManifest } from '../capture/media.ts';
import { SESSION_COOKIE, SESSION_MAX_AGE_S, authMiddleware, sessionValue, tokensEqual } from './auth.ts';
import type { EventHub } from './events.ts';
import { LOGIN_HTML } from './loginPage.ts';

const COOKIE_SHAPE = z
  .object({
    name: z.string(),
    value: z.string(),
    domain: z.string(),
    path: z.string(),
    expires: z.number(),
    httpOnly: z.boolean(),
    secure: z.boolean(),
    sameSite: z.enum(['Strict', 'Lax', 'None']),
    // Chromium fills this in for partitioned (CHIPS) cookies.
    partitionKey: z.string().optional(),
  })
  .strict();
const COOKIE_UPLOAD = z.object({ cookies: z.array(COOKIE_SHAPE).max(500), finalUrl: z.string().optional() }).strict();

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** A cookie is kept when its domain covers one of the ref's hosts; a bare suffix such as `.com` never does. */
function cookieAllowed(cookie: Cookie, hosts: string[]): boolean {
  const domain = cookie.domain.replace(/^\./, '').toLowerCase();
  if (!domain.includes('.') && !hosts.includes(domain)) return false;
  return hosts.some(host => host !== '' && cookieMatchesHost(cookie, host));
}

export type AppDeps = {
  queue: CaptureQueue;
  events: EventHub;
  /** Adds uploaded sign-in cookies to the capture profile. */
  importCookies: (cookies: Cookie[]) => Promise<void>;
  /** Folder holding the built web UI. Defaults to `<repo>/web/dist`; tests point it elsewhere. */
  webDir?: string;
  /** Shared secret, read per request. Defaults to `DC_TOKEN`; null turns auth off. */
  token?: () => string | null;
};

const UPLOAD_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.mp4', '.mov', '.webm']);
const STATUSES = new Set(['pending', 'analysed', 'capture_failed', 'needs_attention']);
const PING_MS = 25_000;
const WRONG_TOKEN_DELAY_MS = 1000;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const badRequest = (message: string): HTTPException => new HTTPException(400, { message });

// ---------------------------------------------------------------------------
// Request helpers
// ---------------------------------------------------------------------------

function parseId(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) throw badRequest(`"${raw}" is not a ref id`);
  return Number(raw);
}

async function jsonBody<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('Request body must be JSON');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(parsed.error.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
  }
  return parsed.data;
}

async function formBody(c: Context): Promise<Record<string, string | File>> {
  try {
    const body = await c.req.parseBody();
    return body as Record<string, string | File>;
  } catch {
    throw badRequest('Request body must be multipart/form-data');
  }
}

const text = (value: string | File | undefined): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Basename only, no leading dots or control characters, extension kept. */
function sanitiseFileName(original: string): string {
  const base = path.basename(original.replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/^\.+/, '').trim().slice(-200);
}

function uploadName(file: File): string {
  const name = sanitiseFileName(file.name);
  if (!UPLOAD_EXTENSIONS.has(path.extname(name).toLowerCase())) {
    throw new HTTPException(415, {
      message: `Unsupported file type "${path.extname(name) || name}". Use jpg, jpeg, png, webp, gif, heic, heif, mp4, mov or webm.`,
    });
  }
  return name;
}

/** Streams an uploaded file into a fresh temp folder under its sanitised name. Caller removes `dir`. */
async function stashUpload(file: File, name: string): Promise<{ dir: string; file: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-upload-'));
  const target = path.join(dir, name);
  try {
    await pipeline(Readable.fromWeb(file.stream() as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(target));
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, file: target };
}

async function moveFile(from: string, to: string): Promise<void> {
  try {
    await fs.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await fs.copyFile(from, to);
    await fs.rm(from, { force: true });
  }
}

function parseRange(start: string | undefined, end: string | undefined): { start: number; end: number } | undefined {
  if (start === undefined && end === undefined) return undefined;
  const s = start === undefined ? NaN : Number(start);
  const e = end === undefined ? NaN : Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e <= s) {
    throw badRequest('range_start and range_end must both be given, with 0 <= start < end');
  }
  return { start: s, end: e };
}

/** Core code signals a bad request with a plain Error; filesystem errors carry a `code` and stay 500s. */
async function asValidation<T>(job: () => Promise<T>): Promise<T> {
  try {
    return await job();
  } catch (error) {
    if (error instanceof Error && !(error instanceof FamilyNotFoundError) && !('code' in error)) {
      throw badRequest(error.message);
    }
    throw error;
  }
}

const isTrue = (value: string | File | undefined): boolean => ['1', 'true'].includes(text(value)?.toLowerCase() ?? '');

type IncomingSource = {
  source: Source;
  /** What a duplicate would share: the link, or the uploaded file's hash. */
  match: { url?: string; hash?: string };
  /** The uploaded file, waiting in a temp folder to be moved into the ref. */
  stash?: { file: string; name: string };
  cleanUp: () => Promise<void>;
};

/** Reads the `file` or `url` of an import (plus `page_url` and a video range) into a source. */
async function sourceFromForm(form: Record<string, string | File>): Promise<IncomingSource> {
  const file = form.file instanceof File && (form.file.size > 0 || form.file.name) ? form.file : undefined;
  const url = text(form.url);
  if (!file === !url) throw badRequest('Send either a file or a url');
  const pageUrl = text(form.page_url);
  if (pageUrl) {
    let parsedPage: URL | undefined;
    try {
      parsedPage = new URL(pageUrl);
    } catch {
      parsedPage = undefined;
    }
    if (parsedPage?.protocol !== 'http:' && parsedPage?.protocol !== 'https:') throw badRequest('page_url must be an http(s) link');
  }
  const range = parseRange(text(form.range_start), text(form.range_end));

  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw badRequest(`"${url}" is not a valid URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw badRequest('Only http and https links can be imported');
    const source: Source = { kind: 'link', platform: detectSource(url).platform, url };
    if (range) source.range = range;
    return { source, match: { url }, cleanUp: async () => undefined };
  }

  const name = uploadName(file!);
  const stash = await stashUpload(file!, name);
  const cleanUp = () => fs.rm(stash.dir, { recursive: true, force: true });
  try {
    const hash = await sha256File(stash.file);
    const source: Source = { kind: 'upload', platform: 'upload', file_name: name, hash };
    if (pageUrl) source.page_url = pageUrl;
    if (range) source.range = range;
    return { source, match: { hash }, stash: { file: stash.file, name }, cleanUp };
  } catch (error) {
    await cleanUp();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const mediaUrl = (dirName: string, ...segments: string[]): string =>
  `/media/${[dirName, ...segments].map(encodeURIComponent).join('/')}`;

async function listFiles(dir: string, exclude: (name: string) => boolean = () => false): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter(e => e.isFile() && !e.name.startsWith('.') && !exclude(e.name)).map(e => e.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function readFrames(framesDir: string): Promise<FramesManifest | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(framesDir, 'frames.json'), 'utf8')) as FramesManifest;
  } catch {
    // No manifest yet (not a video, or not captured), or one that no longer parses.
    return null;
  }
}

/** The media of item `n`, as links. Frame files in its manifest are relative to `base` inside the ref folder. */
async function itemMedia(ref: Ref, n: number) {
  const dirName = path.basename(ref.dir);
  const dir = itemDir(ref, n);
  const base = n === 1 ? [] : ['items', String(n)];
  const files = refFiles({ ...ref, dir });
  const source = await listFiles(files.source, name => name.endsWith('.info.json') || name.endsWith('.part'));
  return {
    base: base.join('/'),
    capture: (await listFiles(files.capture)).map(name => mediaUrl(dirName, ...base, 'capture', name)),
    frames: await readFrames(files.frames),
    source: source.map(name => mediaUrl(dirName, ...base, 'source', name)),
  };
}

/** The ref's recipe with links to its code files and zip, or `null`. */
async function recipeDetail(ref: Ref) {
  const recipe = await readRecipe(ref);
  if (!recipe) return null;
  const dirName = path.basename(ref.dir);
  return {
    guide: recipe.guide,
    files: recipe.files.map(file => ({ ...file, url: mediaUrl(dirName, RECIPE_DIR, 'code', ...file.path.split('/')) })),
    zip: recipe.hasZip ? mediaUrl(dirName, RECIPE_DIR, 'code.zip') : null,
  };
}

async function refDetail(ref: Ref) {
  return {
    fm: ref.fm,
    files: await itemMedia(ref, 1),
    items: await Promise.all((ref.fm.items ?? []).map(async item => ({ n: item.n, files: await itemMedia(ref, item.n) }))),
    body: renderBody(ref.fm),
    recipe: await recipeDetail(ref),
  };
}

const SAFE_IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

/**
 * Files in a ref's `recipe/` folder are shown as text or downloaded, never run: a demo's HTML or
 * SVG would otherwise run in the app with the user's session. `rel` is the resolved path inside
 * the refs folder; it's lowercased because a Mac finds `Recipe/Code/` too.
 */
function recipeHeaders(rel: string): Record<string, string> | null {
  const parts = rel.toLowerCase().split(/[/\\]+/).filter(Boolean);
  if (parts[1] !== RECIPE_DIR) return null;
  const locked = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' };
  if (parts.length === 3 && parts[2] === 'code.zip') {
    return { ...locked, 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="code.zip"' };
  }
  const ext = path.extname(parts.at(-1) ?? '');
  if (parts[2] === 'code' && SAFE_IMAGE.has(ext)) return { ...locked, 'Content-Type': CONTENT_TYPES[ext]! };
  return { ...locked, 'Content-Type': 'text/plain; charset=utf-8' };
}

/** Serves one file with ETag and HTTP Range support, so videos can seek. */
async function sendFile(
  c: Context,
  file: string,
  cacheControl = 'no-cache',
  extraHeaders: Record<string, string> = {},
): Promise<Response | null> {
  let stat;
  try {
    stat = await fs.stat(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;

  const size = stat.size;
  const etag = `"${size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = new Headers({
    'Content-Type': CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ETag: etag,
    'Last-Modified': stat.mtime.toUTCString(),
    ...extraHeaders,
  });
  if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers });

  const range = c.req.header('range');
  let start = 0;
  let end = size - 1;
  let status = 200;
  const single = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (single && (single[1] || single[2])) {
    if (single[1]) {
      start = Number(single[1]);
      end = single[2] ? Math.min(Number(single[2]), size - 1) : size - 1;
    } else {
      start = Math.max(0, size - Number(single[2]));
    }
    if (start >= size || start > end) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    status = 206;
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(size === 0 ? 0 : end - start + 1));
  if (size === 0) return new Response(null, { status, headers });
  const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
  return new Response(body, { status, headers });
}

/** `candidate` must be inside `root` (symlinks included); returns the real path or null. */
async function resolveInside(root: string, candidate: string): Promise<string | null> {
  try {
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(candidate)]);
    return real === realRoot || real.startsWith(realRoot + path.sep) ? real : null;
  } catch {
    return null;
  }
}

function decodedPath(c: Context, prefix: string): string {
  const raw = new URL(c.req.url).pathname.slice(prefix.length);
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw badRequest('Malformed path');
  }
  if (decoded.includes('..') || decoded.includes('\0')) throw badRequest('Invalid path');
  return decoded;
}

const NOT_BUILT_HTML = `<!doctype html><meta charset="utf-8"><title>Design Curation</title>
<body style="font:16px/1.5 system-ui;margin:4rem auto;max-width:32rem"><p>Web UI not built yet — run pnpm run server (it builds the UI first)</p></body>`;

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const PatchBody = z.object({
  title: z.string().trim().min(1).optional(),
  category: CategoryEnum.optional(),
  tags: z.array(z.string().trim().min(1)).optional(),
  // An empty string or null moves the ref to Unsorted.
  family: z.string().nullable().optional(),
  user_notes: z.string().optional(),
}).strict();

export function createApp(deps: AppDeps): Hono {
  const { queue, events } = deps;
  const getToken = deps.token ?? authToken;
  const app = new Hono();

  app.use('*', authMiddleware(getToken));

  app.onError((error, c) => {
    if (error instanceof RefNotFoundError || error instanceof FamilyNotFoundError) {
      return c.json({ error: error.message }, 404);
    }
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    console.error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  });

  // --- Auth ---------------------------------------------------------------------

  app.get('/healthz', c => c.json({ ok: true }));

  app.get('/login', c => c.html(LOGIN_HTML));

  app.post('/api/session', async c => {
    const { token } = await jsonBody(c, z.object({ token: z.string() }));
    const expected = getToken();
    if (expected === null) return c.json({ ok: true });
    if (!tokensEqual(token.trim(), expected)) {
      await new Promise(resolve => setTimeout(resolve, WRONG_TOKEN_DELAY_MS));
      return c.json({ error: 'Wrong token' }, 401);
    }
    setCookie(c, SESSION_COOKIE, sessionValue(expected), {
      httpOnly: true, sameSite: 'Lax', path: '/', maxAge: SESSION_MAX_AGE_S,
    });
    return c.json({ ok: true });
  });

  // --- Stats, search, detect -------------------------------------------------

  app.get('/api/stats', c => c.json(counts()));

  app.get('/api/detect', c => {
    const url = c.req.query('url');
    if (!url) throw badRequest('url is required');
    return c.json(detectSource(url));
  });

  app.get('/api/refs', c => {
    const query: SearchQuery = {};
    const category = c.req.query('category');
    if (category) {
      if (!(CATEGORIES as readonly string[]).includes(category)) throw badRequest(`Unknown category "${category}"`);
      query.category = category as SearchQuery['category'];
    }
    const status = c.req.query('status');
    if (status) {
      if (!STATUSES.has(status)) throw badRequest(`Unknown status "${status}"`);
      query.status = status as SearchQuery['status'];
    }
    const family = c.req.query('family');
    if (family) query.family = family;
    const q = c.req.query('q');
    if (q) query.query = q;
    const limit = c.req.query('limit');
    if (limit !== undefined) {
      const n = Number(limit);
      if (!Number.isInteger(n) || n < 1) throw badRequest('limit must be a whole number above 0');
      query.limit = n;
    }
    const recipe = c.req.query('recipe');
    if (recipe === '1' || recipe === 'true') query.recipe = true;
    const tags = (c.req.queries('tag') ?? []).filter(Boolean);
    if (tags.length) query.tags = tags;
    return c.json(searchRefs(query));
  });

  // --- Creating and editing refs ------------------------------------------------

  app.post('/api/refs', async c => {
    const form = await formBody(c);
    const category = text(form.category);
    if (!category || !CategoryEnum.safeParse(category).success) throw badRequest('category is required and must be a known category');
    const force = isTrue(form.force);
    const base = {
      category: CategoryEnum.parse(category),
      title: text(form.title),
      user_notes: text(form.note),
    };

    const incoming = await sourceFromForm(form);
    try {
      const existing = await findDuplicate(incoming.match);
      if (existing !== null && !force) return c.json({ duplicateOf: existing }, 409);
      const ref = await createRef({ ...base, source: incoming.source });
      if (incoming.stash) {
        try {
          await moveFile(incoming.stash.file, path.join(refFiles(ref).source, incoming.stash.name));
        } catch (error) {
          // Don't leave a ref that can never be captured.
          await trashRef(ref.fm.id).catch(() => undefined);
          throw error;
        }
      }
      queue.enqueue(ref.fm.id);
      return c.json({ id: ref.fm.id }, 201);
    } finally {
      await incoming.cleanUp();
    }
  });

  // A further design (another page, image or video) added to a ref. A link or file already in this
  // ref is refused; one held by a different ref is not, since the same page can belong to both.
  app.post('/api/refs/:id/items', async c => {
    const id = parseId(c.req.param('id'));
    const ref = await readRef(id);
    const form = await formBody(c);
    const incoming = await sourceFromForm(form);
    try {
      const parts = [ref.fm.source, ...(ref.fm.items ?? []).map(item => item.source)];
      if (parts.some(source => sameSource(source, incoming.match))) return c.json({ duplicateOf: id }, 409);
      const stash = incoming.stash;
      const { item } = await addRefItem(
        id,
        { source: incoming.source, note: text(form.note) },
        stash && (sourceDir => moveFile(stash.file, path.join(sourceDir, stash.name))),
      );
      queue.emit('changed', id);
      queue.enqueue(id);
      return c.json({ id, n: item.n }, 201);
    } finally {
      await incoming.cleanUp();
    }
  });

  app.delete('/api/refs/:id/items/:n', async c => {
    const id = parseId(c.req.param('id'));
    const n = Number(c.req.param('n'));
    if (!Number.isInteger(n) || n < 2) throw badRequest('n must be the number of an added item (2 or more)');
    try {
      await removeRefItem(id, n);
    } catch (error) {
      if (error instanceof RefItemNotFoundError) throw new HTTPException(404, { message: error.message });
      throw error;
    }
    queue.emit('changed', id);
    return c.json({ ok: true });
  });

  app.get('/api/refs/:id', async c => c.json(await refDetail(await readRef(parseId(c.req.param('id'))))));

  app.patch('/api/refs/:id', async c => {
    const id = parseId(c.req.param('id'));
    const patch = await jsonBody(c, PatchBody);
    if (!Object.values(patch).some(v => v !== undefined)) throw badRequest('Nothing to change');
    const family = patch.family?.trim() || null;
    if (family) await readFamily(family).catch(error => {
      if (error instanceof FamilyNotFoundError) throw badRequest(`Unknown family "${family}"`);
      throw error;
    });
    const ref = await editRef(id, { ...patch, ...(patch.family !== undefined && { family }) }, { lock: true });
    return c.json({ fm: ref.fm });
  });

  app.delete('/api/refs/:id', async c => {
    await trashRef(parseId(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.post('/api/refs/:id/reanalyse', async c => {
    await markForReanalysis(parseId(c.req.param('id')));
    return c.json({ ok: true });
  });

  app.post('/api/refs/:id/retry', async c => {
    const ref = await readRef(parseId(c.req.param('id')));
    queue.retry(ref.fm.id);
    return c.json({ ok: true }, 202);
  });

  app.post('/api/refs/:id/attach', async c => {
    const id = parseId(c.req.param('id'));
    await readRef(id);
    const file = (await formBody(c)).file;
    if (!(file instanceof File)) throw badRequest('file is required');
    const stash = await stashUpload(file, uploadName(file));
    try {
      await attachFileToRef(id, stash.file, queue);
    } finally {
      await fs.rm(stash.dir, { recursive: true, force: true });
    }
    return c.json({ ok: true });
  });

  app.post('/api/refs/:id/cookies', async c => {
    const ref = await readRef(parseId(c.req.param('id')));
    const urls = [ref.fm.source, ...(ref.fm.items ?? []).map(item => item.source)].flatMap(s => (s.url ? [s.url] : []));
    if (!urls.length) throw badRequest('This ref has no link to sign in to');
    const body = await jsonBody(c, COOKIE_UPLOAD);
    const hosts = urls.map(hostOf);
    if (body.finalUrl !== undefined) {
      const finalHost = hostOf(body.finalUrl);
      if (!finalHost) throw badRequest('finalUrl is not a valid URL');
      hosts.push(finalHost);
    }
    const kept = body.cookies.filter(cookie => cookieAllowed(cookie, hosts));
    // Cookies swept up from other sites (a "sign in with Google" step, say) are dropped, not fatal.
    if (kept.length > 0) await deps.importCookies(kept);
    queue.retry(ref.fm.id);
    return c.json({ ok: true, imported: kept.length, dropped: body.cookies.length - kept.length });
  });

  app.post('/api/refs/:id/recipe', async c => {
    const id = parseId(c.req.param('id'));
    await readRef(id);
    const body = await formBody(c);
    const guide = typeof body.guide === 'string' ? body.guide : '';
    let meta: unknown;
    try {
      meta = JSON.parse(typeof body.meta === 'string' ? body.meta : '');
    } catch {
      throw badRequest('meta must be JSON');
    }
    if (body.code !== undefined && !(body.code instanceof File)) throw badRequest('code must be a zip file');
    const codeZip = body.code instanceof File ? new Uint8Array(await body.code.arrayBuffer()) : undefined;
    try {
      await saveRecipe(id, { guide, meta, codeZip });
    } catch (error) {
      if (error instanceof RecipeError) throw badRequest(error.message);
      throw error;
    }
    queue.emit('changed', id);
    return c.json({ ok: true });
  });

  app.get('/api/refs/:id/brief', async c => {
    const ref = await readRef(parseId(c.req.param('id')));
    const format = c.req.query('format') ?? 'brief';
    if (format !== 'brief' && format !== 'style-guide') throw badRequest('format must be brief or style-guide');
    if (format === 'style-guide' && ref.fm.category !== 'motion') throw badRequest('style-guide format is for Motion Graphics refs');
    return c.json({ markdown: renderBrief([ref], format) });
  });

  // --- Families -----------------------------------------------------------------

  app.get('/api/families', async c => c.json(await listFamilies()));

  app.get('/api/families/:slug', async c => {
    const slug = c.req.param('slug');
    const family = await readFamily(slug);
    const members = (await listFamilies()).find(f => f.slug === slug)?.members ?? [];
    return c.json({ ...family, members });
  });

  app.post('/api/families/:slug/accept', async c => c.json(await acceptFamily(c.req.param('slug'))));

  app.post('/api/families/:slug/rename', async c => {
    const { name } = await jsonBody(c, z.object({ name: z.string().trim().min(1) }));
    return c.json(await asValidation(() => renameFamily(c.req.param('slug'), name)));
  });

  app.post('/api/families/:slug/merge', async c => {
    const { into } = await jsonBody(c, z.object({ into: z.string().min(1) }));
    await asValidation(() => mergeFamilies(c.req.param('slug'), into));
    return c.json({ ok: true });
  });

  // --- Live events --------------------------------------------------------------

  app.get('/api/events', c => {
    // A reverse proxy (nginx) would otherwise hold events in its buffer.
    c.header('X-Accel-Buffering', 'no');
    return streamSSE(c, async stream => {
      const unsubscribe = events.subscribe(evt => {
        stream.writeSSE({ event: evt.type, data: JSON.stringify(evt) }).catch(() => undefined);
      });
      const ping = setInterval(() => {
        stream.write(': ping\n\n').catch(() => undefined);
      }, PING_MS);
      const closed = new Promise<void>(resolve => stream.onAbort(resolve));
      try {
        await stream.write(': connected\n\n');
        await closed;
      } finally {
        clearInterval(ping);
        unsubscribe();
      }
    });
  });

  // --- Media --------------------------------------------------------------------

  app.get('/media/*', async c => {
    const rel = decodedPath(c, '/media/');
    const root = paths().refs;
    const candidate = path.resolve(root, rel.replace(/^[/\\]+/, ''));
    if (candidate !== root && !candidate.startsWith(root + path.sep)) throw badRequest('Invalid path');
    const real = await resolveInside(root, candidate);
    if (!real) return c.json({ error: 'Not found' }, 404);
    const realRoot = await fs.realpath(root);
    const headers = recipeHeaders(path.relative(realRoot, real)) ?? recipeHeaders(path.relative(root, candidate)) ?? {};
    const response = await sendFile(c, real, 'no-cache', headers);
    return response ?? c.json({ error: 'Not found' }, 404);
  });

  // --- Web UI -------------------------------------------------------------------

  // --- MCP over HTTP ------------------------------------------------------------
  // Stateless: a fresh server and transport per request. Auth already ran in the middleware above.
  // Only POST is served: a GET would open an SSE stream that nothing writes to and that holds the server open.
  app.on(['GET', 'DELETE'], '/mcp', c => c.json(
    { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null },
    405,
    { Allow: 'POST' },
  ));
  app.all('/mcp', async c => {
    const server = createMcpServer({ link: makeLinker(publicUrl() ?? new URL(c.req.url).origin, getToken()) });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    try {
      await server.connect(transport);
      // In JSON mode the response is complete once this resolves, so nothing outlives the request.
      return await transport.handleRequest(c.req.raw);
    } finally {
      await transport.close().catch(() => {});
      await server.close().catch(() => {});
    }
  });

  app.all('/api/*', c => c.json({ error: 'Not found' }, 404));

  app.get('*', async c => {
    const root = deps.webDir ?? path.join(REPO_ROOT, 'web', 'dist');
    const index = path.join(root, 'index.html');
    try {
      await fs.access(index);
    } catch {
      return c.html(NOT_BUILT_HTML, 503);
    }
    const rel = decodedPath(c, '/');
    const candidate = path.resolve(root, rel);
    if (candidate.startsWith(root + path.sep)) {
      const real = await resolveInside(root, candidate);
      const immutable = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : undefined;
      const hit = real ? await sendFile(c, real, immutable) : null;
      if (hit) return hit;
    }
    // A missing asset is a real 404; anything else is a client-side route.
    if (path.extname(rel)) return c.json({ error: 'Not found' }, 404);
    return (await sendFile(c, index)) ?? c.html(NOT_BUILT_HTML, 503);
  });

  return app;
}
