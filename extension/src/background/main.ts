// Service worker. Context menus, commands and routing arrive with the save features.
import type { ContentToBg, PageToBg } from '../shared/messages.ts';
import { sweepMedia } from '../shared/mediaStore.ts';
import { getSettings } from '../shared/settings.ts';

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

/** Leftovers from saves that never finished. Failing to clear them must not break startup. */
const sweep = () => void sweepMedia().catch(() => {});

chrome.runtime.onInstalled.addListener(async () => {
  sweep();
  if (!(await getSettings())) await chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(sweep);

chrome.runtime.onMessage.addListener((message: ContentToBg | PageToBg | { target?: string }, _sender, sendResponse) => {
  if ('target' in message && message.target === 'offscreen') return;
  const m = message as ContentToBg | PageToBg;
  if (m.type === 'open-options') void chrome.runtime.openOptionsPage();
  if (m.type === 'ensure-offscreen') {
    ensureOffscreen().then(
      () => sendResponse({ ok: true }),
      error => {
        console.error('Could not create the offscreen document', error);
        sendResponse({ ok: false });
      },
    );
    return true;
  }
});
