import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Mock } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Hono } from 'hono';
import type { CaptureQueue } from '../../src/capture/pipeline.ts';
import { proposeFamily } from '../../src/core/families.ts';
import { addRefItem, createRef, readRef, refFiles, writeRef } from '../../src/core/refStore.ts';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { createApp } from '../../src/server/app.ts';
import { sessionValue, signMediaPath } from '../../src/server/auth.ts';
import { EventHub } from '../../src/server/events.ts';
import { strToU8, zipSync } from 'fflate';

let tmp: string;
let app: Hono;
let events: EventHub;
let queue: { enqueue: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn>; emit: ReturnType<typeof vi.fn> };
let importCookies: Mock<(cookies: unknown[]) => Promise<void>>;
let webDir: string;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-app-'));
  process.env.DC_LIBRARY_DIR = path.join(tmp, 'library');
  webDir = path.join(tmp, 'dist');
  queue = { enqueue: vi.fn(), retry: vi.fn(), emit: vi.fn() };
  importCookies = vi.fn(async (_cookies: unknown[]) => undefined);
  events = new EventHub();
  app = createApp({ queue: queue as unknown as CaptureQueue, events, importCookies, webDir, token: () => null });
});
afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

function form(fields: Record<string, string | File>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}
const post = (url: string, body: FormData) => app.request(url, { method: 'POST', body });
const postJson = (url: string, body: unknown) =>
  app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const patchJson = (url: string, body: unknown) =>
  app.request(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const png = (name = 'shot.png', content = 'not really a png') => new File([content], name, { type: 'image/png' });

async function linkRef(url = 'https://example.com/') {
  return createRef({ category: 'web', title: 'Example', source: { kind: 'link', platform: 'website', url } });
}

describe('POST /api/refs', () => {
  test('POST url creates a ref and enqueues it', async () => {
    const res = await post('/api/refs', form({ url: 'https://example.com/page', category: 'web', title: 'Page', note: 'nice grid' }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect(queue.enqueue).toHaveBeenCalledWith(id);
    const ref = await readRef(id);
    expect(ref.fm.source).toMatchObject({ kind: 'link', platform: 'website', url: 'https://example.com/page' });
    expect(ref.fm.title).toBe('Page');
    expect(ref.fm.user_notes).toBe('nice grid');
  });

  test('detects the platform from the url', async () => {
    const res = await post('/api/refs', form({ url: 'https://www.youtube.com/watch?v=abc', category: 'videography' }));
    const { id } = (await res.json()) as { id: number };
    expect((await readRef(id)).fm.source.platform).toBe('youtube');
  });

  test('duplicate url → 409 with duplicateOf, force=true → 201', async () => {
    const first = (await (await post('/api/refs', form({ url: 'https://example.com/a', category: 'web' }))).json()) as { id: number };
    const dup = await post('/api/refs', form({ url: 'https://www.example.com/a/?utm_source=x', category: 'web' }));
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ duplicateOf: first.id });
    expect(queue.enqueue).toHaveBeenCalledTimes(1);

    const forced = await post('/api/refs', form({ url: 'https://example.com/a', category: 'web', force: 'true' }));
    expect(forced.status).toBe(201);
    expect(((await forced.json()) as { id: number }).id).not.toBe(first.id);
  });

  test('an upload is stored under source/ and enqueued', async () => {
    const res = await post('/api/refs', form({ file: png('My Shot.PNG'), category: 'photography' }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    const ref = await readRef(id);
    expect(ref.fm.source).toMatchObject({ kind: 'upload', platform: 'upload', file_name: 'My Shot.PNG' });
    expect(ref.fm.source.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await fs.readFile(path.join(refFiles(ref).source, 'My Shot.PNG'), 'utf8')).toBe('not really a png');
    expect(queue.enqueue).toHaveBeenCalledWith(id);
  });

  test('an upload keeps page_url', async () => {
    const res = await post('/api/refs', form({ file: png(), category: 'graphic', page_url: 'https://site.test/work' }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect((await readRef(id)).fm.source.page_url).toBe('https://site.test/work');
  });

  test('page_url is ignored on a link', async () => {
    const res = await post('/api/refs', form({ url: 'https://example.com/', category: 'web', page_url: 'https://other.test/' }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    expect((await readRef(id)).fm.source.page_url).toBeUndefined();
  });

  test('a non-http page_url is rejected', async () => {
    const res = await post('/api/refs', form({ file: png(), category: 'graphic', page_url: 'javascript:alert(1)' }));
    expect(res.status).toBe(400);
  });

  test('page_url does not count for duplicates', async () => {
    const page_url = 'https://site.test/work';
    const first = await post('/api/refs', form({ file: png('a.png', 'one'), category: 'graphic', page_url }));
    const second = await post('/api/refs', form({ file: png('b.png', 'two'), category: 'graphic', page_url }));
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
  });

  test('duplicate upload (same hash) → 409, force=1 → 201', async () => {
    const first = (await (await post('/api/refs', form({ file: png('a.png'), category: 'graphic' }))).json()) as { id: number };
    const dup = await post('/api/refs', form({ file: png('renamed.png'), category: 'graphic' }));
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ duplicateOf: first.id });
    const forced = await post('/api/refs', form({ file: png('renamed.png'), category: 'graphic', force: '1' }));
    expect(forced.status).toBe(201);
  });

  test('upload file names are reduced to a safe basename', async () => {
    const res = await post('/api/refs', form({ file: png('../../.hidden/evil name.png'), category: 'graphic' }));
    const { id } = (await res.json()) as { id: number };
    const ref = await readRef(id);
    expect(ref.fm.source.file_name).toBe('evil name.png');
    expect(await fs.readdir(refFiles(ref).source)).toEqual(['evil name.png']);
  });

  test('if the upload cannot be moved into source/, the new ref is trashed and the client gets a 500', async () => {
    const realRename = fs.rename.bind(fs);
    const rename = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(to).includes(`${path.sep}source${path.sep}`)) throw Object.assign(new Error('disk full'), { code: 'EIO' });
      return realRename(from, to);
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await post('/api/refs', form({ file: png('a.png'), category: 'graphic' }));
      expect(res.status).toBe(500);
      expect(((await res.json()) as { error: string }).error).toContain('disk full');
    } finally {
      rename.mockRestore();
      error.mockRestore();
    }
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(tmp, 'library', 'refs'))).toEqual([]);
    expect(await fs.readdir(path.join(tmp, 'library', 'trash'))).toHaveLength(1);
  });

  test('rejects unknown file types', async () => {
    const res = await post('/api/refs', form({ file: new File(['MZ'], 'setup.exe'), category: 'graphic' }));
    expect(res.status).toBe(415);
    expect(queue.enqueue).not.toHaveBeenCalled();
    expect(await fs.readdir(path.join(tmp, 'library', 'refs')).catch(() => [])).toEqual([]);
  });

  test.each([
    ['a non-http url', { url: 'file:///etc/passwd', category: 'web' }],
    ['an unparseable url', { url: 'not a url', category: 'web' }],
    ['neither file nor url', { category: 'web' }],
    ['both file and url', { url: 'https://example.com/', file: png(), category: 'web' }],
    ['a missing category', { url: 'https://example.com/' }],
    ['an unknown category', { url: 'https://example.com/', category: 'audio' }],
    ['only range_start', { url: 'https://youtu.be/x', category: 'videography', range_start: '5' }],
    ['an inverted range', { url: 'https://youtu.be/x', category: 'videography', range_start: '9', range_end: '3' }],
    ['a negative range', { url: 'https://youtu.be/x', category: 'videography', range_start: '-1', range_end: '3' }],
  ])('400 for %s', async (_name, fields) => {
    const res = await post('/api/refs', form(fields));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
    expect(queue.enqueue).not.toHaveBeenCalled();
  });

  test('a valid range is stored on the source', async () => {
    const res = await post('/api/refs', form({ url: 'https://youtu.be/x', category: 'videography', range_start: '12.5', range_end: '40' }));
    const { id } = (await res.json()) as { id: number };
    expect((await readRef(id)).fm.source.range).toEqual({ start: 12.5, end: 40 });
  });
});

describe('refs', () => {
  test('GET /api/refs filters by category and rejects unknown values', async () => {
    await linkRef();
    await createRef({ category: 'app', title: 'Other', source: { kind: 'link', platform: 'website', url: 'https://example.org/' } });
    const all = (await (await app.request('/api/refs')).json()) as { title: string }[];
    expect(all).toHaveLength(2);
    const web = (await (await app.request('/api/refs?category=web')).json()) as { title: string }[];
    expect(web.map(r => r.title)).toEqual(['Example']);
    expect((await app.request('/api/refs?category=nope')).status).toBe(400);
    expect((await app.request('/api/refs?status=nope')).status).toBe(400);
  });

  test('GET /api/stats returns counts', async () => {
    await linkRef();
    const stats = (await (await app.request('/api/stats')).json()) as { total: number; pending: number };
    expect(stats).toMatchObject({ total: 1, pending: 1 });
  });

  test('GET /api/detect pre-selects a category', async () => {
    const res = await app.request('/api/detect?url=' + encodeURIComponent('https://www.whatships.com/videos/x'));
    expect(await res.json()).toMatchObject({ platform: 'whatships', defaultCategory: 'motion' });
    expect((await app.request('/api/detect')).status).toBe(400);
  });

  test('GET /api/refs/:id lists capture, frames and source as /media urls', async () => {
    const ref = await createRef({ category: 'motion', title: 'Pause film', source: { kind: 'upload', platform: 'upload', file_name: 'a b.mp4' } });
    const files = refFiles(ref);
    await fs.writeFile(path.join(files.capture, 'scroll.mp4'), 'x');
    await fs.writeFile(path.join(files.source, 'a b.mp4'), 'x');
    await fs.writeFile(path.join(files.source, 'a b.mp4.part'), 'x');
    await fs.writeFile(path.join(files.source, 'a b.info.json'), '{}');
    await fs.writeFile(path.join(files.frames, 'frames.json'), JSON.stringify({ duration: 3, fps: 30, width: 10, height: 10, sparse: [], sheets: [] }));

    const res = await app.request(`/api/refs/${ref.fm.id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { fm: { id: number }; files: { capture: string[]; frames: { duration: number } | null; source: string[] }; body: string };
    const dirName = path.basename(ref.dir);
    expect(body.fm.id).toBe(ref.fm.id);
    expect(body.files.capture).toEqual([`/media/${dirName}/capture/scroll.mp4`]);
    expect(body.files.source).toEqual([`/media/${dirName}/source/a%20b.mp4`]);
    expect(body.files.frames?.duration).toBe(3);
    expect(body.body).toContain('Pause film');
  });

  test('GET /api/refs/:id has frames null when there is no manifest; unknown id → 404; junk id → 400', async () => {
    const ref = await linkRef();
    const body = (await (await app.request(`/api/refs/${ref.fm.id}`)).json()) as { files: { frames: unknown } };
    expect(body.files.frames).toBeNull();
    const missing = await app.request('/api/refs/99');
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toContain('99');
    expect((await app.request('/api/refs/abc')).status).toBe(400);
  });

  test('PATCH locks edited fields', async () => {
    const ref = await linkRef();
    const res = await patchJson(`/api/refs/${ref.fm.id}`, { tags: ['serif', 'warm'], title: 'Renamed' });
    expect(res.status).toBe(200);
    const fm = (await readRef(ref.fm.id)).fm;
    expect(fm.tags).toEqual(['serif', 'warm']);
    expect(fm.locked_fields).toEqual(expect.arrayContaining(['tags', 'title']));
  });

  test('PATCH family "" or null moves the ref to Unsorted and locks the field', async () => {
    const warm = await proposeFamily({ name: 'Warm editorial', idea: 'i', traits: ['a'], how_to_apply: ['b'] });
    for (const empty of ['', null]) {
      const ref = await linkRef(`https://example.com/${String(empty) || 'empty'}`);
      expect((await patchJson(`/api/refs/${ref.fm.id}`, { family: warm.slug })).status).toBe(200);
      expect((await readRef(ref.fm.id)).fm.family).toBe(warm.slug);
      const res = await patchJson(`/api/refs/${ref.fm.id}`, { family: empty });
      expect(res.status).toBe(200);
      const fm = (await readRef(ref.fm.id)).fm;
      expect('family' in fm).toBe(false);
      expect(fm.locked_fields).toContain('family');
    }
    const stats = (await (await app.request('/api/stats')).json()) as { byFamily: Record<string, number> };
    expect(stats.byFamily).toEqual({});
  });

  test('PATCH with a family that has no file → 400', async () => {
    const ref = await linkRef();
    const res = await patchJson(`/api/refs/${ref.fm.id}`, { family: 'no-such-family' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Unknown family "no-such-family"' });
    expect('family' in (await readRef(ref.fm.id)).fm).toBe(false);
  });

  test('PATCH rejects an empty title or empty tags', async () => {
    const ref = await linkRef();
    expect((await patchJson(`/api/refs/${ref.fm.id}`, { title: '   ' })).status).toBe(400);
    expect((await patchJson(`/api/refs/${ref.fm.id}`, { tags: ['ok', ' '] })).status).toBe(400);
    expect((await readRef(ref.fm.id)).fm.title).toBe('Example');
    await patchJson(`/api/refs/${ref.fm.id}`, { title: '  Trimmed  ', tags: [' a '] });
    const fm = (await readRef(ref.fm.id)).fm;
    expect([fm.title, fm.tags]).toEqual(['Trimmed', ['a']]);
  });

  test('PATCH validates its body', async () => {
    const ref = await linkRef();
    expect((await patchJson(`/api/refs/${ref.fm.id}`, { category: 'audio' })).status).toBe(400);
    expect((await patchJson(`/api/refs/${ref.fm.id}`, { status: 'analysed' })).status).toBe(400);
    expect((await patchJson(`/api/refs/${ref.fm.id}`, {})).status).toBe(400);
    expect((await patchJson('/api/refs/99', { title: 'x' })).status).toBe(404);
    const notJson = await app.request(`/api/refs/${ref.fm.id}`, { method: 'PATCH', body: 'nope' });
    expect(notJson.status).toBe(400);
  });

  test('DELETE moves the ref to trash', async () => {
    const ref = await linkRef();
    const res = await app.request(`/api/refs/${ref.fm.id}`, { method: 'DELETE' });
    expect(res.status).toBe(200);
    await expect(fs.stat(ref.dir)).rejects.toThrow();
    await expect(fs.stat(path.join(tmp, 'library', 'trash', path.basename(ref.dir), 'ref.md'))).resolves.toBeTruthy();
    expect((await app.request(`/api/refs/${ref.fm.id}`, { method: 'DELETE' })).status).toBe(404);
  });

  test('reanalyse marks the ref pending', async () => {
    const ref = await linkRef();
    await writeRef({ fm: { ...ref.fm, status: 'analysed' }, dir: ref.dir });
    expect((await app.request(`/api/refs/${ref.fm.id}/reanalyse`, { method: 'POST' })).status).toBe(200);
    expect((await readRef(ref.fm.id)).fm.status).toBe('pending');
  });

  test('retry asks the queue to retry', async () => {
    const ref = await linkRef();
    const res = await app.request(`/api/refs/${ref.fm.id}/retry`, { method: 'POST' });
    expect(res.status).toBe(202);
    expect(queue.retry).toHaveBeenCalledWith(ref.fm.id);
    expect((await app.request('/api/refs/99/retry', { method: 'POST' })).status).toBe(404);
  });

  test('attach copies the file into source/ and queues the ref again', async () => {
    const ref = await linkRef();
    const res = await post(`/api/refs/${ref.fm.id}/attach`, form({ file: png('manual.png') }));
    expect(res.status).toBe(200);
    const fresh = await readRef(ref.fm.id);
    expect(fresh.fm.source.file_name).toBe('manual.png');
    expect(await fs.readdir(refFiles(fresh).source)).toContain('manual.png');
    expect(queue.enqueue).toHaveBeenCalledWith(ref.fm.id);
    expect((await post(`/api/refs/${ref.fm.id}/attach`, form({ file: new File(['x'], 'a.exe') }))).status).toBe(415);
    expect((await post('/api/refs/99/attach', form({ file: png() }))).status).toBe(404);
  });

  describe('cookies endpoint', () => {
    const cookie = (domain: string, name = 'sid') => ({
      name, value: 'v', domain, path: '/', expires: 1900000000, httpOnly: true, secure: true, sameSite: 'Lax' as const,
    });
    const send = (id: number, body: unknown) => postJson(`/api/refs/${id}/cookies`, body);

    test('imports matching cookies and retries', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const cookies = [cookie('.instagram.com', 'sessionid'), cookie('www.instagram.com', 'csrftoken')];
      const res = await send(ref.fm.id, { cookies });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, imported: 2, dropped: 0 });
      expect(importCookies).toHaveBeenCalledWith(cookies);
      expect(queue.retry).toHaveBeenCalledWith(ref.fm.id);
    });

    test('drops cookies for other sites and reports the count', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const keep = cookie('.instagram.com', 'sessionid');
      const res = await send(ref.fm.id, { cookies: [keep, cookie('.google.com', 'SID')] });
      expect(await res.json()).toEqual({ ok: true, imported: 1, dropped: 1 });
      expect(importCookies).toHaveBeenCalledWith([keep]);
      expect(queue.retry).toHaveBeenCalledWith(ref.fm.id);
    });

    test('does not match a lookalike domain', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const res = await send(ref.fm.id, { cookies: [cookie('.notinstagram.com')] });
      expect(await res.json()).toEqual({ ok: true, imported: 0, dropped: 1 });
      expect(importCookies).not.toHaveBeenCalled();
    });

    test('a partitioned cookie keeps its partitionKey', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const partitioned = { ...cookie('.instagram.com', 'chips'), partitionKey: 'https://instagram.com' };
      const res = await send(ref.fm.id, { cookies: [partitioned] });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, imported: 1, dropped: 0 });
      expect(importCookies).toHaveBeenCalledWith([partitioned]);
    });

    test('drops a bare public-suffix cookie', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const res = await send(ref.fm.id, { cookies: [cookie('.com')] });
      expect(await res.json()).toEqual({ ok: true, imported: 0, dropped: 1 });
    });

    test('finalUrl host is allowed', async () => {
      const ref = await linkRef('https://pin.it/x');
      const pin = cookie('.pinterest.com', '_auth');
      const res = await send(ref.fm.id, {
        cookies: [pin, cookie('.google.com')],
        finalUrl: 'https://www.pinterest.com/pin/1',
      });
      expect(await res.json()).toEqual({ ok: true, imported: 1, dropped: 1 });
      expect(importCookies).toHaveBeenCalledWith([pin]);
    });

    test('an invalid finalUrl is 400', async () => {
      const ref = await linkRef('https://pin.it/x');
      const res = await send(ref.fm.id, { cookies: [cookie('.pin.it')], finalUrl: 'not a url' });
      expect(res.status).toBe(400);
      expect(importCookies).not.toHaveBeenCalled();
    });

    test('more than 500 cookies is 400', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      const cookies = Array.from({ length: 501 }, (_, i) => cookie('.instagram.com', `c${i}`));
      expect((await send(ref.fm.id, { cookies })).status).toBe(400);
      expect(importCookies).not.toHaveBeenCalled();
      expect(queue.retry).not.toHaveBeenCalled();
    });

    test('bad cookie shape is 400', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      for (const bad of [
        { ...cookie('.instagram.com'), expires: 'soon' },
        { ...cookie('.instagram.com'), sameSite: 'Sometimes' },
        { ...cookie('.instagram.com'), extra: 1 },
        { name: 'only-a-name' },
      ]) {
        expect((await send(ref.fm.id, { cookies: [bad] })).status).toBe(400);
      }
      expect((await send(ref.fm.id, { cookies: 'nope' })).status).toBe(400);
      expect(importCookies).not.toHaveBeenCalled();
    });

    test('a ref without a url is 400', async () => {
      const ref = await createRef({ category: 'graphic', source: { kind: 'upload', platform: 'upload', file_name: 'a.png' } });
      const res = await send(ref.fm.id, { cookies: [cookie('.instagram.com')] });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'This ref has no link to sign in to' });
      expect(importCookies).not.toHaveBeenCalled();
    });

    test('unknown ref is 404', async () => {
      expect((await send(99, { cookies: [] })).status).toBe(404);
    });

    test('an import failure is not swallowed and does not retry', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      importCookies.mockRejectedValueOnce(new Error('profile locked'));
      const res = await send(ref.fm.id, { cookies: [cookie('.instagram.com')] });
      expect(res.status).toBe(500);
      expect(queue.retry).not.toHaveBeenCalled();
    });

    test('signin route is gone (404)', async () => {
      const ref = await linkRef('https://www.instagram.com/p/abc/');
      expect((await app.request(`/api/refs/${ref.fm.id}/signin`, { method: 'POST' })).status).toBe(404);
    });
  });

  test('brief returns markdown; style-guide is for motion only', async () => {
    const ref = await linkRef();
    const brief = (await (await app.request(`/api/refs/${ref.fm.id}/brief`)).json()) as { markdown: string };
    expect(brief.markdown).toContain('Example');
    expect((await app.request(`/api/refs/${ref.fm.id}/brief?format=style-guide`)).status).toBe(400);
    expect((await app.request(`/api/refs/${ref.fm.id}/brief?format=other`)).status).toBe(400);
  });
});

describe('items: several designs in one ref', () => {
  test('POST /api/refs/:id/items adds a link as the next item and queues the ref', async () => {
    const ref = await linkRef('https://site.test/');
    const res = await post(`/api/refs/${ref.fm.id}/items`, form({ url: 'https://site.test/pricing', note: 'tiers' }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: ref.fm.id, n: 2 });
    expect(queue.enqueue).toHaveBeenCalledWith(ref.fm.id);
    expect(queue.emit).toHaveBeenCalledWith('changed', ref.fm.id);
    const [item] = (await readRef(ref.fm.id)).fm.items!;
    expect(item).toMatchObject({ n: 2, note: 'tiers', source: { kind: 'link', platform: 'website', url: 'https://site.test/pricing' } });
  });

  test('an uploaded file goes into the item\'s own source folder', async () => {
    const ref = await linkRef('https://site.test/');
    const res = await post(`/api/refs/${ref.fm.id}/items`, form({ file: png('detail.png', 'pixels'), page_url: 'https://site.test/x' }));
    expect(res.status).toBe(201);
    expect(await fs.readFile(path.join(ref.dir, 'items', '2', 'source', 'detail.png'), 'utf8')).toBe('pixels');
    const [item] = (await readRef(ref.fm.id)).fm.items!;
    expect(item!.source).toMatchObject({ kind: 'upload', file_name: 'detail.png', page_url: 'https://site.test/x' });
    expect(item!.source.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test('a link already in the ref → 409; one held by another ref is fine', async () => {
    const ref = await linkRef('https://site.test/');
    const other = await linkRef('https://other.test/');
    const again = await post(`/api/refs/${ref.fm.id}/items`, form({ url: 'https://www.site.test/?utm_source=x' }));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ duplicateOf: ref.fm.id });
    const fromOther = await post(`/api/refs/${ref.fm.id}/items`, form({ url: 'https://other.test/' }));
    expect(fromOther.status).toBe(201);
    expect(other.fm.id).not.toBe(ref.fm.id);
  });

  test('bad item requests: unknown ref → 404, neither file nor url → 400', async () => {
    expect((await post('/api/refs/99/items', form({ url: 'https://site.test/' }))).status).toBe(404);
    const ref = await linkRef('https://site.test/');
    expect((await post(`/api/refs/${ref.fm.id}/items`, form({ note: 'x' }))).status).toBe(400);
  });

  test('DELETE /api/refs/:id/items/:n moves the item to trash; the first item and unknown ones are refused', async () => {
    const ref = await linkRef('https://site.test/');
    await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://site.test/a' } });
    expect((await app.request(`/api/refs/${ref.fm.id}/items/2`, { method: 'DELETE' })).status).toBe(200);
    expect((await readRef(ref.fm.id)).fm.items).toBeUndefined();
    expect((await app.request(`/api/refs/${ref.fm.id}/items/2`, { method: 'DELETE' })).status).toBe(404);
    expect((await app.request(`/api/refs/${ref.fm.id}/items/1`, { method: 'DELETE' })).status).toBe(400);
  });

  test('GET /api/refs/:id lists each item\'s media under items/<n>', async () => {
    const ref = await linkRef('https://site.test/');
    await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'website', url: 'https://site.test/a' } });
    await fs.writeFile(path.join(ref.dir, 'items', '2', 'capture', 'desktop.png'), 'x');
    const body = (await (await app.request(`/api/refs/${ref.fm.id}`)).json()) as {
      files: { base: string }; items: { n: number; files: { base: string; capture: string[] } }[];
    };
    const dirName = path.basename(ref.dir);
    expect(body.files.base).toBe('');
    expect(body.items).toEqual([{ n: 2, files: { base: 'items/2', capture: [`/media/${dirName}/items/2/capture/desktop.png`], frames: null, source: [] } }]);
    expect((await app.request(body.items[0]!.files.capture[0]!)).status).toBe(200);
  });

  test('GET /api/refs?limit caps the list, newest first', async () => {
    await linkRef('https://a.test/');
    const b = await linkRef('https://b.test/');
    const cards = (await (await app.request('/api/refs?limit=1')).json()) as { id: number }[];
    expect(cards.map(c => c.id)).toEqual([b.fm.id]);
    expect((await app.request('/api/refs?limit=0')).status).toBe(400);
  });

  test('cookies for an added item\'s site are kept', async () => {
    const ref = await linkRef('https://site.test/');
    await addRefItem(ref.fm.id, { source: { kind: 'link', platform: 'instagram', url: 'https://www.instagram.com/p/abc/' } });
    const cookie = { name: 'sid', value: 'v', domain: '.instagram.com', path: '/', expires: 1900000000, httpOnly: true, secure: true, sameSite: 'Lax' as const };
    const res = await postJson(`/api/refs/${ref.fm.id}/cookies`, { cookies: [cookie] });
    expect(await res.json()).toEqual({ ok: true, imported: 1, dropped: 0 });
  });
});

describe('families', () => {
  const proposal = (name: string) => proposeFamily({ name, idea: 'An idea', traits: ['a'], how_to_apply: ['b'] });

  test('list, read (with members), accept, rename, merge', async () => {
    const warm = await proposal('Warm editorial');
    const cool = await proposal('Cool tech');
    const ref = await linkRef();
    await writeRef({ fm: { ...ref.fm, family: warm.slug }, dir: ref.dir });

    const list = (await (await app.request('/api/families')).json()) as { slug: string }[];
    expect(list.map(f => f.slug).sort()).toEqual([cool.slug, warm.slug].sort());

    const one = (await (await app.request(`/api/families/${warm.slug}`)).json()) as { name: string; members: number[] };
    expect(one).toMatchObject({ name: 'Warm editorial', members: [ref.fm.id] });

    const accepted = (await (await postJson(`/api/families/${warm.slug}/accept`, {})).json()) as { status: string };
    expect(accepted.status).toBe('accepted');

    const renamed = await postJson(`/api/families/${warm.slug}/rename`, { name: 'Warm paper' });
    expect(renamed.status).toBe(200);
    expect((await readRef(ref.fm.id)).fm.family).toBe('warm-paper');

    const merged = await postJson(`/api/families/${cool.slug}/merge`, { into: 'warm-paper' });
    expect(merged.status).toBe(200);
    expect((await app.request(`/api/families/${cool.slug}`)).status).toBe(404);
  });

  test('unknown family → 404, bad bodies and self-merge → 400', async () => {
    const warm = await proposal('Warm editorial');
    expect((await app.request('/api/families/nope')).status).toBe(404);
    expect((await postJson('/api/families/nope/accept', {})).status).toBe(404);
    expect((await postJson(`/api/families/${warm.slug}/rename`, {})).status).toBe(400);
    expect((await postJson(`/api/families/${warm.slug}/merge`, { into: warm.slug })).status).toBe(400);
    expect((await postJson(`/api/families/${warm.slug}/merge`, { into: 'nope' })).status).toBe(404);
  });
});

describe('media', () => {
  async function refWithFile(name: string, content: string | Buffer) {
    const ref = await linkRef();
    await fs.writeFile(path.join(refFiles(ref).capture, name), content);
    return `/media/${encodeURIComponent(path.basename(ref.dir))}/capture/${encodeURIComponent(name)}`;
  }

  test('serves a file with its content type', async () => {
    const url = await refWithFile('desktop.png', 'pixels');
    const res = await app.request(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(await res.text()).toBe('pixels');
  });

  test('Range request gives 206 with 10 bytes', async () => {
    const url = await refWithFile('scroll.mp4', Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz'));
    const res = await app.request(url, { headers: { Range: 'bytes=0-9' } });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-9/36');
    expect(res.headers.get('content-length')).toBe('10');
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(await res.text()).toBe('0123456789');
  });

  test('open-ended and suffix ranges, and an unsatisfiable one', async () => {
    const url = await refWithFile('scroll.mp4', Buffer.from('0123456789'));
    const tail = await app.request(url, { headers: { Range: 'bytes=7-' } });
    expect(await tail.text()).toBe('789');
    const suffix = await app.request(url, { headers: { Range: 'bytes=-4' } });
    expect(suffix.status).toBe(206);
    expect(await suffix.text()).toBe('6789');
    const bad = await app.request(url, { headers: { Range: 'bytes=50-60' } });
    expect(bad.status).toBe(416);
    expect(bad.headers.get('content-range')).toBe('bytes */10');
  });

  test('304 when the ETag matches', async () => {
    const url = await refWithFile('a.png', 'x');
    const etag = (await app.request(url)).headers.get('etag')!;
    expect((await app.request(url, { headers: { 'If-None-Match': etag } })).status).toBe(304);
  });

  test('media route blocks traversal', async () => {
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    for (const url of ['/media/..%2f..%2fetc/passwd', '/media/%2e%2e%2fsecret.txt', '/media/0001-x/..%5c..%5csecret.txt', '/media/a%00b']) {
      const res = await app.request(url);
      expect(res.status, url).toBe(400);
    }
  });

  test('a missing file is 404; a malformed escape is 400', async () => {
    expect((await app.request('/media/0001-x/capture/nope.png')).status).toBe(404);
    expect((await app.request('/media/%E0%A4%A')).status).toBe(400);
  });

  test('a symlink out of the library is not followed', async () => {
    const ref = await linkRef();
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    await fs.symlink(path.join(tmp, 'secret.txt'), path.join(refFiles(ref).capture, 'link.txt'));
    expect((await app.request(`/media/${path.basename(ref.dir)}/capture/link.txt`)).status).toBe(404);
  });
});

describe('events', () => {
  test('GET /api/events forwards hub events as SSE and unsubscribes on close', async () => {
    const unsubscribed = vi.fn();
    const subscribe = events.subscribe.bind(events);
    vi.spyOn(events, 'subscribe').mockImplementation(cb => {
      const off = subscribe(cb);
      return () => { unsubscribed(); off(); };
    });
    const res = await app.request('/api/events');
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    // Behind nginx (Nginx Proxy Manager for design.home), events must not wait in its buffer.
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let seen = decoder.decode((await reader.read()).value);
    events.emit({ type: 'ref', id: 3 });
    while (!seen.includes('data:')) seen += decoder.decode((await reader.read()).value);
    expect(seen).toContain('event: ref');
    expect(seen).toContain('data: {"type":"ref","id":3}');
    await reader.cancel();
    await vi.waitFor(() => expect(unsubscribed).toHaveBeenCalledTimes(1));
  });
});

describe('web UI', () => {
  test('a missing web/dist gives a plain 503 page', async () => {
    const res = await app.request('/');
    expect(res.status).toBe(503);
    expect(await res.text()).toContain('Web UI not built yet — run pnpm run server (it builds the UI first)');
  });

  test('serves built files and falls back to index.html for app routes', async () => {
    await fs.mkdir(path.join(webDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(webDir, 'index.html'), '<html>app</html>');
    await fs.writeFile(path.join(webDir, 'assets', 'app.js'), 'console.log(1)');
    expect(await (await app.request('/')).text()).toBe('<html>app</html>');
    expect(await (await app.request('/ref/12')).text()).toBe('<html>app</html>');
    const js = await app.request('/assets/app.js');
    expect(js.headers.get('content-type')).toContain('text/javascript');
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect((await app.request('/assets/missing.js')).status).toBe(404);
    expect((await app.request('/api/nope')).status).toBe(404);
  });
});

describe('token auth', () => {
  let authed: Hono;
  const bearer = { Authorization: 'Bearer secret' };

  beforeEach(() => {
    authed = createApp({ queue: queue as unknown as CaptureQueue, events, importCookies, webDir, token: () => 'secret' });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const login = (token: string) =>
    authed.request('/api/session', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    });
  async function cookie(): Promise<string> {
    const res = await login('secret');
    return res.headers.get('set-cookie')!.split(';')[0];
  }
  async function mediaFor(name: string) {
    const ref = await linkRef();
    await fs.writeFile(path.join(refFiles(ref).capture, name), '0123456789');
    return `${path.basename(ref.dir)}/capture/${name}`;
  }
  const signed = (rel: string, exp: number) =>
    `/media/${rel.split('/').map(encodeURIComponent).join('/')}?exp=${exp}&sig=${signMediaPath(rel, exp, 'secret')}`;
  const nowS = () => Math.floor(Date.now() / 1000);

  test('healthz is open', async () => {
    const res = await authed.request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test('api without a token is 401; with Bearer it is 200', async () => {
    const none = await authed.request('/api/stats');
    expect(none.status).toBe(401);
    expect(await none.json()).toEqual({ error: 'Token required' });
    expect((await authed.request('/api/stats', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    expect((await authed.request('/api/stats', { headers: bearer })).status).toBe(200);
  });

  test('/mcp without a token is 401 even before the route exists', async () => {
    const res = await authed.request('/mcp', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Token required' });
  });

  test('accepts a token with surrounding whitespace', async () => {
    const res = await login(' secret\n');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    const setCookie = res.headers.get('set-cookie')!;
    expect(setCookie).toContain(`dc_session=${sessionValue('secret')}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('Max-Age=31536000');
  });

  test('a token in a different case is rejected', async () => {
    vi.useFakeTimers();
    const pending = login('SECRET');
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pending).status).toBe(401);
  });

  test('wrong token is 401 after a delay', async () => {
    vi.useFakeTimers();
    const pending = Promise.resolve(login('nope'));
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(900);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const res = await pending;
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await res.json()).toEqual({ error: 'Wrong token' });
  });

  test('a page GET without auth redirects to /login; /login is open', async () => {
    const res = await authed.request('/');
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/login');
    const page = await authed.request('/login');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('/api/session');
  });

  test('cookie authorises pages, /api/events and ranged /media', async () => {
    const headers = { cookie: await cookie() };
    expect((await authed.request('/api/stats', { headers })).status).toBe(200);
    const sse = await authed.request('/api/events', { headers });
    expect(sse.status).toBe(200);
    expect(sse.headers.get('content-type')).toContain('text/event-stream');
    await sse.body!.cancel();
    const rel = await mediaFor('scroll.mp4');
    const url = `/media/${rel}`;
    expect((await authed.request(url)).status).toBe(401);
    const ranged = await authed.request(url, { headers: { ...headers, Range: 'bytes=0-1' } });
    expect(ranged.status).toBe(206);
    expect(await ranged.text()).toBe('01');
  });

  test('a wrong cookie is refused', async () => {
    const res = await authed.request('/api/stats', { headers: { cookie: 'dc_session=abc' } });
    expect(res.status).toBe(401);
  });

  test('signed media link works without a cookie; expired is 403; tampered is 401', async () => {
    const rel = await mediaFor('a.png');
    const ok = await authed.request(signed(rel, nowS() + 60));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe('0123456789');

    const expired = await authed.request(signed(rel, nowS() - 10));
    expect(expired.status).toBe(403);
    expect(await expired.json()).toEqual({ error: 'Link expired; call get_ref again for fresh links.' });

    const exp = nowS() + 60;
    const good = signed(rel, exp);
    // Flip the first signature digit, so the link always changes whatever the clock says.
    const flipped = good.replace(/sig=([0-9a-f])/, (_m, d: string) => `sig=${d === '0' ? '1' : '0'}`);
    expect(flipped).not.toBe(good);
    expect((await authed.request(flipped)).status).toBe(401);
    expect((await authed.request(`/media/${rel}?exp=${exp}`)).status).toBe(401);
    // A signature for one file does not open another.
    const other = await mediaFor('b.png');
    const sig = signMediaPath(rel, exp, 'secret');
    expect((await authed.request(`/media/${other}?exp=${exp}&sig=${sig}`)).status).toBe(401);
  });

  test('signed links cannot be steered with .. or an encoded .. (still no traversal)', async () => {
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    const exp = nowS() + 60;
    for (const rel of ['..%2fsecret.txt', '%2e%2e%2fsecret.txt']) {
      const sig = signMediaPath('../secret.txt', exp, 'secret');
      const res = await authed.request(`/media/${rel}?exp=${exp}&sig=${sig}`);
      expect(res.status, rel).toBe(400);
      expect(await res.text()).not.toContain('secret');
    }
    const res = await authed.request('/media/..%2fsecret.txt', { headers: bearer });
    expect(res.status).toBe(400);
  });

  test('media traversal is still blocked with auth on', async () => {
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'secret');
    const urls = ['/media/..%2f..%2fetc/passwd', '/media/%2e%2e%2fsecret.txt', '/media/0001-x/..%5c..%5csecret.txt', '/media/a%00b'];
    const headers = { cookie: await cookie() };
    for (const url of urls) {
      expect((await authed.request(url, { headers: bearer })).status, `bearer ${url}`).toBe(400);
      expect((await authed.request(url, { headers })).status, `cookie ${url}`).toBe(400);
      expect((await authed.request(url)).status, `anonymous ${url}`).toBe(401);
    }
    expect((await authed.request('/media/0001-x/capture/nope.png', { headers })).status).toBe(404);
    expect((await authed.request('/media/%E0%A4%A', { headers })).status).toBe(400);
  });

  test('manifest and icons are open without credentials', async () => {
    for (const url of ['/manifest.webmanifest', '/icons/icon-512.png']) {
      const res = await authed.request(url);
      expect(res.status, url).not.toBe(302);
      expect(res.status, url).not.toBe(401);
    }
    // Only those two prefixes: other pages and POSTs still need auth.
    expect((await authed.request('/icons-x')).status).toBe(302);
    expect((await authed.request('/icons/icon-512.png', { method: 'POST' })).status).toBe(401);
  });

  test('no token configured leaves everything open', async () => {
    const open = createApp({ queue: queue as unknown as CaptureQueue, events, importCookies, webDir, token: () => null });
    expect((await open.request('/api/stats')).status).toBe(200);
    expect((await open.request('/healthz')).status).toBe(200);
    expect((await open.request('/media/0001-x/capture/nope.png')).status).toBe(404);
  });
});

describe('recipes', () => {
  const META = JSON.stringify({ made_with: ['remotion'], key: 'shotcraft/exploded-view', credit: 'Video Shotcraft', licence: 'Apache-2.0' });
  const zipOf = (files: Record<string, string>) =>
    new File([zipSync(Object.fromEntries(Object.entries(files).map(([n, t]) => [n, strToU8(t)])))], 'code.zip', { type: 'application/zip' });
  const CODE = {
    'src/A.tsx': 'export const A = 1;',
    'index.html': '<script>alert(1)</script>',
    'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
    'demo.js': 'alert(1)',
    'still.png': 'png bytes',
  };
  type Detail = { recipe: { guide: string; files: { path: string; bytes: number; url: string }[]; zip: string | null } | null };

  async function withRecipe() {
    const ref = await linkRef();
    const res = await post(`/api/refs/${ref.fm.id}/recipe`, form({ guide: '# Exploded view\n\nParts fly apart.', meta: META, code: zipOf(CODE) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    return ref;
  }

  test('an upload is returned in the ref detail and announced', async () => {
    const ref = await withRecipe();
    expect(queue.emit).toHaveBeenCalledWith('changed', ref.fm.id);
    const detail = (await (await app.request(`/api/refs/${ref.fm.id}`)).json()) as Detail;
    expect(detail.recipe?.guide).toContain('Parts fly apart.');
    expect(detail.recipe?.files.map(f => f.path)).toEqual(['demo.js', 'icon.svg', 'index.html', 'src/A.tsx', 'still.png']);
    const dir = path.basename(ref.dir);
    expect(detail.recipe?.files.find(f => f.path === 'src/A.tsx')?.url).toBe(`/media/${dir}/recipe/code/src/A.tsx`);
    expect(detail.recipe?.zip).toBe(`/media/${dir}/recipe/code.zip`);
    const plain = (await (await app.request(`/api/refs/${(await linkRef('https://example.com/b')).fm.id}`)).json()) as Detail;
    expect(plain.recipe).toBeNull();
  });

  test('a bad zip or bad meta is refused and the earlier recipe stays', async () => {
    const ref = await withRecipe();
    const bad = await post(`/api/refs/${ref.fm.id}/recipe`, form({ guide: 'new', meta: META, code: zipOf({ '../x': 'x' }) }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/leaves its folder/);
    expect((await post(`/api/refs/${ref.fm.id}/recipe`, form({ guide: 'new', meta: '{"made_with":[]}' }))).status).toBe(400);
    expect((await post(`/api/refs/${ref.fm.id}/recipe`, form({ guide: 'new', meta: 'not json' }))).status).toBe(400);
    expect((await post(`/api/refs/${ref.fm.id}/recipe`, form({ meta: META }))).status).toBe(400);
    const detail = (await (await app.request(`/api/refs/${ref.fm.id}`)).json()) as Detail;
    expect(detail.recipe?.guide).toContain('Parts fly apart.');
    expect((await post('/api/refs/999/recipe', form({ guide: 'x', meta: META }))).status).toBe(404);
  });

  test('code files are served as text that cannot run; images and the zip keep their types', async () => {
    const ref = await withRecipe();
    const dir = path.basename(ref.dir);
    for (const file of ['recipe/code/index.html', 'recipe/code/icon.svg', 'recipe/code/demo.js', 'Recipe/Code/index.html', 'RECIPE/code/demo.js']) {
      const res = await app.request(`/media/${dir}/${file}`);
      if (res.status === 404) continue; // a case-sensitive file system doesn't find the other spelling at all
      expect(res.status, file).toBe(200);
      expect(res.headers.get('content-type'), file).toBe('text/plain; charset=utf-8');
      expect(res.headers.get('x-content-type-options'), file).toBe('nosniff');
      expect(res.headers.get('content-security-policy'), file).toBe('sandbox');
    }
    const image = await app.request(`/media/${dir}/recipe/code/still.png`);
    expect(image.headers.get('content-type')).toBe('image/png');
    const zip = await app.request(`/media/${dir}/recipe/code.zip`);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    expect(zip.headers.get('content-disposition')).toMatch(/^attachment/);
  });

  test('GET /api/refs?recipe=1 keeps only refs with recipes', async () => {
    const ref = await withRecipe();
    await linkRef('https://example.com/other');
    const cards = (await (await app.request('/api/refs?recipe=1')).json()) as { id: number; recipe?: { key?: string } }[];
    expect(cards.map(card => card.id)).toEqual([ref.fm.id]);
    expect(cards[0]!.recipe).toEqual({ key: 'shotcraft/exploded-view' });
  });
});
