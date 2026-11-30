import type { Category } from '../../../src/core/categories.ts';
import { isLocalServer } from './settings.ts';
import type { Settings } from './settings.ts';

/** The fields every save sends, whatever it carries. */
export type SaveFields = { category: Category; note?: string; title?: string; force?: boolean; pageUrl?: string };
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
    xhr.open('POST', `${s.server}/api/refs`);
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
