import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkConnection, findRefs, lookupRef, refUrl, uploadRef } from '../../extension/src/shared/api.ts';
import { SAME_VISIT_MS, defaultTarget, withSave } from '../../extension/src/shared/recentSaves.ts';
import type { SavePayload } from '../../extension/src/shared/api.ts';
import { getSettings, isLocalServer, saveSettings } from '../../extension/src/shared/settings.ts';
import type { Settings } from '../../extension/src/shared/settings.ts';

const settings: Settings = { server: 'http://design.home', token: 'secret' };

/** Stands in for XMLHttpRequest: records what was sent and lets a test answer it. */
class FakeXhr {
  method = '';
  url = '';
  headers: Record<string, string> = {};
  body: unknown = undefined;
  sent = false;
  status = 0;
  responseText = '';
  upload: { onprogress: ((event: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  send(body: unknown) {
    this.body = body;
    this.sent = true;
  }

  respond(status: number, body: unknown) {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }
}

/** Starts an upload with a fake XHR; returns the fake, the form it sent and the pending result. */
function start(payload: SavePayload, onProgress?: (fraction: number) => void) {
  const xhr = new FakeXhr();
  const result = uploadRef(settings, payload, { onProgress, xhr: () => xhr as unknown as XMLHttpRequest });
  return { xhr, form: xhr.body as FormData, result };
}

const png = () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });

describe('uploadRef', () => {
  test('builds multipart with category, note, title, page_url, file name', async () => {
    const { xhr, form, result } = start({
      category: 'graphic',
      note: 'nice grid',
      title: 'Poster',
      pageUrl: 'https://site.test/work',
      file: png(),
      fileName: 'poster.png',
    });
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('http://design.home/api/refs');
    expect(xhr.headers.Authorization).toBe('Bearer secret');
    expect(form.get('category')).toBe('graphic');
    expect(form.get('note')).toBe('nice grid');
    expect(form.get('title')).toBe('Poster');
    expect(form.get('page_url')).toBe('https://site.test/work');
    expect((form.get('file') as File).name).toBe('poster.png');
    expect(form.has('url')).toBe(false);
    expect(form.has('force')).toBe(false);
    xhr.respond(201, { id: 3 });
    await result;
  });

  test('a link sends url and no page_url; force sends force=1', async () => {
    const { xhr, form, result } = start({
      category: 'web',
      url: 'https://example.com/',
      pageUrl: 'https://other.test/',
      force: true,
    });
    expect(form.get('url')).toBe('https://example.com/');
    expect(form.has('page_url')).toBe(false);
    expect(form.has('file')).toBe(false);
    expect(form.has('note')).toBe(false);
    expect(form.get('force')).toBe('1');
    xhr.respond(201, { id: 4 });
    await result;
  });

  test('201 → saved', async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(201, { id: 12 });
    expect(await result).toEqual({ kind: 'saved', id: 12 });
  });

  test('409 { duplicateOf: 7 } → duplicate 7', async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(409, { duplicateOf: 7 });
    expect(await result).toEqual({ kind: 'duplicate', id: 7 });
  });

  test('401 → wrong token, not retryable', async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(401, { error: 'Wrong token' });
    expect(await result).toEqual({ kind: 'error', message: 'Wrong token. Check the extension settings.', retryable: false });
  });

  test("500 { error: 'boom' } → the server's message, retryable", async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(500, { error: 'boom' });
    expect(await result).toEqual({ kind: 'error', message: 'boom', retryable: true });
  });

  test('400 → the server message, not retryable', async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(400, { error: 'Send either a file or a url' });
    expect(await result).toEqual({ kind: 'error', message: 'Send either a file or a url', retryable: false });
  });

  test('a 5xx with no JSON body still gives a message', async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.respond(502, '<html>Bad Gateway</html>');
    expect(await result).toEqual({ kind: 'error', message: 'The server answered 502.', retryable: true });
  });

  test("network error → can't reach the server, retryable", async () => {
    const { xhr, result } = start({ category: 'web', url: 'https://example.com/' });
    xhr.onerror?.();
    expect(await result).toEqual({ kind: 'error', message: "Can't reach the server at http://design.home", retryable: true });
  });

  test('reports upload progress as a fraction', async () => {
    const seen: number[] = [];
    const { xhr, result } = start({ category: 'graphic', file: png(), fileName: 'a.png' }, f => seen.push(f));
    xhr.progress(25, 100);
    xhr.progress(100, 100);
    xhr.respond(201, { id: 1 });
    await result;
    expect(seen).toEqual([0.25, 1]);
  });

  test('a file over 500 MB → error without sending', async () => {
    const make = vi.fn(() => new FakeXhr() as unknown as XMLHttpRequest);
    const big = { size: 500 * 1024 * 1024 + 1, type: 'video/webm' } as Blob;
    const result = await uploadRef(settings, { category: 'videography', file: big, fileName: 'big.webm' }, { xhr: make });
    expect(result).toMatchObject({ kind: 'error', retryable: false });
    expect(make).not.toHaveBeenCalled();
  });
});

describe('checkConnection', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('reads total from /api/stats with the token', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ total: 42 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await checkConnection(settings)).toEqual({ ok: true, total: 42 });
    expect(fetchMock).toHaveBeenCalledWith('http://design.home/api/stats', { headers: { Authorization: 'Bearer secret' } });
  });

  test('401 → wrong token', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Wrong token' }), { status: 401 }));
    expect(await checkConnection(settings)).toEqual({ ok: false, message: 'Wrong token. Check the extension settings.' });
  });

  test("a network failure → can't reach the server", async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await checkConnection(settings)).toEqual({ ok: false, message: "Can't reach the server at http://design.home" });
  });

  test('the library on this computer: no token is sent, and a stopped library says to open the app', async () => {
    const local: Settings = { server: 'http://127.0.0.1:4637', token: '' };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ total: 3 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await checkConnection(local)).toEqual({ ok: true, total: 3 });
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:4637/api/stats', { headers: {} });

    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await checkConnection(local)).toEqual({
      ok: false, message: "The library isn't running. Open the Design Curation app, then try again.",
    });
  });
});

test('uploadRef sends no Authorization header to the library on this computer', async () => {
  const xhr = new FakeXhr();
  const result = uploadRef({ server: 'http://127.0.0.1:4637', token: '' }, { category: 'web', url: 'https://example.com' }, {
    xhr: () => xhr as unknown as XMLHttpRequest,
  });
  expect(xhr.headers).toEqual({});
  xhr.respond(201, { id: 9 });
  expect(await result).toEqual({ kind: 'saved', id: 9 });
});

test('refUrl points at the web app’s ref page', () => {
  expect(refUrl(settings, 7)).toBe('http://design.home/ref/7');
});

describe('settings', () => {
  let store: Record<string, unknown>;

  beforeEach(() => {
    store = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: async (keys: string[]) => Object.fromEntries(keys.filter(k => k in store).map(k => [k, store[k]])),
          set: async (items: Record<string, unknown>) => {
            Object.assign(store, items);
          },
        },
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  test('getSettings is null until both are saved', async () => {
    expect(await getSettings()).toBeNull();
    await saveSettings({ server: 'http://design.home', token: 'secret' });
    expect(await getSettings()).toEqual({ server: 'http://design.home', token: 'secret' });
  });

  test('saveSettings rejects a non-http server', async () => {
    await expect(saveSettings({ server: 'ftp://design.home', token: 'secret' })).rejects.toThrow(/http/);
    await expect(saveSettings({ server: 'design.home', token: 'secret' })).rejects.toThrow(/http/);
    expect(store).toEqual({});
  });

  test('saveSettings strips a trailing slash and spaces', async () => {
    await saveSettings({ server: '  http://192.168.1.50:4637/  ', token: ' secret ' });
    expect(await getSettings()).toEqual({ server: 'http://192.168.1.50:4637', token: 'secret' });
  });

  test('saveSettings rejects an empty token', async () => {
    await expect(saveSettings({ server: 'http://design.home', token: '  ' })).rejects.toThrow(/token/i);
  });

  test('the library on this computer needs no token', async () => {
    await saveSettings({ server: 'http://127.0.0.1:4637/', token: '' });
    expect(await getSettings()).toEqual({ server: 'http://127.0.0.1:4637', token: '' });
    expect(isLocalServer('http://localhost:4637')).toBe(true);
    expect(isLocalServer('http://[::1]:4637')).toBe(true);
    expect(isLocalServer('http://192.168.1.50:4637')).toBe(false);
    expect(isLocalServer('not a url')).toBe(false);
  });

  test('a home server saved without a token still counts as not set up', async () => {
    store = { server: 'http://design.home', token: '' };
    expect(await getSettings()).toBeNull();
  });
});

describe('saving into an existing ref', () => {
  test('uploadRef with `into` posts to that ref\'s items and reads its answer', async () => {
    const { xhr, form, result } = start({ category: 'web', url: 'https://site.test/pricing', note: 'tiers', into: 12 });
    expect(xhr.url).toBe('http://design.home/api/refs/12/items');
    expect(form.get('url')).toBe('https://site.test/pricing');
    expect(form.get('note')).toBe('tiers');
    xhr.respond(201, { id: 12, n: 3 });
    expect(await result).toEqual({ kind: 'saved', id: 12 });
  });

  test('findRefs searches the library (the newest refs for no query), and gives none when the server is down', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify([{ id: 9, title: 'Site', slug: 'site' }, { nope: 1 }, { id: 4, title: 'B' }])));
    expect(await findRefs(settings, '', 1, fetcher as unknown as typeof fetch)).toEqual([{ id: 9, title: 'Site' }]);
    expect(fetcher).toHaveBeenCalledWith('http://design.home/api/refs?limit=1', { headers: { Authorization: 'Bearer secret' } });
    await findRefs(settings, ' swiss grid ', 6, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenLastCalledWith('http://design.home/api/refs?limit=6&q=swiss+grid', { headers: { Authorization: 'Bearer secret' } });
    const down = vi.fn(async () => { throw new TypeError('offline'); });
    expect(await findRefs(settings, '', 3, down as unknown as typeof fetch)).toEqual([]);
  });

  test('lookupRef tells a deleted ref (null) from a server that couldn\'t say (undefined)', async () => {
    const found = vi.fn(async () => new Response(JSON.stringify({ fm: { id: 7, title: 'Site home' } })));
    expect(await lookupRef(settings, 7, found as unknown as typeof fetch)).toEqual({ id: 7, title: 'Site home' });
    expect(found).toHaveBeenCalledWith('http://design.home/api/refs/7', { headers: { Authorization: 'Bearer secret' } });
    const gone = vi.fn(async () => new Response('{"error":"not found"}', { status: 404 }));
    expect(await lookupRef(settings, 51, gone as unknown as typeof fetch)).toBeNull();
    const broken = vi.fn(async () => new Response('', { status: 502 }));
    expect(await lookupRef(settings, 7, broken as unknown as typeof fetch)).toBeUndefined();
    const down = vi.fn(async () => { throw new TypeError('offline'); });
    expect(await lookupRef(settings, 7, down as unknown as typeof fetch)).toBeUndefined();
  });
});

describe('defaultTarget', () => {
  const now = 1_000_000_000;
  const recent = [{ id: 4, host: 'other.test', at: now - 1000 }, { id: 7, host: 'site.test', at: now - 60_000 }];

  test('the next page of a website goes into the ref last saved from that site', () => {
    expect(defaultTarget(recent, { kind: 'page', tabUrl: 'https://www.site.test/about' }, now)).toBe(7);
  });

  test('not after the visit, not for another site, and not for images, videos or social posts', () => {
    expect(defaultTarget(recent, { kind: 'page', tabUrl: 'https://site.test/about' }, now + SAME_VISIT_MS)).toBeNull();
    expect(defaultTarget(recent, { kind: 'page', tabUrl: 'https://new.test/' }, now)).toBeNull();
    expect(defaultTarget(recent, { kind: 'image', tabUrl: 'https://site.test/about' }, now)).toBeNull();
    const dribbble = [{ id: 8, host: 'dribbble.com', at: now }];
    expect(defaultTarget(dribbble, { kind: 'page', tabUrl: 'https://dribbble.com/shots/1' }, now)).toBeNull();
  });

  test('withSave puts the newest first and keeps one entry per ref', () => {
    expect(withSave(recent, { id: 7, host: 'site.test', at: now }).map(s => s.id)).toEqual([7, 4]);
  });
});
