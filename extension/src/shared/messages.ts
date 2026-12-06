// Messages between the extension's contexts. Each union is discriminated on `type`;
// later features add their members here.
import type { Category } from '../../../src/core/categories.ts';
import type { SaveFields } from './api.ts';
import type { SaveKind } from './categories.ts';
import type { Rect, Viewport } from './geometry.ts';
import type { Settings } from './settings.ts';

/**
 * Why a recording stopped. `stop` and `escape` come from the user; `resize` is the window or zoom changing (the crop would be
 * wrong); `cap` is the 2 minute limit; `tab-closed` and `navigated` are the tab going away under it.
 */
export type RecordStopReason = 'stop' | 'escape' | 'resize' | 'cap' | 'tab-closed' | 'navigated';

/** The 2 minute cap. The offscreen recorder stops itself here; the worker also uses it to spot a stale lock. */
export const RECORDING_CAP_MS = 120_000;

/** How a recording went: the clip now in the media store, or why there is none. */
export type RecordingResult =
  | { ok: true; captureId: string; mime: string; fileName: string; durationMs: number; reason: RecordStopReason }
  | { ok: false; message: string };

/** The answer to starting a recording. Only `ok: true` means a recorder is running, so a frame may be shown. */
export type RecordStartReply = { ok: true } | { ok: false; message: string };

/**
 * Service worker → content script. `ping` answers whether a content script is listening in the tab.
 * `start` begins a save: `srcUrl` is the right-clicked image or video, `linkUrl` the right-clicked link.
 * `recording-finished` ends this tab's recording; the content script answers `{ handled: true }` only when it is
 * still showing that recording, and otherwise the worker opens save.html for the clip.
 */
export type BgToContent =
  | { type: 'ping' }
  | { type: 'start'; kind: SaveKind; srcUrl?: string; linkUrl?: string }
  | { type: 'recording-finished'; result: RecordingResult };

/**
 * Content script → service worker. `panel-register` hands the worker the init for a panel about to open, under a
 * random nonce that only the content script and the panel's own URL know (ruling R10). `snapshot` asks for the
 * visible tab cropped to `rect` (CSS px, in a `viewport` of `innerWidth` × `innerHeight`); the content script
 * has already removed its overlays. The worker answers with a `SnapshotReply`. `notify` shows a failure the page
 * has nowhere else to show. `record-start` asks for a recording of `rect` and is answered with a
 * `RecordStartReply` (`dpr` only sizes the capture; the crop scale comes from the frames); `record-stop` ends it. `carry-drop` says a panel's replacement (a snapshot or recording) ended
 * without a panel, so the notes it carried are thrown away.
 */
export type ContentToBg =
  | { type: 'open-options' }
  | { type: 'panel-register'; nonce: string; init: PanelInit }
  | { type: 'snapshot'; rect: Rect; viewport: Viewport }
  | { type: 'notify'; message: string }
  | { type: 'record-start'; rect: Rect; viewport: Viewport; dpr: number; host: string }
  | { type: 'record-stop'; reason: 'stop' | 'escape' | 'resize' }
  | { type: 'carry-drop' };

/** How a snapshot went: the PNG now in the media store, or why there is none. */
export type SnapshotReply = { ok: true; captureId: string; mime: 'image/png'; fileName: string } | { ok: false; message: string };

/** A right-clicked video, as the content script found it. `primary: 'choose'` means the file can't be had. */
export type VideoChoice = { fileUrl?: string; canRecord: boolean; primary: 'link' | 'file' | 'choose' };

/**
 * What the panel is opened with. `url` is what a page or link save sends. An image's bytes come from `fetchUrl`
 * and a video's from `videoChoice.fileUrl`: the host sends what the page could fetch, and the panel fetches them
 * itself when the page couldn't. `captureId` is media already in the store (snapshots and recordings).
 * `canSnapshot` says an image that can't be had is on screen, so the panel can ask for a snapshot of it instead.
 */
export type PanelInit = {
  kind: SaveKind;
  tabUrl: string;
  pageTitle: string;
  url?: string;
  fetchUrl?: string;
  convertToPng?: boolean;
  captureId?: string;
  mime?: string;
  videoChoice?: VideoChoice;
  canSnapshot?: boolean;
  /** What the user had typed and picked in the panel this one replaces (an image now a snapshot, a video now recorded). */
  carry?: PanelCarry;
};

/** A panel's notes and category, kept by the worker while a snapshot or recording replaces that panel. */
/** `into`: the ref the replaced panel was set to add the save to, when not a new one. */
export type PanelCarry = { note: string; category: Category; into?: number };

/**
 * Panel iframe → the content script hosting it. Seen by the page too, so never anything secret (nor the nonce).
 * `record-element` and `snapshot-element` close the panel and capture the right-clicked video or image instead.
 */
export type PanelToHost =
  | { type: 'close' }
  | { type: 'resize'; height: number }
  | { type: 'record-element' }
  | { type: 'snapshot-element' }
  | { type: 'saved' };

/**
 * Content script host → panel iframe. Each carries the panel's nonce; the panel drops anything without it. The panel
 * gets its init from the service worker, never from a message. For an image or video save the host sends one
 * `media` message once the iframe has loaded: the bytes the page fetched, or null when it couldn't.
 */
export type HostToPanel = { type: 'media'; nonce: string; blob: Blob | null } | { type: 'focus'; nonce: string };

/**
 * Extension page → service worker. `popup-action` runs one of the popup's buttons on its tab, like a menu item.
 * `panel-init` is the panel claiming the init registered under its nonce; the worker answers `{ init }` once.
 * `panel-carry` is a panel about to be replaced by a snapshot (`for: 'image'`) or a recording handing over its notes
 * and category, which the next panel of that kind in the tab is opened with (ruling R14).
 */
export type PageToBg =
  | { type: 'ensure-offscreen' }
  | { type: 'popup-action'; kind: SaveKind; tabId: number }
  | { type: 'panel-init'; nonce: string }
  | ({ type: 'panel-carry'; for: 'image' | 'recording' } & PanelCarry);

/**
 * Anything sent to the offscreen document carries `target: 'offscreen'`; its listener ignores the rest and the
 * service worker ignores these. The offscreen document has no chrome.storage, so an upload carries the settings.
 * The upload reads its file from the media store by `captureId`; without one, `payload.url` is what gets saved.
 * A `snapshot` crops the captured tab (`dataUrl`) to `rect`, scaled by the image's width over `viewport.width`,
 * stores the PNG and answers a `SnapshotReply`; `host` (a bare hostname) names the file.
 * A `record` opens the tab stream `streamId` and records `rect` of it, answering a `RecordStartReply` once it runs;
 * `record-stop` ends it, and the result comes back later as a `RecordFinished`. `record-status` answers
 * `{ recording: boolean }`: whether this document has a recorder starting or running.
 */
export type OffscreenRequest =
  | {
      target: 'offscreen';
      type: 'upload';
      settings: Settings;
      captureId?: string;
      payload: SaveFields & { url?: string };
    }
  | { target: 'offscreen'; type: 'snapshot'; dataUrl: string; rect: Rect; viewport: Viewport; host: string }
  | { target: 'offscreen'; type: 'record'; streamId: string; rect: Rect; viewport: Viewport; dpr: number; host: string; tabId: number }
  | { target: 'offscreen'; type: 'record-stop'; reason: RecordStopReason }
  | { target: 'offscreen'; type: 'record-status' };

/** Offscreen document → service worker, whenever a recording ends: the clip (or why not) for tab `tabId`. */
export type RecordFinished = { type: 'record-finished'; tabId: number; result: RecordingResult };

/** Offscreen document → whoever is listening (the panel). Broadcast while an upload with a `captureId` runs. */
export type UploadProgress = { type: 'upload-progress'; captureId: string; fraction: number };
