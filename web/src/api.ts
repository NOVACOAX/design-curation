// Typed client for the local library server (src/server/app.ts).
import { useEffect, useRef } from 'react';
import type { Category } from '../../src/core/categories.ts';
import type { FamilyWithMembers } from '../../src/core/families.ts';
import type { FramesManifest } from '../../src/capture/media.ts';
import type { DetectedSource } from '../../src/capture/detect.ts';
import type { Family, FontEntry, PaletteEntry, RefFrontMatter, RefItem } from '../../src/core/schema.ts';
import type { Counts, RefCard, SearchQuery } from '../../src/core/searchIndex.ts';

export type { Category, Counts, DetectedSource, Family, FamilyWithMembers, FontEntry, FramesManifest, PaletteEntry, RefCard, RefFrontMatter, RefItem, SearchQuery };

/**
 * One item's media, as links. `base` is the item's folder inside the ref folder (`''` for the first,
 * `items/2` for the next…); the frame files in `frames` are relative to it.
 */
export type ItemFiles = { base: string; capture: string[]; frames: FramesManifest | null; source: string[] };

export type RefDetail = {
  fm: RefFrontMatter;
  /** The first item's media. */
  files: ItemFiles;
  /** The media of each further item, in the order of `fm.items`. */
  items: { n: number; files: ItemFiles }[];
  body: string;
  /** The ref's recipe, with links to each code file and the zip; null when it has none. */
  recipe?: RefRecipe | null;
};

export type RefRecipe = {
  guide: string;
  files: { path: string; bytes: number; url: string }[];
  zip: string | null;
};

export type NewRef = {
  category: Category;
  file?: File;
  url?: string;
  title?: string;
  note?: string;
  range?: { start: number; end: number };
  /** Save even if the same file or link is already in the library. */
  force?: boolean;
};

export type CreateResult = { created: true; id: number } | { created: false; duplicateOf: number };

export type RefPatch = {
  title?: string;
  category?: Category;
  tags?: string[];
  /** null or '' moves the ref to Unsorted. */
  family?: string | null;
  user_notes?: string;
};

/** A request the server answered with an error status. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** What to tell the user when a call failed: the server's reason, or that it couldn't be reached. */
export const messageFor = (error: unknown): string =>
  error instanceof ApiError ? error.message : "Couldn't reach the library server.";

/** Leaving the app. An object so tests can watch it: jsdom's `location.assign` can't be spied on. */
export const navigation = {
  toLogin: (): void => window.location.assign('/login'),
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  // The session cookie is missing or stale (the token changed): sign in again.
  if (res.status === 401) navigation.toLogin();
  const body = await res.json().catch(() => null) as unknown;
  if (!res.ok) {
    const message = (body as { error?: string } | null)?.error ?? `${res.status} ${res.statusText}`;
    throw new ApiError(res.status, message);
  }
  return body as T;
}

const sendJson = <T>(method: string, path: string, body?: unknown): Promise<T> =>
  request<T>(path, {
    method,
    ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });

const refPath = (id: number, action = ''): string => `/api/refs/${id}${action && `/${action}`}`;
const familyPath = (slug: string, action = ''): string => `/api/families/${encodeURIComponent(slug)}${action && `/${action}`}`;

// --- Library ------------------------------------------------------------------

export const getStats = (): Promise<Counts> => request('/api/stats');

export function listRefs(query: SearchQuery = {}): Promise<RefCard[]> {
  const params = new URLSearchParams();
  if (query.query) params.set('q', query.query);
  if (query.category) params.set('category', query.category);
  if (query.family) params.set('family', query.family);
  if (query.status) params.set('status', query.status);
  for (const tag of query.tags ?? []) params.append('tag', tag);
  const qs = params.toString();
  return request(`/api/refs${qs ? `?${qs}` : ''}`);
}

export const detectSource = (url: string): Promise<DetectedSource> =>
  request(`/api/detect?url=${encodeURIComponent(url)}`);

// --- Refs ---------------------------------------------------------------------

export async function createRef(input: NewRef): Promise<CreateResult> {
  const form = new FormData();
  form.set('category', input.category);
  if (input.file) form.set('file', input.file);
  if (input.url) form.set('url', input.url);
  if (input.title) form.set('title', input.title);
  if (input.note) form.set('note', input.note);
  if (input.range) {
    form.set('range_start', String(input.range.start));
    form.set('range_end', String(input.range.end));
  }
  if (input.force) form.set('force', '1');
  const res = await fetch('/api/refs', { method: 'POST', body: form });
  if (res.status === 401) navigation.toLogin();
  const body = await res.json().catch(() => null) as { id?: number; duplicateOf?: number; error?: string } | null;
  if (res.status === 409 && typeof body?.duplicateOf === 'number') return { created: false, duplicateOf: body.duplicateOf };
  if (!res.ok || typeof body?.id !== 'number') throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
  return { created: true, id: body.id };
}

/** A further design for an existing ref: a link or a file, with an optional note. */
export type NewItem = { file?: File; url?: string; note?: string };
export type AddItemResult = { added: true; n: number } | { added: false };

/** Adds an item to ref `id`. `added: false` when the same link or file is already in that ref. */
export async function addRefItem(id: number, input: NewItem): Promise<AddItemResult> {
  const form = new FormData();
  if (input.file) form.set('file', input.file);
  if (input.url) form.set('url', input.url);
  if (input.note) form.set('note', input.note);
  const res = await fetch(refPath(id, 'items'), { method: 'POST', body: form });
  if (res.status === 401) navigation.toLogin();
  const body = await res.json().catch(() => null) as { n?: number; duplicateOf?: number; error?: string } | null;
  if (res.status === 409 && typeof body?.duplicateOf === 'number') return { added: false };
  if (!res.ok || typeof body?.n !== 'number') throw new ApiError(res.status, body?.error ?? `${res.status} ${res.statusText}`);
  return { added: true, n: body.n };
}

export const removeRefItem = (id: number, n: number): Promise<{ ok: true }> => sendJson('DELETE', refPath(id, `items/${n}`));

export const getRef = (id: number): Promise<RefDetail> => request(refPath(id));
export const updateRef = (id: number, patch: RefPatch): Promise<{ fm: RefFrontMatter }> => sendJson('PATCH', refPath(id), patch);
export const trashRef = (id: number): Promise<{ ok: true }> => sendJson('DELETE', refPath(id));
export const reanalyseRef = (id: number): Promise<{ ok: true }> => sendJson('POST', refPath(id, 'reanalyse'));
export const retryCapture = (id: number): Promise<{ ok: true }> => sendJson('POST', refPath(id, 'retry'));

export function attachFile(id: number, file: File): Promise<{ ok: true }> {
  const form = new FormData();
  form.set('file', file);
  return request(refPath(id, 'attach'), { method: 'POST', body: form });
}

export async function getBrief(id: number, format: 'brief' | 'style-guide' = 'brief'): Promise<string> {
  const { markdown } = await request<{ markdown: string }>(`${refPath(id, 'brief')}?format=${format}`);
  return markdown;
}

// --- Families -----------------------------------------------------------------

export const listFamilies = (): Promise<FamilyWithMembers[]> => request('/api/families');
export const getFamily = (slug: string): Promise<FamilyWithMembers> => request(familyPath(slug));
export const acceptFamily = (slug: string): Promise<Family> => sendJson('POST', familyPath(slug, 'accept'));
export const renameFamily = (slug: string, name: string): Promise<Family> => sendJson('POST', familyPath(slug, 'rename'), { name });
export const mergeFamilies = (slug: string, into: string): Promise<{ ok: true }> => sendJson('POST', familyPath(slug, 'merge'), { into });

// --- Media --------------------------------------------------------------------

/** A file inside a ref's folder, named relative to it as frames.json does (`frames/sparse_001.jpg`). */
export function refFileUrl(fm: Pick<RefFrontMatter, 'id' | 'slug'>, file: string): string {
  const dir = `${String(fm.id).padStart(4, '0')}-${fm.slug}`;
  return `/media/${[dir, ...file.split('/')].map(encodeURIComponent).join('/')}`;
}

/**
 * `RefCard.thumb` and `RefCard.preview` are relative to the library root (`refs/<dir>/thumb.webp`);
 * /media serves the refs folder.
 */
export function thumbUrl(file: string): string {
  return `/media/${file.replace(/^refs\//, '').split('/').map(encodeURIComponent).join('/')}`;
}

// --- Live updates -------------------------------------------------------------

export type LibraryEvent =
  | { type: 'ref'; id?: number }
  | { type: 'family' }
  | { type: 'counts' }
  /** The event stream dropped (false) or came back (true). Anything may have changed meanwhile. */
  | { type: 'connection'; connected: boolean };

const RECONNECT_MS = 3000;
/** Events arrive in bursts (one capture writes several times): wait for a quiet moment. */
const EVENT_SETTLE_MS = 150;

// One EventSource serves every subscriber: the shell and the open page both listen, and
// browsers allow only six connections per host over HTTP/1.1.
const subscribers = new Set<(event: LibraryEvent) => void>();
let closeStream: (() => void) | null = null;

function openStream(): () => void {
  let source: EventSource | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let dropped = false;
  let stopped = false;
  const emit = (event: LibraryEvent) => {
    for (const subscriber of [...subscribers]) subscriber(event);
  };

  const connect = () => {
    source = new EventSource('/api/events');
    source.onopen = () => {
      if (dropped) emit({ type: 'connection', connected: true });
      dropped = false;
    };
    source.onerror = () => {
      if (!dropped) emit({ type: 'connection', connected: false });
      dropped = true;
      // EventSource retries by itself unless the server refused the stream; then start over.
      if (source?.readyState === EventSource.CLOSED && !stopped) {
        source.close();
        retry = setTimeout(connect, RECONNECT_MS);
      }
    };
    for (const type of ['ref', 'family', 'counts'] as const) {
      source.addEventListener(type, message => {
        let id: number | undefined;
        try {
          id = (JSON.parse((message as MessageEvent<string>).data) as { id?: number }).id;
        } catch {
          // A malformed payload still means "something changed".
        }
        emit(type === 'ref' ? { type, id } : { type });
      });
    }
  };

  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    source?.close();
  };
}

/** Subscribes to /api/events while mounted, reconnecting after the server goes away. */
export function useLibraryEvents(onEvent: (event: LibraryEvent) => void): void {
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  });

  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    const subscriber = (event: LibraryEvent) => handler.current(event);
    subscribers.add(subscriber);
    closeStream ??= openStream();
    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0) {
        closeStream?.();
        closeStream = null;
      }
    };
  }, []);
}

/**
 * Calls `refetch` once things settle after any event `matches` accepts, for pages that
 * show server data. Pending refetches are dropped on unmount.
 */
export function useRefetchOnEvents(matches: (event: LibraryEvent) => boolean, refetch: () => void): void {
  const latest = useRef({ matches, refetch });
  useEffect(() => {
    latest.current = { matches, refetch };
  });
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLibraryEvents(event => {
    if (!latest.current.matches(event)) return;
    clearTimeout(settle.current);
    settle.current = setTimeout(() => latest.current.refetch(), EVENT_SETTLE_MS);
  });
  useEffect(() => () => clearTimeout(settle.current), []);
}
