// Service worker: context menus, commands and popup actions, routed to the tab's content script; saves with no
// page script (chrome:// pages, the Web Store, PDFs); recordings' stream IDs and tab watch; and the offscreen
// document's lifecycle.
import type { SaveResult } from '../shared/api.ts';
import { getCategoryMemory, guessCategory } from '../shared/categories.ts';
import type { SaveKind } from '../shared/categories.ts';
import type { Rect, Viewport } from '../shared/geometry.ts';
import type { BgToContent, ContentToBg, OffscreenRequest, PageToBg, RecordFinished, SnapshotReply } from '../shared/messages.ts';
import { sweepMedia } from '../shared/mediaStore.ts';
import { getSettings } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';
import { dropCarry, registerPanelInit, storeCarry, takePanelInit } from './panelInits.ts';
import { recordingFinished, startTabRecording, stopTabRecording, tabClosed, tabNavigated } from './recording.ts';
import type { RecordingDeps } from './recording.ts';
import { routeMessage } from './router.ts';
import type { RouterDeps } from './router.ts';
import { snapshotTab } from './snapshot.ts';

const OFFSCREEN_PATH = 'offscreen.html';
let creating: Promise<void> | null = null;

/** Makes sure the offscreen document exists. Concurrent callers share one creation. */
export function ensureOffscreen(): Promise<void> {
  creating ??= (async () => {
    const existing = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (existing.length > 0) return;
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['USER_MEDIA', 'BLOBS', 'DOM_PARSER'],
      justification: 'Upload captures, and record and crop the tab, outside the service worker.',
    });
  })().finally(() => {
    creating = null;
  });
  return creating;
}

type Start = Extract<BgToContent, { type: 'start' }>;

type Contexts = [`${chrome.contextMenus.ContextType}`, ...`${chrome.contextMenus.ContextType}`[]];
const AREA_CONTEXTS: Contexts = ['page', 'frame', 'selection', 'link', 'image', 'video'];
const MENU: { id: string; title: string; contexts: Contexts; kind: SaveKind }[] = [
  { id: 'dc-page', title: 'Add page to Design Curation', contexts: ['page'], kind: 'page' },
  { id: 'dc-link', title: 'Add link to Design Curation', contexts: ['link'], kind: 'link' },
  { id: 'dc-image', title: 'Add image to Design Curation', contexts: ['image'], kind: 'image' },
  { id: 'dc-video', title: 'Add video to Design Curation', contexts: ['video'], kind: 'video' },
  { id: 'dc-snapshot', title: 'Snapshot area…', contexts: AREA_CONTEXTS, kind: 'snapshot' },
  { id: 'dc-record', title: 'Record area…', contexts: AREA_CONTEXTS, kind: 'recording' },
];

const COMMANDS: Record<string, SaveKind> = { 'save-page': 'page', 'snapshot-area': 'snapshot', 'record-area': 'recording' };

const CANT_RUN = "Design Curation can't run on this page.";

/** Every action starts here. Until the settings exist, it opens the options page instead. */
async function run(tab: chrome.tabs.Tab | undefined, message: Start): Promise<void> {
  const settings = await getSettings();
  if (!settings) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  if (tab?.id === undefined) {
    console.error('Design Curation: no tab to run this action on', message);
    return;
  }
  if (message.kind === 'link' && !message.linkUrl) return notify("Couldn't tell which link was clicked. Try again.");
  if (await deliver(tab.id, message)) return;
  await saveWithoutPage(tab, message, settings);
}

/** Hands the action to the tab's content script, injecting it first in a tab opened before the extension loaded. */
async function deliver(tabId: number, message: Start): Promise<boolean> {
  const send = () => chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  try {
    await send();
    return true;
  } catch {
    // No content script answered; try injecting one. Chrome refuses on pages extensions can't run on.
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    await send();
    return true;
  } catch {
    return false;
  }
}

/**
 * Where no content script can run: a page or link with an http(s) address is saved at once with the guessed
 * category and no note, and the result shown as a notification. Anything else is refused the same way.
 */
async function saveWithoutPage(tab: chrome.tabs.Tab, message: Start, settings: Settings): Promise<void> {
  const url = message.kind === 'page' ? tab.url : message.kind === 'link' ? message.linkUrl : undefined;
  if (!url || !/^https?:\/\//i.test(url)) return notify(CANT_RUN);
  try {
    const category = guessCategory(message.kind, url, await getCategoryMemory());
    await ensureOffscreen();
    const request: OffscreenRequest = { target: 'offscreen', type: 'upload', settings, payload: { category, url } };
    const result = (await chrome.runtime.sendMessage(request)) as SaveResult | undefined;
    if (!result) return notify('The uploader stopped before answering. Try again.');
    if (result.kind === 'saved') return notify(`Saved #${result.id}`);
    if (result.kind === 'duplicate') return notify(`Already in the library as #${result.id}`);
    return notify(result.message);
  } catch (error) {
    return notify(`Couldn't save: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function notify(message: string): void {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon-128.png', title: 'Design Curation', message }).catch(error => {
    console.error('Could not show a notification', error);
  });
}

function hostnameOf(url: string | undefined): string {
  try {
    return url ? new URL(url).hostname : '';
  } catch {
    return '';
  }
}

/** Captures the visible part of `tab`, which asked for it, and has the offscreen document crop and store it. */
function snapshot(tab: chrome.tabs.Tab, rect: Rect, viewport: Viewport): Promise<SnapshotReply> {
  return snapshotTab(
    { rect, viewport, host: hostnameOf(tab.url) },
    {
      capture: async () => {
        // captureVisibleTab takes whatever tab is in front of the window; make sure that's still the one that asked.
        const [front] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
        if (front?.id !== tab.id) throw new Error('the tab is no longer in front.');
        return chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      },
      ensureOffscreen,
      crop: request => chrome.runtime.sendMessage(request) as Promise<SnapshotReply | undefined>,
      wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
    },
  );
}

const recordingDeps: RecordingDeps = {
  area: chrome.storage.session,
  streamIdFor: tabId => chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }),
  ensureOffscreen,
  toOffscreen: request => chrome.runtime.sendMessage(request),
  focusTab: async tabId => {
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
  },
  toTab: (tabId, message) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 }),
  openSavePage: async captureId => {
    const url = chrome.runtime.getURL(`save.html?capture=${encodeURIComponent(captureId)}`);
    // The closed tab may have been its window's last (on a Mac Chrome then runs with no window at all).
    await chrome.tabs.create({ url }).catch(() => chrome.windows.create({ url, focused: true }));
  },
  notify,
  now: () => Date.now(),
};

/** Recording work started by an event; a failure is logged, never left as an unhandled rejection. */
const logged = (work: Promise<unknown>) => void work.catch(error => console.error('Design Curation recording', error));

/** Leftovers from saves that never finished. Failing to clear them must not break startup. */
const sweep = () => void sweepMedia().catch(() => {});

// Also every time the worker loads: Chrome on a Mac runs for weeks without a browser start, and the worker is
// stopped and started again many times a day.
sweep();

chrome.runtime.onInstalled.addListener(async () => {
  sweep();
  chrome.contextMenus.removeAll(() => {
    for (const { id, title, contexts } of MENU) chrome.contextMenus.create({ id, title, contexts });
  });
  if (!(await getSettings())) await chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(sweep);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const item = MENU.find(entry => entry.id === info.menuItemId);
  if (item) void run(tab, { type: 'start', kind: item.kind, srcUrl: info.srcUrl, linkUrl: info.linkUrl });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  const kind = COMMANDS[command];
  if (!kind) return;
  const target = tab ?? (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  await run(target, { type: 'start', kind });
});

// A recording's tab closing or navigating stops it. Registered at the top level so they wake the worker.
chrome.tabs.onRemoved.addListener(tabId => logged(tabClosed(tabId, recordingDeps)));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url) logged(tabNavigated(tabId, change.url, recordingDeps));
});

const routerDeps: RouterDeps = {
  extensionUrl: path => chrome.runtime.getURL(path),
  openOptions: () => void chrome.runtime.openOptionsPage(),
  registerPanel: (nonce, init, tabId) => registerPanelInit(chrome.storage.session, nonce, init, tabId),
  snapshot,
  notify,
  startRecording: (tab, request) => startTabRecording(tab, request, recordingDeps),
  stopRecording: (tabId, reason) => stopTabRecording(tabId, reason, recordingDeps),
  recordingFinished: (tabId, result) => recordingFinished(tabId, result, recordingDeps),
  storeCarry: (tabId, carry) => storeCarry(chrome.storage.session, tabId, carry),
  dropCarry: tabId => dropCarry(chrome.storage.session, tabId),
  takePanelInit: (nonce, tabId) => takePanelInit(chrome.storage.session, nonce, tabId),
  popupAction: (tabId, kind) =>
    void chrome.tabs.get(tabId).then(
      tab => run(tab, { type: 'start', kind }),
      () => {},
    ),
  ensureOffscreen,
  logged,
};

chrome.runtime.onMessage.addListener((message: ContentToBg | PageToBg | RecordFinished | { target?: string }, sender, sendResponse) =>
  routeMessage(message, sender, sendResponse, routerDeps),
);
