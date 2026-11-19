import { describe, expect, test, vi } from 'vitest';
import { handleUpload } from '../../extension/src/offscreen/upload.ts';
import type { UploadDeps } from '../../extension/src/offscreen/upload.ts';
import type { SavePayload, SaveResult } from '../../extension/src/shared/api.ts';
import type { StoredMedia } from '../../extension/src/shared/mediaStore.ts';
import type { OffscreenRequest } from '../../extension/src/shared/messages.ts';

const settings = { server: 'http://design.home', token: 'secret' };
const media: StoredMedia = { id: 'cap1', blob: new Blob(['png-bytes'], { type: 'image/png' }), mime: 'image/png', fileName: 'shot.png', created: 1 };

type UploadFn = UploadDeps['upload'];

function setup(result: SaveResult, stored: StoredMedia | null = media) {
  const upload = vi.fn<UploadFn>(async (_s, _p, opts) => {
    opts?.onProgress?.(0.5);
    return result;
  });
  const deps: UploadDeps = {
    getMedia: vi.fn(async () => stored ?? undefined),
    deleteMedia: vi.fn(async () => {}),
    upload,
    progress: vi.fn(),
  };
  return { deps, upload };
}

type UploadRequest = Extract<OffscreenRequest, { type: 'upload' }>;

const request = (extra: Partial<UploadRequest> = {}): UploadRequest => ({
  target: 'offscreen',
  type: 'upload',
  settings,
  captureId: 'cap1',
  payload: { category: 'web', note: 'n' },
  ...extra,
});

describe('handleUpload', () => {
  test('uploads the stored media, reports progress, and deletes it after saved', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 7 });
    expect(await handleUpload(request(), deps)).toEqual({ kind: 'saved', id: 7 });
    expect(upload).toHaveBeenCalledTimes(1);
    const [s, payload] = upload.mock.calls[0]!;
    expect(s).toEqual(settings);
    expect(payload).toMatchObject({ category: 'web', note: 'n', fileName: 'shot.png' });
    expect((payload as Extract<SavePayload, { file: Blob }>).file).toBe(media.blob);
    expect(deps.progress).toHaveBeenCalledWith('cap1', 0.5);
    expect(deps.deleteMedia).toHaveBeenCalledWith('cap1');
  });

  test('keeps the media after an error', async () => {
    const { deps } = setup({ kind: 'error', message: 'down', retryable: true });
    expect(await handleUpload(request(), deps)).toEqual({ kind: 'error', message: 'down', retryable: true });
    expect(deps.deleteMedia).not.toHaveBeenCalled();
  });

  test('keeps the media after a duplicate, so the panel can force it', async () => {
    const { deps } = setup({ kind: 'duplicate', id: 3 });
    expect(await handleUpload(request(), deps)).toEqual({ kind: 'duplicate', id: 3 });
    expect(deps.deleteMedia).not.toHaveBeenCalled();
  });

  test('missing media is a non-retryable error and nothing is uploaded', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 1 }, null);
    expect(await handleUpload(request(), deps)).toEqual({
      kind: 'error',
      message: 'The capture is no longer available.',
      retryable: false,
    });
    expect(upload).not.toHaveBeenCalled();
    expect(deps.deleteMedia).not.toHaveBeenCalled();
  });

  test('a url-only request passes the url through and touches no media', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 9 });
    const req = request({ captureId: undefined, payload: { category: 'web', url: 'https://example.com/a', force: true } });
    expect(await handleUpload(req, deps)).toEqual({ kind: 'saved', id: 9 });
    expect(upload.mock.calls[0]![1]).toMatchObject({ category: 'web', url: 'https://example.com/a', force: true });
    expect(deps.getMedia).not.toHaveBeenCalled();
    expect(deps.deleteMedia).not.toHaveBeenCalled();
    expect(deps.progress).not.toHaveBeenCalled();
  });

  test('a request with neither captureId nor url is a non-retryable error', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 1 });
    const result = await handleUpload(request({ captureId: undefined }), deps);
    expect(result.kind).toBe('error');
    expect(result).toMatchObject({ retryable: false });
    expect(upload).not.toHaveBeenCalled();
  });

  test('pageUrl is passed through with the file', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 2 });
    await handleUpload(request({ payload: { category: 'web', pageUrl: 'https://example.com/p' } }), deps);
    expect(upload.mock.calls[0]![1]).toMatchObject({ pageUrl: 'https://example.com/p' });
  });

  test('a delete that fails after a save still answers saved', async () => {
    const { deps } = setup({ kind: 'saved', id: 7 });
    deps.deleteMedia = vi.fn(async () => {
      throw new Error('quota');
    });
    expect(await handleUpload(request(), deps)).toEqual({ kind: 'saved', id: 7 });
    expect(deps.deleteMedia).toHaveBeenCalledWith('cap1');
  });

  test('a getMedia that rejects answers a retryable error instead of rejecting', async () => {
    const { deps, upload } = setup({ kind: 'saved', id: 1 });
    deps.getMedia = vi.fn(async () => {
      throw new Error('db blocked');
    });
    const result = await handleUpload(request(), deps);
    expect(result).toMatchObject({ kind: 'error', retryable: true });
    expect((result as Extract<SaveResult, { kind: 'error' }>).message).toContain('db blocked');
    expect(upload).not.toHaveBeenCalled();
  });

  test('an upload that throws answers a retryable error', async () => {
    const { deps } = setup({ kind: 'saved', id: 1 });
    deps.upload = vi.fn(async () => {
      throw new Error('boom');
    });
    expect(await handleUpload(request(), deps)).toMatchObject({ kind: 'error', retryable: true });
  });
});
