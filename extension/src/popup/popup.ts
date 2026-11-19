// The toolbar popup: three actions, each run on the active tab by the service worker, which handles
// pages the extension can't run on. Until settings are saved, it opens the options page instead.
import type { SaveKind } from '../shared/categories.ts';
import type { PageToBg } from '../shared/messages.ts';
import { getSettings } from '../shared/settings.ts';

if (!(await getSettings())) {
  await chrome.runtime.openOptionsPage();
  window.close();
}

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-kind]')) {
  button.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id !== undefined) {
      const message: PageToBg = { type: 'popup-action', kind: button.dataset.kind as SaveKind, tabId: tab.id };
      // Wait for the worker to take it: closing first can drop the message.
      await chrome.runtime.sendMessage(message).catch(() => {});
    }
    window.close();
  });
}
