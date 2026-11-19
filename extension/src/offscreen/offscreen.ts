// Offscreen document: long uploads (and, later, snapshots and recordings) that need a DOM and must outlive
// the service worker. Only chrome.runtime is available here, so callers send the settings with the request.
import { uploadRef } from '../shared/api.ts';
import { deleteMedia, getMedia } from '../shared/mediaStore.ts';
import type { OffscreenRequest, UploadProgress } from '../shared/messages.ts';
import { handleUpload } from './upload.ts';

function broadcastProgress(captureId: string, fraction: number): void {
  const message: UploadProgress = { type: 'upload-progress', captureId, fraction };
  // Nobody listening (the panel closed) rejects the promise; that's fine.
  chrome.runtime.sendMessage(message).catch(() => {});
}

chrome.runtime.onMessage.addListener((message: OffscreenRequest | { target?: string }, _sender, sendResponse) => {
  if (message.target !== 'offscreen') return;
  const request = message as OffscreenRequest;
  if (request.type === 'upload') {
    void handleUpload(request, { getMedia, deleteMedia, upload: uploadRef, progress: broadcastProgress }).then(sendResponse); // never rejects
    return true;
  }
});
