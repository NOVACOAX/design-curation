// Content script. The save panel and selection overlays arrive with the save features.
import type { BgToContent } from '../shared/messages.ts';

chrome.runtime.onMessage.addListener((message: BgToContent, _sender, sendResponse) => {
  if (message.type === 'ping') sendResponse({ ok: true });
});
