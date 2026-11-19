// save.html: the save panel in a tab of its own, for a recording whose tab closed or navigated away while it
// recorded (the worker opens it with `?capture=<id>`). Not web-accessible: only the extension opens it.
import { takeSaveInit } from '../background/panelInits.ts';
import { panelController, realDeps } from '../panel/panel.ts';
import type { HostChannel } from '../panel/panel.ts';
import { el } from '../panel/panelView.ts';

/** What the page shows when its init has gone (already used, or the browser restarted). */
function showGone(): void {
  document.body.append(
    el(document, 'main', { class: 'panel' }, [
      el(document, 'header', { class: 'head' }, [el(document, 'h1', { class: 'panel-title' }, ['Add to Design Curation'])]),
      el(document, 'p', { class: 'notice' }, ['This recording is no longer available.']),
    ]),
  );
}

async function boot(): Promise<void> {
  const captureId = new URLSearchParams(location.search).get('capture') ?? '';
  const init = await takeSaveInit(chrome.storage.session, captureId).catch(() => null);
  if (!init) return showGone();
  // No page around this panel: closing it (×, Esc, or the fade after saving) closes the tab.
  const channel: HostChannel = {
    post: message => {
      if (message.type === 'close') window.close();
    },
    hostMedia: Promise.resolve(null),
  };
  panelController(document, init, await realDeps(init, channel));
}

void boot();
