// The offscreen document's upload logic, with its dependencies injected so it can be tested.
import type { SavePayload, SaveResult } from '../shared/api.ts';
import type { StoredMedia } from '../shared/mediaStore.ts';
import type { OffscreenRequest } from '../shared/messages.ts';
import type { Settings } from '../shared/settings.ts';

export type UploadDeps = {
  getMedia: (id: string) => Promise<StoredMedia | undefined>;
  deleteMedia: (id: string) => Promise<void>;
  upload: (s: Settings, p: SavePayload, opts?: { onProgress?: (fraction: number) => void }) => Promise<SaveResult>;
  progress: (captureId: string, fraction: number) => void;
};

type UploadRequest = Extract<OffscreenRequest, { type: 'upload' }>;

const error = (message: string): SaveResult => ({ kind: 'error', message, retryable: false });

/**
 * Uploads a stored capture (when `captureId` is set) or a bare url. The stored media is deleted only after
 * `saved`: on an error or a duplicate the panel may retry or force, and needs it still there.
 * Never rejects: anything unexpected becomes a retryable error, so the caller always gets an answer.
 */
export async function handleUpload(req: UploadRequest, deps: UploadDeps): Promise<SaveResult> {
  try {
    return await run(req, deps);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return { kind: 'error', message: `The upload failed: ${reason}`, retryable: true };
  }
}

async function run(req: UploadRequest, deps: UploadDeps): Promise<SaveResult> {
  const { captureId, payload, settings } = req;
  if (captureId === undefined) {
    if (!payload.url) return error('There is nothing to upload.');
    const { url, ...fields } = payload;
    return deps.upload(settings, { ...fields, url });
  }

  const media = await deps.getMedia(captureId);
  if (!media) return error('The capture is no longer available.');
  const { url: _ignored, ...fields } = payload;
  const result = await deps.upload(
    settings,
    { ...fields, file: media.blob, fileName: media.fileName },
    { onProgress: fraction => deps.progress(captureId, fraction) },
  );
  if (result.kind === 'saved') {
    // The ref is saved; a failed cleanup must not turn that into an error. The 24 h sweep clears the leftover.
    await deps.deleteMedia(captureId).catch(() => {});
  }
  return result;
}
