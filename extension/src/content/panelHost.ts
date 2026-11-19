// Hosts the save panel (panel.html, an extension page) in an iframe inside a closed shadow root, pinned to the
// top right of the page above everything else. Messages go both ways with postMessage, checked on each side.
import type { HostToPanel, PanelInit, PanelToHost } from '../shared/messages.ts';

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

type OpenPanel = { host: HTMLElement; iframe: HTMLIFrameElement; send: (message: HostToPanel) => void; listener: (event: MessageEvent) => void };
let current: OpenPanel | null = null;

/**
 * Opens the save panel. For an image or video save, `media` is the bytes the page fetched (or a promise of them);
 * the panel gets them, or null, right after `init`, and fetches the URL itself if they're missing.
 * `onMessage` sees every message the panel sends, after the host has handled it (`close` removes the panel).
 */
export function openPanel(init: PanelInit, media?: Blob | Promise<Blob | null>, onMessage?: (message: PanelToHost) => void): void {
  closePanel();
  const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;

  const host = document.createElement('design-curation-panel');
  host.setAttribute('style', HOST_STYLE);
  const shadow = host.attachShadow({ mode: 'closed' });
  const iframe = document.createElement('iframe');
  iframe.title = 'Add to Design Curation';
  iframe.setAttribute('style', IFRAME_STYLE);
  iframe.src = chrome.runtime.getURL('panel.html');
  shadow.append(iframe);

  const send = (message: HostToPanel) => iframe.contentWindow?.postMessage(message, extensionOrigin);
  const wantsMedia = (init.kind === 'image' || init.kind === 'video') && !init.captureId;
  let ready = false;

  const listener = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || event.origin !== extensionOrigin) return;
    const message = event.data as PanelToHost;
    switch (message?.type) {
      case 'ready':
        if (ready) return;
        ready = true;
        send({ type: 'init', init });
        if (wantsMedia) {
          void Promise.resolve(media ?? null)
            .catch(() => null)
            .then(blob => {
              if (current?.iframe === iframe) send({ type: 'media', blob });
            });
        }
        iframe.focus();
        break;
      case 'resize': {
        const height = Math.max(0, Math.min(message.height, window.innerHeight - 2 * MARGIN));
        iframe.style.height = `${height}px`;
        break;
      }
      case 'close':
      case 'record-element':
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
  current = { host, iframe, send, listener };
}

/** Brings the open panel back to the front and puts the cursor in its notes. */
export function focusPanel(): void {
  if (!current) return;
  current.iframe.focus();
  current.send({ type: 'focus' });
}

/** Removes the panel, if one is open. */
export function closePanel(): void {
  if (!current) return;
  window.removeEventListener('message', current.listener);
  current.host.remove();
  current = null;
}
