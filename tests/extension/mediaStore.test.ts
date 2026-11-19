import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { describe, expect, test, vi } from 'vitest';
import { deleteMedia, getMedia, putMedia, sweepMedia } from '../../extension/src/shared/mediaStore.ts';

const HOUR = 3_600_000;

// jsdom's Blob doesn't survive fake-indexeddb's structured clone (it comes back as {}); Node's does,
// and Chrome's IndexedDB stores real Blobs, which is what this stands in for.
const blobOf = (text: string, type = '') => new NodeBlob([text], { type }) as unknown as Blob;

describe('mediaStore', () => {
  test('put/get round-trips a blob and its metadata', async () => {
    const before = Date.now();
    await putMedia({ id: 'a', blob: blobOf('hello', 'image/png'), mime: 'image/png', fileName: 'a.png' });
    const got = await getMedia('a');
    expect(got).toBeDefined();
    expect(got!.id).toBe('a');
    expect(got!.mime).toBe('image/png');
    expect(got!.fileName).toBe('a.png');
    expect(got!.created).toBeGreaterThanOrEqual(before);
    expect(got!.blob.size).toBe(5);
    expect(got!.blob.type).toBe('image/png');
    expect(await getMedia('missing')).toBeUndefined();
  });

  test('delete removes it', async () => {
    await putMedia({ id: 'b', blob: blobOf('x'), mime: 'video/mp4', fileName: 'b.mp4' });
    await deleteMedia('b');
    expect(await getMedia('b')).toBeUndefined();
  });

  test('sweep removes only entries older than 24 h and returns the count', async () => {
    const t0 = Date.parse('2026-11-19T12:00:00Z');
    const put = (id: string, at: number) => {
      vi.setSystemTime(at);
      return putMedia({ id, blob: blobOf(id), mime: 'image/png', fileName: `${id}.png` });
    };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await put('old1', t0 - 30 * HOUR);
      await put('old2', t0 - 25 * HOUR);
      await put('recent', t0 - 23 * HOUR);
      await put('new', t0);

      expect(await sweepMedia(86_400_000, t0)).toBe(2);
      expect(await getMedia('old1')).toBeUndefined();
      expect(await getMedia('old2')).toBeUndefined();
      expect(await getMedia('recent')).toBeDefined();
      expect(await getMedia('new')).toBeDefined();
      expect(await sweepMedia(86_400_000, t0)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
