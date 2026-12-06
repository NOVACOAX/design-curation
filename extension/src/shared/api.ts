import type { Category } from '../../../src/core/categories.ts';
import { isLocalServer } from './settings.ts';
import type { Settings } from './settings.ts';

/**
 * The fields every save sends, whatever it carries. With `into`, the save is added to that ref as a
 * further item (another page of a site, say) instead of making a new ref.
 */
export type SaveFields = { category: Category; note?: string; title?: string; force?: boolean; pageUrl?: string; into?: number };
export type SavePayload = SaveFields & ({ url: string } | { file: Blob; fileName: string });

export type SaveResult =
  | { kind: 'saved'; id: number }
  | { kind: 'duplicate'; id: number }
  | { kind: 'error'; message: string; retryable: boolean };

export const MAX_FILE_BYTES = 500 * 1024 * 1024;
const WRONG_TOKEN = 'Wrong token. Check the extension settings.';

const unreachable = (s: Settings) =>
  (isLocalServer(s.server)
    ? "The library isn't running. Open the Design Curation app, then try again."
    : `Can't reach the server at ${s.server}`);

/** The library on this computer runs without a token, so none is sent. */
const authHeaders = (s: Settings): Record<string, string> => (s.token ? { Authorization: `Bearer ${s.token}` } : {});

/** The web app's page for a ref. */
export function refUrl(s: Settings, id: number): string {
  return `${s.server}/ref/${id}`;
}

/** A ref to offer as a place to add a save to. */
export type RecentRef = { id: number; title: string };

/**
 * The refs matching `query` (title, tags, notes, links…), or the newest when it's empty. Deleted refs are never
 * among them: the server lists only what's in the library. Empty when the server can't be reached.
 */
export async function findRefs(s: Settings, query = '', limit = 6, fetcher: typeof fetch = fetch): Promise<RecentRef[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (query.trim()) params.set('q', query.trim());
  try {
    const res = await fetcher(`${s.server}/api/refs?${params}`, { headers: authHeaders(s) });
    if (!res.ok) return [];
    const cards: unknown = await res.json();
    if (!Array.isArray(cards)) return [];
    return cards.flatMap(card => {
      const { id, title } = (card ?? {}) as { id?: unknown; title?: unknown };
      return typeof id === 'number' && typeof title === 'string' ? [{ id, title }] : [];
    }).slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Ref `id` as it is now: null when the library no longer has it (it was deleted), undefined when the server
 * couldn't say (unreachable), so the caller can keep what it had.
 */
export async function lookupRef(s: Settings, id: number, fetcher: typeof fetch = fetch): Promise<RecentRef | null | undefined> {
  try {
    const res = await fetcher(`${s.server}/api/refs/${id}`, { headers: authHeaders(s) });
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    const body = (await res.json()) as { fm?: { id?: unknown; title?: unknown } };
    return typeof body.fm?.title === 'string' ? { id, title: body.fm.title } : undefined;
  } catch {
    return undefined;
  }
}

/** Checks the address and token by reading the library's counts. */
export async function checkConnection(s: Settings): Promise<{ ok: true; total: number } | { ok: false; message: string }> {
  let res: Response;
  try {
    res = await fetch(`${s.server}/api/stats`, { headers: authHeaders(s) });
  } catch {
    return { ok: false, message: unreachable(s) };
  }
  const body = parseJson(await res.text().catch(() => ''));
  if (res.ok && typeof body.total === 'number') return { ok: true, total: body.total };
  if (res.status === 401) return { ok: false, message: WRONG_TOKEN };
  return { ok: false, message: serverMessage(res.status, body) };
}

/**
 * Posts a ref to the server. Uses XHR rather than fetch so a large file reports upload progress.
 * Never rejects: every outcome is a SaveResult.
 */
export function uploadRef(
  s: Settings,
  p: SavePayload,
  opts: { onProgress?: (fraction: number) => void; xhr?: () => XMLHttpRequest } = {},
): Promise<SaveResult> {
  if ('file' in p && p.file.size > MAX_FILE_BYTES) {
    return Promise.resolve({ kind: 'error', message: 'This file is over 500 MB, too big to save.', retryable: false });
  }

  const form = new FormData();
  form.append('category', p.category);
  if (p.note) form.append('note', p.note);
  if (p.title) form.append('title', p.title);
  if ('file' in p) {
    form.append('file', p.file, p.fileName);
    if (p.pageUrl) form.append('page_url', p.pageUrl);
  } else {
    form.append('url', p.url);
  }
  if (p.force) form.append('force', '1');

  return new Promise(resolve => {
    const xhr = opts.xhr ? opts.xhr() : new XMLHttpRequest();
    xhr.open('POST', p.into === undefined ? `${s.server}/api/refs` : `${s.server}/api/refs/${p.into}/items`);
    for (const [name, value] of Object.entries(authHeaders(s))) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) opts.onProgress?.(event.loaded / event.total);
    };
    xhr.onload = () => resolve(resultFor(xhr.status, parseJson(xhr.responseText)));
    xhr.onerror = xhr.ontimeout = () => resolve({ kind: 'error', message: unreachable(s), retryable: true });
    xhr.onabort = () => resolve({ kind: 'error', message: 'The upload was cancelled.', retryable: true });
    xhr.send(form);
  });
}

function resultFor(status: number, body: Record<string, unknown>): SaveResult {
  if (status === 201 && typeof body.id === 'number') return { kind: 'saved', id: body.id };
  if (status === 409 && typeof body.duplicateOf === 'number') return { kind: 'duplicate', id: body.duplicateOf };
  if (status === 401) return { kind: 'error', message: WRONG_TOKEN, retryable: false };
  // A 4xx means the request itself is wrong, so sending it again won't help.
  return { kind: 'error', message: serverMessage(status, body), retryable: status < 400 || status >= 500 };
}

function serverMessage(status: number, body: Record<string, unknown>): string {
  return typeof body.error === 'string' && body.error ? body.error : `The server answered ${status}.`;
}

function parseJson(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
