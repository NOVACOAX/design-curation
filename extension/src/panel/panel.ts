// The save panel: an extension page in an iframe the content script pins to the top right of the page.
// `panelController` holds the panel's behaviour with every chrome/IndexedDB/network call injected, so it runs in
// jsdom; the entry at the bottom wires the real ones when the page loads inside the extension.
import type { Category } from '../../../src/core/categories.ts';
import { detectSource } from '../../../src/capture/detect.ts';
import { fetchMedia } from '../content/fetchMedia.ts';
import { refUrl } from '../shared/api.ts';
import type { SaveFields, SaveResult } from '../shared/api.ts';
import { getCategoryMemory, guessCategory, rememberCategory } from '../shared/categories.ts';
import type { CategoryMemory, SaveKind } from '../shared/categories.ts';
import { fileNameFor } from '../shared/mediaPlan.ts';
import { deleteMedia, putMedia } from '../shared/mediaStore.ts';
import type { HostToPanel, OffscreenRequest, PanelInit, PanelToHost, UploadProgress } from '../shared/messages.ts';
import { getSettings } from '../shared/settings.ts';
import { rememberVideoSitePref } from '../shared/videoPref.ts';
import { buildView, el, mediaPreview, pagePreview } from './panelView.ts';

/** One save as the panel asks for it: a `url`, or the stored media under `captureId`. */
export type PanelSave = SaveFields & { url?: string; captureId?: string };

export type PanelDeps = {
  upload: (save: PanelSave, onProgress: (fraction: number) => void) => Promise<SaveResult>;
  remember: (kind: SaveKind, category: Category) => unknown;
  openRef: (id: number) => unknown;
  post: (message: PanelToHost) => void;
  /** Categories last chosen per kind, for the pre-pick. */
  memory?: CategoryMemory;
  /** The image or video bytes, ready to send, or null when they can't be had. */
  media?: () => Promise<Blob | null>;
  /** Keeps media in the store and returns its capture ID. */
  store?: (blob: Blob) => Promise<string>;
  discard?: (captureId: string) => Promise<void>;
  /** On a site the server knows, how a video was saved (link or file), remembered for next time. */
  rememberVideoChoice?: (choice: 'link' | 'file') => unknown;
};

const SAVED_CLOSE_MS = 3000;

/** How a video save is offered: just the file, the page link or the file (a known site), or link-or-record. */
type VideoMode = 'file' | 'link-or-file' | 'choose';

export function panelController(doc: Document, init: PanelInit, deps: PanelDeps): void {
  const view = buildView(doc);
  const { kind } = init;
  const isMedia = kind === 'image' || kind === 'video';
  let category = guessCategory(kind, init.url ?? init.tabUrl, deps.memory ?? {});
  let captureId = init.captureId;
  let media: 'pending' | 'ready' | 'unavailable' = isMedia && !captureId ? 'pending' : 'ready';
  let videoMode: VideoMode | undefined;
  let videoPick: 'link' | 'file' = init.videoChoice?.primary === 'link' ? 'link' : 'file';
  let busy = false;
  let saved = false;
  let closing = false;

  // --- the category chips
  const showCategory = () => {
    for (const chip of view.chips) chip.setAttribute('aria-pressed', String(chip.dataset.category === category));
  };
  for (const chip of view.chips) {
    chip.addEventListener('click', () => {
      category = chip.dataset.category as Category;
      showCategory();
      view.notes.focus();
    });
  }
  showCategory();

  // --- status line, with optional action buttons after the message
  const setStatus = (message: string, tone: 'error' | '' = '', actions: [string, () => void][] = []) => {
    view.status.className = `status ${tone}`.trim();
    view.status.replaceChildren(
      ...(message ? [el(doc, 'span', {}, [message])] : []),
      ...actions.map(([label, run]) => {
        const button = el(doc, 'button', { type: 'button', class: 'quiet' }, [label]);
        button.addEventListener('click', run);
        return button;
      }),
    );
  };
  const refresh = () => {
    view.save.hidden = view.status.querySelector('button') !== null;
    view.save.disabled = busy || media !== 'ready';
  };

  // --- the preview
  const showPagePreview = () => view.preview.replaceChildren(pagePreview(doc, kind === 'link' ? (init.url ?? '') : init.pageTitle, init.url ?? init.tabUrl));
  if (kind === 'page' || kind === 'link') showPagePreview();

  // --- what a video save sends
  const choiceButton = (label: string, pressed: boolean, run: () => void) => {
    const button = el(doc, 'button', { type: 'button', class: 'option', 'aria-pressed': String(pressed) }, [label]);
    button.addEventListener('click', run);
    return button;
  };
  const showVideoChoice = () => {
    view.choice.hidden = videoMode === 'file';
    if (videoMode === 'choose') {
      view.choice.replaceChildren(
        choiceButton('Save page link', true, () => view.notes.focus()),
        ...(init.videoChoice?.canRecord ? [choiceButton('Record it', false, () => deps.post({ type: 'record-element' }))] : []),
      );
    } else if (videoMode === 'link-or-file') {
      const pick = (choice: 'link' | 'file') => () => {
        videoPick = choice;
        showVideoChoice();
        view.notes.focus();
      };
      view.choice.replaceChildren(
        choiceButton('Save page link', videoPick === 'link', pick('link')),
        choiceButton('Save this file', videoPick === 'file', pick('file')),
      );
    }
  };
  const sendsLink = () => kind === 'page' || kind === 'link' || videoMode === 'choose' || (videoMode === 'link-or-file' && videoPick === 'link');

  /** Task 7 replaces this with a snapshot of the image element's on-screen box. */
  const onImageUnavailable = () => {
    media = 'unavailable';
    setStatus("Couldn't get this image.", 'error');
    refresh();
  };

  // --- getting image or video bytes into the store
  async function prepareMedia(): Promise<void> {
    let blob: Blob | null = null;
    try {
      blob = (await deps.media?.()) ?? null;
      if (blob && deps.store) {
        const id = await deps.store(blob);
        if (closing) {
          void deps.discard?.(id).catch(() => {});
          return;
        }
        captureId = id;
      } else {
        blob = null;
      }
    } catch {
      blob = null;
    }
    if (closing) return;
    if (blob) view.preview.replaceChildren(mediaPreview(doc, blob));
    if (kind === 'image') {
      if (!blob) return onImageUnavailable();
    } else {
      const knownSite = detectSource(init.tabUrl).strategy !== 'website';
      videoMode = !blob ? 'choose' : knownSite ? 'link-or-file' : 'file';
      if (!blob) view.preview.replaceChildren(pagePreview(doc, init.pageTitle, init.tabUrl));
      showVideoChoice();
    }
    media = 'ready';
    setStatus('');
    refresh();
  }

  // --- saving
  function buildSave(force: boolean): PanelSave {
    const note = view.notes.value.trim();
    const save: PanelSave = { category };
    if (note) save.note = note;
    if (force) save.force = true;
    if (sendsLink()) {
      save.url = kind === 'video' ? init.tabUrl : (init.url ?? init.tabUrl);
    } else {
      save.captureId = captureId;
      if (init.pageTitle) save.title = init.pageTitle;
      save.pageUrl = init.tabUrl;
    }
    return save;
  }

  async function save(force = false): Promise<void> {
    if (busy || saved || closing || media !== 'ready') return;
    const request = buildSave(force);
    busy = true;
    setStatus(request.captureId ? 'Uploading…' : 'Saving…');
    view.progress.hidden = false;
    view.progress.classList.toggle('indeterminate', !request.captureId);
    view.bar.style.width = request.captureId ? '0%' : '';
    refresh();
    const result: SaveResult = await deps
      .upload(request, fraction => {
        view.bar.style.width = `${Math.round(fraction * 100)}%`;
      })
      .catch((error: unknown) => ({ kind: 'error', message: `The upload failed: ${error instanceof Error ? error.message : String(error)}`, retryable: true }));
    busy = false;
    view.progress.hidden = true;
    if (result.kind === 'saved') return showSaved(result.id, request);
    if (result.kind === 'duplicate') {
      setStatus(`Already in the library as #${result.id}`, '', [
        ['Open', () => deps.openRef(result.id)],
        ['Save anyway', () => void save(true)],
      ]);
    } else {
      setStatus(result.message, 'error', [['Retry', () => void save(force)]]);
    }
    refresh();
  }

  function showSaved(id: number, request: PanelSave): void {
    saved = true;
    void deps.remember(kind, category);
    if (videoMode === 'link-or-file') void deps.rememberVideoChoice?.(videoPick);
    // A file the offscreen uploader sent is gone from the store; one that stayed behind (a link was saved) goes now.
    if (captureId && !request.captureId) void deps.discard?.(captureId).catch(() => {});
    deps.post({ type: 'saved' });
    const open = el(doc, 'button', { type: 'button', class: 'link' }, ['Open']);
    open.addEventListener('click', () => deps.openRef(id));
    view.form.hidden = true;
    view.choice.hidden = true;
    view.done.hidden = false;
    view.done.replaceChildren(`Saved · #${id} · `, open);
    doc.body.classList.add('saved');
    setTimeout(() => deps.post({ type: 'close' }), SAVED_CLOSE_MS);
  }

  /** Closes without saving. Media nobody saved is thrown away; an upload in flight finishes on its own. */
  async function close(): Promise<void> {
    if (closing) return;
    closing = true;
    if (captureId && !saved && !busy) await deps.discard?.(captureId).catch(() => {});
    deps.post({ type: 'close' });
  }

  view.save.addEventListener('click', () => void save());
  view.close.addEventListener('click', () => void close());
  view.notes.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void save();
  });
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      void close();
    }
  });

  if (media === 'pending') {
    setStatus(kind === 'image' ? 'Getting the image…' : 'Getting the video…');
    void prepareMedia();
  }
  refresh();
  view.notes.focus();
}

const SERVER_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/**
 * The image or video bytes to send. Tries what the page fetched, then a fetch under the extension (which CORS
 * doesn't stop). An image the server can't take, or one the plan says to convert, becomes a PNG; a "video" that
 * isn't video/* (an HLS/DASH playlist, an HTML page) doesn't count. Null when nothing usable came back.
 */
export async function resolveMedia(
  source: { kind: 'image' | 'video'; fromPage: Blob | null; url?: string; convertToPng?: boolean },
  io: { fetch: (url: string) => Promise<Blob | null>; toPng: (blob: Blob) => Promise<Blob | null> },
): Promise<Blob | null> {
  const usable = async (blob: Blob | null): Promise<Blob | null> => {
    if (!blob) return null;
    if (source.kind === 'video') return blob.type.startsWith('video/') ? blob : null;
    if (SERVER_IMAGE_TYPES.has(blob.type) && !source.convertToPng) return blob;
    return io.toPng(blob);
  };
  return (await usable(source.fromPage)) ?? (source.url ? usable(await io.fetch(source.url)) : null);
}

/** Draws an image to a canvas and re-encodes it as PNG. Null when the browser can't decode it. */
async function toPng(blob: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    // An SVG with no size of its own reports 0; fall back to the default replaced-element size.
    canvas.width = img.naturalWidth || 300;
    canvas.height = img.naturalHeight || 150;
    canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

const uploadError = (message: string): SaveResult => ({ kind: 'error', message, retryable: true });

/** Ruling R9: the panel reads the settings itself and hands the upload to the offscreen document. */
async function uploadViaOffscreen(save: PanelSave, onProgress: (fraction: number) => void): Promise<SaveResult> {
  const settings = await getSettings();
  if (!settings) return uploadError('Set the server address and token in the extension settings first.');
  const ready = (await chrome.runtime.sendMessage({ type: 'ensure-offscreen' }).catch(() => null)) as { ok?: boolean } | null;
  if (!ready?.ok) return uploadError("Couldn't start the uploader. Try again.");

  const { captureId, ...payload } = save;
  const onMessage = (message: UploadProgress | { type?: string }) => {
    if (message.type === 'upload-progress' && 'captureId' in message && message.captureId === captureId) onProgress(message.fraction);
  };
  chrome.runtime.onMessage.addListener(onMessage);
  try {
    const request: OffscreenRequest = { target: 'offscreen', type: 'upload', settings, payload, ...(captureId ? { captureId } : {}) };
    const result = (await chrome.runtime.sendMessage(request)) as SaveResult | undefined;
    return result ?? uploadError('The uploader stopped before answering. Try again.');
  } catch (error) {
    return uploadError(`The upload failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    chrome.runtime.onMessage.removeListener(onMessage);
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** Runs when panel.html loads in the extension: waits for the host's `init`, then mounts the panel. */
function boot(): void {
  let hostOrigin = '*';
  let started = false;
  // Only lifecycle messages go to the host, never settings: the page sees them too.
  const post = (message: PanelToHost) => window.parent.postMessage(message, hostOrigin);
  let fromHost: (blob: Blob | null) => void = () => {};
  const hostMedia = new Promise<Blob | null>(resolve => (fromHost = resolve));

  async function start(init: PanelInit): Promise<void> {
    const host = hostnameOf(init.tabUrl);
    const mediaKind = init.kind === 'video' ? 'video' : 'image';
    panelController(document, init, {
      upload: uploadViaOffscreen,
      remember: rememberCategory,
      openRef: async id => {
        const settings = await getSettings();
        if (settings) await chrome.tabs.create({ url: refUrl(settings, id) });
      },
      post,
      memory: await getCategoryMemory().catch(() => ({})),
      media: async () =>
        resolveMedia(
          {
            kind: mediaKind,
            fromPage: await hostMedia,
            url: init.kind === 'video' ? init.videoChoice?.fileUrl : init.fetchUrl,
            convertToPng: init.convertToPng,
          },
          { fetch: fetchMedia, toPng },
        ),
      store: async blob => {
        const id = crypto.randomUUID();
        await putMedia({ id, blob, mime: blob.type, fileName: fileNameFor(mediaKind, host, blob.type, new Date()) });
        return id;
      },
      discard: deleteMedia,
      rememberVideoChoice: choice => rememberVideoSitePref(host, choice),
    });
    const panel = document.querySelector('.panel');
    if (panel) {
      new ResizeObserver(() => post({ type: 'resize', height: Math.ceil(panel.getBoundingClientRect().height) })).observe(panel);
    }
  }

  window.addEventListener('message', (event: MessageEvent<HostToPanel>) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (message?.type === 'init' && !started) {
      started = true;
      if (event.origin !== 'null') hostOrigin = event.origin;
      void start(message.init);
    } else if (message?.type === 'media') {
      fromHost(message.blob instanceof Blob ? message.blob : null);
    } else if (message?.type === 'focus') {
      document.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')?.focus();
    }
  });
  post({ type: 'ready' });
}

if (typeof chrome !== 'undefined' && chrome.runtime?.id) boot();
