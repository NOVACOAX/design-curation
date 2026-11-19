// Messages between the extension's contexts. Each union is discriminated on `type`;
// later features add their members here.
import type { SaveFields } from './api.ts';

/** Service worker → content script. `ping` answers whether a content script is listening in the tab. */
export type BgToContent = { type: 'ping' };

/** Content script → service worker. */
export type ContentToBg = { type: 'open-options' };

/** Panel iframe → the content script hosting it. */
export type PanelToHost = { type: 'close' } | { type: 'resize'; height: number };

/** What the panel is opened with. */
export type PanelInit = { tabUrl: string; pageTitle: string; url?: string };

/** Content script host → panel iframe. */
export type HostToPanel = { type: 'init'; init: PanelInit };

/** Service worker or panel → offscreen document. The upload reads its file from the media store by `captureId`. */
export type OffscreenRequest = { type: 'upload'; captureId?: string; payload: SaveFields & { url?: string } };
