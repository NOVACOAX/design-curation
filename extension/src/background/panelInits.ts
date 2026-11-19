// Ruling R10: the panel takes its init from the service worker, never from a postMessage the page could forge.
// The content script registers the init under a random nonce that also goes in the iframe's URL fragment; the
// panel claims it once. Kept in chrome.storage.session so a worker restart in between doesn't lose it.
import type { PanelInit } from '../shared/messages.ts';

/** The slice of chrome.storage.session used here, so tests can pass a fake. */
export type SessionArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
};

type Entry = { init: PanelInit; tabId: number };

const key = (nonce: string) => `panel:${nonce}`;
/** randomUUID gives 36 characters; anything short can't be one of ours. */
const validNonce = (nonce: unknown): nonce is string => typeof nonce === 'string' && nonce.length >= 32;

export async function registerPanelInit(area: SessionArea, nonce: unknown, init: PanelInit, tabId: number): Promise<boolean> {
  if (!validNonce(nonce)) return false;
  await area.set({ [key(nonce)]: { init, tabId } satisfies Entry });
  return true;
}

/** The init registered under `nonce` for this tab, handed out once. Null for an unknown nonce or another tab. */
export async function takePanelInit(area: SessionArea, nonce: unknown, tabId: number | undefined): Promise<PanelInit | null> {
  if (!validNonce(nonce)) return null;
  const entry = (await area.get(key(nonce)))[key(nonce)] as Entry | undefined;
  if (!entry) return null;
  await area.remove(key(nonce));
  return entry.tabId === tabId ? entry.init : null;
}
