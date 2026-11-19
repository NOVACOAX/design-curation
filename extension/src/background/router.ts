// The service worker's message routing: who may send what, and where it goes. Every message from the content
// script, the extension's pages and the offscreen document arrives here. Kept apart from main.ts, with the chrome
// calls injected, so the sender checks can be tested.
import type { SaveKind } from '../shared/categories.ts';
import type { Rect, Viewport } from '../shared/geometry.ts';
import type { ContentToBg, PageToBg, PanelInit, RecordFinished, RecordingResult, RecordStartReply, SnapshotReply } from '../shared/messages.ts';
import type { Carry } from './panelInits.ts';

type RecordStart = Extract<ContentToBg, { type: 'record-start' }>;

/** Who sent a message: the tab (for a content script or a page framed in a tab) and the sending frame's URL. */
export type Sender = { tab?: chrome.tabs.Tab; url?: string };

export type RouterDeps = {
  /** `chrome.runtime.getURL`. */
  extensionUrl: (path: string) => string;
  openOptions: () => void;
  registerPanel: (nonce: string, init: PanelInit, tabId: number) => Promise<boolean>;
  snapshot: (tab: chrome.tabs.Tab, rect: Rect, viewport: Viewport) => Promise<SnapshotReply>;
  notify: (message: string) => void;
  startRecording: (tab: { id: number; url?: string; title?: string }, request: RecordStart) => Promise<RecordStartReply>;
  stopRecording: (tabId: number, reason: 'stop' | 'escape' | 'resize') => Promise<void>;
  recordingFinished: (tabId: number, result: RecordingResult) => Promise<void>;
  storeCarry: (tabId: number, carry: Carry) => Promise<void>;
  dropCarry: (tabId: number) => Promise<void>;
  takePanelInit: (nonce: string, tabId: number | undefined) => Promise<PanelInit | null>;
  /** Runs a popup button's action on tab `tabId`, like a menu item. */
  popupAction: (tabId: number, kind: SaveKind) => void;
  ensureOffscreen: () => Promise<void>;
  /** Work started by a message; a failure is logged, never left as an unhandled rejection. */
  logged: (work: Promise<unknown>) => void;
};

/**
 * Handles one `chrome.runtime.onMessage` message. Returns true when `sendResponse` will be called later (the
 * listener must return that to keep the channel open). A message from a sender it doesn't trust is ignored.
 */
export function routeMessage(
  message: ContentToBg | PageToBg | RecordFinished | { target?: string },
  sender: Sender,
  sendResponse: (response?: unknown) => void,
  deps: RouterDeps,
): true | undefined {
  if ('target' in message && message.target === 'offscreen') return;
  const m = message as ContentToBg | PageToBg | RecordFinished;
  if (m.type === 'open-options') deps.openOptions();
  if (m.type === 'panel-register') {
    // Only a content script in a tab registers panels.
    if (sender.tab?.id === undefined) return;
    deps.registerPanel(m.nonce, m.init, sender.tab.id).then(
      ok => sendResponse({ ok }),
      error => {
        console.error('Could not register the save panel', error);
        sendResponse({ ok: false });
      },
    );
    return true;
  }
  if (m.type === 'snapshot') {
    // Only a content script in a tab asks for snapshots, and only of its own tab.
    if (!sender.tab || sender.tab.id === undefined) return;
    void deps.snapshot(sender.tab, m.rect, m.viewport).then(sendResponse); // never rejects
    return true;
  }
  if (m.type === 'notify') {
    if (sender.tab) deps.notify(m.message);
    return;
  }
  if (m.type === 'record-start') {
    // Only a content script in a tab asks, and only to record its own tab.
    const tab = sender.tab;
    if (tab?.id === undefined) return;
    void deps.startRecording({ id: tab.id, url: tab.url, title: tab.title }, m).then(sendResponse); // never rejects
    return true;
  }
  if (m.type === 'record-stop') {
    if (sender.tab?.id !== undefined) deps.logged(deps.stopRecording(sender.tab.id, m.reason));
    return;
  }
  if (m.type === 'record-finished') {
    if (sender.url !== deps.extensionUrl('offscreen.html')) return;
    deps.logged(deps.recordingFinished(m.tabId, m.result));
    return;
  }
  if (m.type === 'panel-carry') {
    // Only the panel page, framed in the tab its notes belong to.
    if (sender.tab?.id === undefined || !sender.url?.startsWith(deps.extensionUrl('panel.html'))) return;
    const { type: _type, ...carry } = m;
    deps.storeCarry(sender.tab.id, carry).then(
      () => sendResponse({ ok: true }),
      error => {
        console.error('Could not keep the panel notes', error);
        sendResponse({ ok: false });
      },
    );
    return true;
  }
  if (m.type === 'carry-drop') {
    if (sender.tab?.id !== undefined) deps.logged(deps.dropCarry(sender.tab.id));
    return;
  }
  if (m.type === 'panel-init') {
    deps.takePanelInit(m.nonce, sender.tab?.id).then(
      init => sendResponse({ init }),
      () => sendResponse({ init: null }),
    );
    return true;
  }
  if (m.type === 'popup-action') {
    deps.popupAction(m.tabId, m.kind);
    sendResponse({ ok: true });
  }
  if (m.type === 'ensure-offscreen') {
    deps.ensureOffscreen().then(
      () => sendResponse({ ok: true }),
      error => {
        console.error('Could not create the offscreen document', error);
        sendResponse({ ok: false });
      },
    );
    return true;
  }
}
