// Offscreen document: long uploads, snapshot crops and recordings that need a DOM and must outlive the service
// worker. Only chrome.runtime is available here, so callers send the settings with the request.
import { uploadRef } from '../shared/api.ts';
import type { Rect } from '../shared/geometry.ts';
import { deleteMedia, getMedia, putMedia } from '../shared/mediaStore.ts';
import type { OffscreenRequest, RecordFinished, UploadProgress } from '../shared/messages.ts';
import { captureTab, createRecorder } from './recorder.ts';
import { handleSnapshot } from './snapshot.ts';
import type { Decoded } from './snapshot.ts';
import { handleUpload } from './upload.ts';

function broadcastProgress(captureId: string, fraction: number): void {
  const message: UploadProgress = { type: 'upload-progress', captureId, fraction };
  // Nobody listening (the panel closed) rejects the promise; that's fine.
  chrome.runtime.sendMessage(message).catch(() => {});
}

async function decode(dataUrl: string): Promise<Decoded> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
}

async function encode(image: Decoded, crop: Rect): Promise<Blob | null> {
  const canvas = new OffscreenCanvas(crop.width, crop.height);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.drawImage(image.source, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
  return canvas.convertToBlob({ type: 'image/png' });
}

const recorder = createRecorder({
  capture: captureTab,
  putMedia,
  newId: () => crypto.randomUUID(),
  now: () => new Date(),
  setTimer: (fire, ms) => setTimeout(fire, ms),
  clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  finished: (tabId, result) => {
    const message: RecordFinished = { type: 'record-finished', tabId, result };
    // The worker wakes for this. If it can't be reached the clip stays in the store until the 24 h sweep.
    chrome.runtime.sendMessage(message).catch(error => console.error('Design Curation: the recording result went nowhere', error));
  },
});

chrome.runtime.onMessage.addListener((message: OffscreenRequest | { target?: string }, _sender, sendResponse) => {
  if (message.target !== 'offscreen') return;
  const request = message as OffscreenRequest;
  if (request.type === 'upload') {
    void handleUpload(request, { getMedia, deleteMedia, upload: uploadRef, progress: broadcastProgress }).then(sendResponse); // never rejects
    return true;
  }
  if (request.type === 'snapshot') {
    const deps = { decode, encode, putMedia, newId: () => crypto.randomUUID(), now: () => new Date() };
    void handleSnapshot(request, deps).then(sendResponse); // never rejects
    return true;
  }
  if (request.type === 'record') {
    void recorder.start(request).then(sendResponse); // never rejects
    return true;
  }
  if (request.type === 'record-stop') {
    void recorder.stop(request.reason);
    sendResponse({ ok: true });
  }
  if (request.type === 'record-status') sendResponse({ recording: recorder.recording() });
});
