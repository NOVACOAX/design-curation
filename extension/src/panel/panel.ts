// The save panel: an extension page in an iframe the content script pins to the top right of the page.
// `panelController` holds the panel's behaviour with every chrome/IndexedDB/network call injected, so it runs in
// jsdom; the entry at the bottom wires the real ones when the page loads inside the extension.
import type { Category } from '../../../src/core/categories.ts';
import { detectSource } from '../../../src/capture/detect.ts';
import { fetchMedia } from '../content/fetchMedia.ts';
import { findRefs, lookupRef, refUrl } from '../shared/api.ts';
import type { RecentRef, SaveFields, SaveResult } from '../shared/api.ts';
import { getCategoryMemory, guessCategory, rememberCategory } from '../shared/categories.ts';
import type { CategoryMemory, SaveKind } from '../shared/categories.ts';
import { fileNameFor } from '../shared/mediaPlan.ts';
import { deleteMedia, getMedia, putMedia } from '../shared/mediaStore.ts';
import type { HostToPanel, OffscreenRequest, PageToBg, PanelCarry, PanelInit, PanelToHost, UploadProgress } from '../shared/messages.ts';
import { defaultTarget, forgetSave, getRecentSaves, hostOf, rememberSave } from '../shared/recentSaves.ts';
import type { RecentSave } from '../shared/recentSaves.ts';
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
  /** The media already in the store under `init.captureId` (a snapshot or recording), for the preview. */
  loadCapture?: (captureId: string) => Promise<Blob | null>;
  /** On a site the server knows, how a video was saved (link or file), remembered for next time. */
  rememberVideoChoice?: (choice: 'link' | 'file') => unknown;
  /** Hands the notes and category to the worker for the snapshot or recording panel that replaces this one. */
  carry?: (carry: PanelCarry & { for: 'image' | 'recording' }) => Promise<unknown>;
  /** The library's refs matching a search (the newest for an empty one), offered under "Save to". */
  findRefs?: (query: string) => Promise<RecentRef[]>;
  /** A ref as the library has it now: null when it was deleted, undefined when the library couldn't say. */
  lookupRef?: (id: number) => Promise<RecentRef | null | undefined>;
  /** Forgets a remembered ref that turned out to be deleted. */
  forgetSave?: (id: number) => unknown;
  /** The refs this extension saved to lately, newest first: the last one from this site is picked for its next page. */
  recentSaves?: RecentSave[];
  /** Remembers the ref a save made or went into. */
  rememberSave?: (save: RecentSave) => unknown;
  now?: () => number;
};

const SAVED_CLOSE_MS = 3000;

/** How a video save is offered: just the file, the page link or the file (a known site), or link-or-record. */
type VideoMode = 'file' | 'link-or-file' | 'choose';

export function panelController(doc: Document, init: PanelInit, deps: PanelDeps): void {
  const view = buildView(doc);
  const { kind } = init;
  const isMedia = kind === 'image' || kind === 'video';
  let category = init.carry?.category ?? guessCategory(kind, init.url ?? init.tabUrl, deps.memory ?? {});
  let captureId = init.captureId;
  let media: 'pending' | 'ready' | 'unavailable' = isMedia && !captureId ? 'pending' : 'ready';
  let videoMode: VideoMode | undefined;
  let videoPick: 'link' | 'file' = init.videoChoice?.primary === 'link' ? 'link' : 'file';
  let busy = false;
  let saved = false;
  let closing = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  /** Storage writes after a save are best-effort: failing to remember must not surface as an unhandled rejection. */
  const quietly = (work: () => unknown) => void Promise.resolve().then(work).catch(() => {});
  /** Opens a ref in the app; a failure (no settings) is shown, and keeps a saved panel open so it can be read. */
  const openRef = (id: number) => {
    const fail = (error: unknown) => {
      clearTimeout(closeTimer);
      doc.body.classList.remove('saved');
      view.notice.textContent = error instanceof Error ? error.message : String(error);
      view.notice.hidden = false;
    };
    try {
      void Promise.resolve(deps.openRef(id)).catch(fail);
    } catch (error) {
      fail(error);
    }
  };

  // --- where the save goes: a new ref, or into a ref found by searching the library
  let target: RecentRef | null = null;
  let results: RecentRef[] = [];
  let active = 0;
  let listOpen = false;
  let searches = 0;
  const into = (): number | undefined => target?.id;
  const label = (ref: RecentRef) => `#${ref.id} · ${ref.title}`;
  const showTarget = () => {
    view.picker.dataset.target = target ? String(target.id) : '';
    if (!listOpen) view.target.value = target ? label(target) : '';
    // A save added to a ref takes that ref's category, so the chips only matter for a new ref.
    view.chipRow.hidden = target !== null;
    view.notes.placeholder = target ? 'Note on this item (optional)' : 'Notes (optional)';
  };
  /** The list: "New ref", then the refs found. */
  const showList = () => {
    const entries = [null, ...results];
    active = Math.min(active, entries.length - 1);
    view.targetList.replaceChildren(...entries.map((ref, i) => {
      const option = el(doc, 'li', { id: `target-option-${i}`, role: 'option', class: 'target-option', 'aria-selected': String(i === active) }, [
        ref ? label(ref) : 'New ref',
      ]);
      // mousedown, not click: the search box must not lose focus (and close the list) first.
      option.addEventListener('mousedown', event => {
        event.preventDefault();
        choose(ref);
      });
      return option;
    }));
    view.targetList.hidden = !listOpen;
    view.target.setAttribute('aria-expanded', String(listOpen));
    if (listOpen) view.target.setAttribute('aria-activedescendant', `target-option-${active}`);
    else view.target.removeAttribute('aria-activedescendant');
  };
  const closeList = () => {
    listOpen = false;
    showList();
    showTarget();
  };
  function choose(ref: RecentRef | null): void {
    target = ref;
    closeList();
    view.notes.focus();
  }
  async function search(query: string): Promise<void> {
    const mine = ++searches;
    // A number ("12" or "#12") also finds that ref itself, which the text search doesn't.
    const number = /^#?(\d+)$/.exec(query.trim());
    const [found, byNumber] = await Promise.all([
      (deps.findRefs?.(query) ?? Promise.resolve([])).catch(() => [] as RecentRef[]),
      number ? (deps.lookupRef?.(Number(number[1])) ?? Promise.resolve(undefined)).catch(() => undefined) : undefined,
    ]);
    if (mine !== searches || saved) return;
    results = byNumber ? [byNumber, ...found.filter(ref => ref.id !== byNumber.id)].slice(0, 6) : found;
    // Typing aims at the first match; an empty search starts on the ref already chosen (or New ref).
    active = query.trim() ? (results.length ? 1 : 0) : Math.max(0, results.findIndex(ref => ref.id === target?.id) + 1);
    showList();
  }
  view.target.addEventListener('focus', () => {
    listOpen = true;
    view.target.select();
    void search('');
  });
  view.target.addEventListener('input', () => {
    listOpen = true;
    void search(view.target.value.startsWith('#') && target && view.target.value === label(target) ? '' : view.target.value);
  });
  view.target.addEventListener('blur', closeList);
  view.target.addEventListener('keydown', event => {
    const count = results.length + 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!listOpen) {
        listOpen = true;
        void search(view.target.value);
        return;
      }
      active = (active + (event.key === 'ArrowDown' ? 1 : count - 1)) % count;
      showList();
    } else if (event.key === 'Enter' && listOpen) {
      // Picks the highlighted entry; Enter in the notes is what saves.
      event.preventDefault();
      event.stopPropagation();
      choose(active === 0 ? null : (results[active - 1] ?? null));
    } else if (event.key === 'Escape' && listOpen) {
      // Closes the list, not the panel.
      event.preventDefault();
      event.stopPropagation();
      closeList();
    }
  });

  // The ref a replaced panel was adding to comes first; else the last ref saved from this site, for its next page.
  // A remembered ref may have been deleted since, so it's checked with the library before it's kept.
  const preselect = init.carry?.into ?? defaultTarget(deps.recentSaves ?? [], { kind, tabUrl: init.tabUrl }, (deps.now ?? Date.now)());
  if (preselect !== null) {
    target = { id: preselect, title: `Ref #${preselect}` };
    void (async () => {
      const found = await (deps.lookupRef?.(preselect) ?? Promise.resolve(undefined)).catch(() => undefined);
      if (target?.id !== preselect || saved) return;
      if (found === null) {
        target = null;
        quietly(() => deps.forgetSave?.(preselect));
      } else if (found) {
        target = found;
      }
      showTarget();
    })();
  }
  showTarget();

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
        ...(init.videoChoice?.canRecord ? [choiceButton('Record it', false, () => replaceWith('record-element'))] : []),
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

  /**
   * The host closes this panel and opens a snapshot or recording panel instead. The notes and category go to the
   * worker first, never in the message to the host, which the page can read; losing them must not block the swap.
   */
  function replaceWith(message: 'snapshot-element' | 'record-element'): void {
    if (closing) return;
    closing = true;
    const target = into();
    const carry = {
      note: view.notes.value,
      category,
      ...(target !== undefined && { into: target }),
      for: message === 'record-element' ? ('recording' as const) : ('image' as const),
    };
    void Promise.resolve()
      .then(() => deps.carry?.(carry))
      .catch(() => {})
      .then(() => deps.post({ type: message }));
  }

  /** An image that is on screen is snapshotted instead: the host closes this panel and opens one for the shot. */
  const onImageUnavailable = () => {
    if (init.canSnapshot) return replaceWith('snapshot-element');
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
    const target = into();
    if (target !== undefined) save.into = target;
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
    if (result.kind === 'duplicate' && request.into !== undefined) {
      setStatus(`Already in #${result.id}`, '', [['Open', () => openRef(result.id)]]);
    } else if (result.kind === 'duplicate') {
      setStatus(`Already in the library as #${result.id}`, '', [
        ['Open', () => openRef(result.id)],
        ['Save anyway', () => void save(true)],
      ]);
    } else {
      // Retry only when sending the same thing again could work; otherwise Save stays for after a settings fix.
      setStatus(result.message, 'error', result.retryable ? [['Retry', () => void save(force)]] : []);
    }
    refresh();
  }

  function showSaved(id: number, request: PanelSave): void {
    saved = true;
    if (request.into === undefined) quietly(() => deps.remember(kind, category));
    quietly(() => deps.rememberSave?.({ id, host: hostOf(init.tabUrl), at: (deps.now ?? Date.now)() }));
    if (videoMode === 'link-or-file') quietly(() => deps.rememberVideoChoice?.(videoPick));
    // A file the offscreen uploader sent is gone from the store; one that stayed behind (a link was saved) goes now.
    if (captureId && !request.captureId) void deps.discard?.(captureId).catch(() => {});
    deps.post({ type: 'saved' });
    const open = el(doc, 'button', { type: 'button', class: 'link' }, ['Open']);
    open.addEventListener('click', () => openRef(id));
    view.form.hidden = true;
    view.choice.hidden = true;
    view.done.hidden = false;
    view.done.replaceChildren(request.into !== undefined ? `Added to #${id} · ` : `Saved · #${id} · `, open);
    doc.body.classList.add('saved');
    closeTimer = setTimeout(() => deps.post({ type: 'close' }), SAVED_CLOSE_MS);
  }

  /**
   * Closes without saving, throwing away media nobody saved. Ignored while an upload runs: the user must see whether
   * it saved, and keep his notes if it didn't.
   */
  async function close(): Promise<void> {
    if (closing || busy) return;
    closing = true;
    clearTimeout(closeTimer);
    if (captureId && !saved) await deps.discard?.(captureId).catch(() => {});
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

  // --- the preview of a capture already in the store. Save doesn't wait for it; a capture that's gone can't be saved.
  async function showStoredCapture(id: string, load: (id: string) => Promise<Blob | null>): Promise<void> {
    const blob = await load(id).catch(() => null);
    if (closing || saved) return;
    if (blob) {
      view.preview.replaceChildren(mediaPreview(doc, blob));
    } else if (!busy) {
      media = 'unavailable';
      setStatus('The capture is no longer available. Close this and take it again.', 'error');
      refresh();
    }
  }
  if (init.captureId && deps.loadCapture) void showStoredCapture(init.captureId, deps.loadCapture);

  if (media === 'pending') {
    setStatus(kind === 'image' ? 'Getting the image…' : 'Getting the video…');
    void prepareMedia();
  }
  if (init.carry?.note) view.notes.value = init.carry.note;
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

/** How long an upload may go with neither progress nor an answer before the panel gives up waiting. */
export const UPLOAD_STALL_MS = 60_000;

/**
 * Settles with `answer`, or with `stalled` once `stallMs` pass with neither an answer nor a call to `activity()`.
 * Rejects if `answer` does.
 */
export function answerOrStall<T>(answer: Promise<T>, stallMs: number, stalled: T): { result: Promise<T>; activity: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish: (value: T) => void = () => {};
  const result = new Promise<T>((resolve, reject) => {
    finish = resolve;
    answer.then(resolve, reject);
  }).finally(() => clearTimeout(timer));
  const activity = () => {
    clearTimeout(timer);
    timer = setTimeout(() => finish(stalled), stallMs);
  };
  activity();
  return { result, activity };
}

/** Ruling R9: the panel reads the settings itself and hands the upload to the offscreen document. */
async function uploadViaOffscreen(save: PanelSave, onProgress: (fraction: number) => void): Promise<SaveResult> {
  const settings = await getSettings();
  if (!settings) return uploadError('Set the server address and token in the extension settings first.');
  const ready = (await chrome.runtime.sendMessage({ type: 'ensure-offscreen' }).catch(() => null)) as { ok?: boolean } | null;
  if (!ready?.ok) return uploadError("Couldn't start the uploader. Try again.");

  const { captureId, ...payload } = save;
  const request: OffscreenRequest = { target: 'offscreen', type: 'upload', settings, payload, ...(captureId ? { captureId } : {}) };
  // A dead offscreen document must not leave the panel stuck: the busy panel can't be closed until this settles.
  const watch = answerOrStall<SaveResult | undefined>(
    chrome.runtime.sendMessage(request) as Promise<SaveResult | undefined>,
    UPLOAD_STALL_MS,
    uploadError('The uploader stopped answering. Try again.'),
  );
  const onMessage = (message: UploadProgress | { type?: string }) => {
    if (message.type === 'upload-progress' && 'captureId' in message && message.captureId === captureId) {
      watch.activity();
      onProgress(message.fraction);
    }
  };
  chrome.runtime.onMessage.addListener(onMessage);
  try {
    const result = await watch.result;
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

/** The panel's line back to the content script that opened it. */
export type HostChannel = {
  post: (message: PanelToHost) => void;
  /** The bytes the page fetched, once the host sends them (null when it couldn't). */
  hostMedia: Promise<Blob | null>;
};

export type BootEnv = {
  win: Window;
  doc: Document;
  /** From the iframe URL's fragment; only the content script that registered the init knows it. */
  nonce: string;
  /** Claims the init the content script registered with the service worker. Null when there is none. */
  requestInit: (nonce: string) => Promise<PanelInit | null>;
  /** The embedding page's origin as the browser reports it (`location.ancestorOrigins[0]`); 'null' when opaque. */
  parentOrigin?: string;
  /** The controller's dependencies, built only once the init is verified (they can fetch and store). */
  deps: (init: PanelInit, channel: HostChannel) => PanelDeps | Promise<PanelDeps>;
};

/**
 * Where the panel's lifecycle messages go: the tab's origin, or '*' when the page's origin is opaque (a CSP-sandboxed
 * page), where no named origin would ever match. They carry no nonce, token or settings, so '*' leaks nothing.
 */
export function hostTargetOrigin(tabUrl: string, parentOrigin: string | undefined): string {
  if (parentOrigin === 'null') return '*';
  try {
    const origin = new URL(tabUrl).origin;
    return origin === 'null' ? '*' : origin;
  } catch {
    return '*';
  }
}

/**
 * Mounts the panel, trusting nothing the page could send (ruling R10). The init comes from the service worker
 * under the nonce in the panel's URL; host messages count only from the parent window and with that nonce.
 * Without a verified init it shows a dead panel that can only close: no fetch, no store, no save.
 */
export async function bootPanel(env: BootEnv): Promise<HostChannel | null> {
  const { win, doc, nonce } = env;
  let fromHost: (blob: Blob | null) => void = () => {};
  const hostMedia = new Promise<Blob | null>(resolve => (fromHost = resolve));
  const listener = (event: MessageEvent) => {
    if (event.source !== win.parent) return;
    const message = event.data as HostToPanel | undefined;
    if (!nonce || message?.nonce !== nonce) return;
    if (message.type === 'media') fromHost(message.blob instanceof Blob ? message.blob : null);
    else if (message.type === 'focus') doc.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')?.focus();
  };
  win.addEventListener('message', listener);

  const init = nonce ? await env.requestInit(nonce).catch(() => null) : null;
  if (!init) {
    win.removeEventListener('message', listener);
    showDeadPanel(win, doc);
    return null;
  }

  const origin = hostTargetOrigin(init.tabUrl, env.parentOrigin);
  // Only lifecycle messages go to the host, never settings or the nonce: the page sees them too.
  const channel: HostChannel = { post: message => win.parent.postMessage(message, origin), hostMedia };
  panelController(doc, init, await env.deps(init, channel));
  return channel;
}

/** What a panel shows when it has no verified save behind it (opened by a page, or the init was already claimed). */
function showDeadPanel(win: Window, doc: Document): void {
  const close = el(doc, 'button', { type: 'button', class: 'close', 'aria-label': 'Close' }, ['×']);
  close.addEventListener('click', () => win.parent.postMessage({ type: 'close' } satisfies PanelToHost, '*'));
  doc.body.append(
    el(doc, 'main', { class: 'panel' }, [
      el(doc, 'header', { class: 'head' }, [el(doc, 'h1', { class: 'panel-title' }, ['Add to Design Curation']), close]),
      el(doc, 'p', { class: 'notice' }, ['This panel has no save behind it. Close it and start the save again.']),
    ]),
  );
}

/** The real dependencies: the media store, the offscreen uploader and chrome.storage. Also used by save.html. */
export async function realDeps(init: PanelInit, channel: HostChannel): Promise<PanelDeps> {
  const host = hostnameOf(init.tabUrl);
  const mediaKind = init.kind === 'video' ? 'video' : 'image';
  return {
    upload: uploadViaOffscreen,
    remember: rememberCategory,
    openRef: async id => {
      const settings = await getSettings();
      if (!settings) throw new Error('Set the server address and token in the extension settings to open refs.');
      await chrome.tabs.create({ url: refUrl(settings, id) });
    },
    post: channel.post,
    memory: await getCategoryMemory().catch(() => ({})),
    media: async () =>
      resolveMedia(
        {
          kind: mediaKind,
          fromPage: await channel.hostMedia,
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
    loadCapture: async id => (await getMedia(id))?.blob ?? null,
    rememberVideoChoice: choice => rememberVideoSitePref(host, choice),
    carry: carry => chrome.runtime.sendMessage({ type: 'panel-carry', ...carry } satisfies PageToBg),
    findRefs: async query => {
      const settings = await getSettings();
      return settings ? findRefs(settings, query) : [];
    },
    lookupRef: async id => {
      const settings = await getSettings();
      return settings ? lookupRef(settings, id) : undefined;
    },
    forgetSave,
    recentSaves: await getRecentSaves().catch(() => []),
    rememberSave,
  };
}

/** Runs when panel.html loads in the extension. */
async function boot(): Promise<void> {
  const channel = await bootPanel({
    win: window,
    doc: document,
    nonce: location.hash.slice(1),
    parentOrigin: location.ancestorOrigins?.item(0) ?? undefined,
    requestInit: async nonce => {
      const message: PageToBg = { type: 'panel-init', nonce };
      const reply = (await chrome.runtime.sendMessage(message)) as { init?: PanelInit | null } | undefined;
      return reply?.init ?? null;
    },
    deps: realDeps,
  });
  const panel = document.querySelector('.panel');
  if (channel && panel) {
    new ResizeObserver(() => channel.post({ type: 'resize', height: Math.ceil(panel.getBoundingClientRect().height) })).observe(panel);
  }
}

// save.html imports this module for the controller; only panel.html boots the in-page panel.
if (typeof chrome !== 'undefined' && chrome.runtime?.id && location.pathname.endsWith('/panel.html')) void boot();
