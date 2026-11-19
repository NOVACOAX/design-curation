// Placeholder until the popup's save actions exist. Until settings are saved, it opens the options page.
import { getSettings } from '../shared/settings.ts';

if (!(await getSettings())) {
  await chrome.runtime.openOptionsPage();
  window.close();
}
