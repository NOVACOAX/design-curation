// Service worker. Context menus, commands and routing arrive with the save features.
import type { ContentToBg } from '../shared/messages.ts';
import { getSettings } from '../shared/settings.ts';

chrome.runtime.onInstalled.addListener(async () => {
  if (!(await getSettings())) await chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((message: ContentToBg) => {
  if (message.type === 'open-options') void chrome.runtime.openOptionsPage();
});
