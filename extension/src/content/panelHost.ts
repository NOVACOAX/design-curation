// Hosts the save panel (panel.html, an extension page) in an iframe inside a closed shadow root, pinned to the
// top right of the page above everything else. Messages go both ways with postMessage, checked on each side.
import type { ContentToBg, HostToPanel, PanelInit, PanelToHost } from '../shared/messages.ts';

const WIDTH = 360;
const MARGIN = 12;

// Inline !important beats any page stylesheet, including `* { all: unset !important }`.
const HOST_STYLE = [
  'all: initial',
  'display: block',
  'position: fixed',
  `top: ${MARGIN}px`,
  `right: ${MARGIN}px`,
  `width: ${WIDTH}px`,
  'z-index: 2147483647',
  'margin: 0',
  'padding: 0',
  'border: 0',
  'visibility: visible',
  'opacity: 1',
  'transform: none',
  'pointer-events: auto',
]
  .map(rule => `${rule} !important;`)
  .join(' ');

const IFRAME_STYLE = [
  'display: block',
  `width: ${WIDTH}px`,
  'height: 240px',
  'border: 0',
  'margin: 0',
  'padding: 0',
  'background: transparent',
  'color-scheme: normal',
  'box-shadow: 0 10px 30px rgba(27, 23, 18, 0.18)',
].join('; ');

type OpenPanel = {
  host: HTMLElement;
  iframe: HTMLIFrameElement;
  nonce: string;
  send: (message: HostToPanel) => void;
  listener: (event: MessageEvent) => void;
};
let current: OpenPanel | null = null;
/** Counts opens, so an open overtaken by a later one while it waited on the worker never shows. */
let opens = 0;

/**
 * Opens the save panel. The init goes to the service worker under a fresh nonce, which also goes in the iframe's
 * URL fragment; the panel claims its init from the worker with it, so the page can't feed the panel its own
 * (ruling R10). For an image or video save, `media` is the bytes the page fetched (or a promise of them), sent to
 * the panel with the nonce once it has loaded. `onMessage` sees every message the panel sends, after the host has
 * handled it (`close` removes the panel). Rejects if the worker won't take the init.
 */
export async function openPanel(init: PanelInit, media?: Blob | Promise<Blob | null>, onMessage?: (message: PanelToHost) => void): Promise<void> {
  closePanel();
  const ticket = ++opens;
  const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;
  const nonce = crypto.randomUUID();
  const register: ContentToBg = { type: 'panel-register', nonce, init };
  const reply = (await chrome.runtime.sendMessage(register)) as { ok?: boolean } | undefined;
  if (!reply?.ok) throw new Error('The extension did not accept the save panel.');
  // A later open took over while this one waited: leave the screen to it (its caller owns the session).
  if (ticket !== opens) return;

  const host = document.createElement('design-curation-panel');
  host.setAttribute('style', HOST_STYLE);
  const shadow = host.attachShadow({ mode: 'closed' });
  const iframe = document.createElement('iframe');
  iframe.title = 'Add to Design Curation';
  iframe.setAttribute('style', IFRAME_STYLE);
  iframe.src = `${chrome.runtime.getURL('panel.html')}#${nonce}`;
  shadow.append(iframe);

  const send = (message: HostToPanel) => iframe.contentWindow?.postMessage(message, extensionOrigin);
  const wantsMedia = (init.kind === 'image' || init.kind === 'video') && !init.captureId;
  iframe.addEventListener(
    'load',
    () => {
      if (wantsMedia) {
        void Promise.resolve(media ?? null)
          .catch(() => null)
          .then(blob => {
            if (current?.iframe === iframe) send({ type: 'media', nonce, blob });
          });
      }
      iframe.focus();
    },
    { once: true },
  );

  const listener = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || event.origin !== extensionOrigin) return;
    const message = event.data as PanelToHost;
    switch (message?.type) {
      case 'resize': {
        const height = Math.max(0, Math.min(message.height, window.innerHeight - 2 * MARGIN));
        iframe.style.height = `${height}px`;
        break;
      }
      case 'close':
      case 'record-element':
      case 'snapshot-element':
        closePanel();
        break;
      case 'saved':
        break;
      default:
        return;
    }
    onMessage?.(message);
  };
  window.addEventListener('message', listener);
  document.documentElement.append(host);
  current = { host, iframe, nonce, send, listener };
}

/** Whether a panel is showing. One someone else removed from the page counts as closed, and is cleaned up. */
export function isPanelOpen(): boolean {
  if (current && !current.host.isConnected) closePanel();
  return current !== null;
}

/** Brings the open panel back to the front and puts the cursor in its notes. */
export function focusPanel(): void {
  if (!isPanelOpen()) return;
  const { iframe, nonce, send } = current!;
  iframe.focus();
  send({ type: 'focus', nonce });
}

/** Removes the panel, if one is open. */
export function closePanel(): void {
  if (!current) return;
  window.removeEventListener('message', current.listener);
  current.host.remove();
  current = null;
}
