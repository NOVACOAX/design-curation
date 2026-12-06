// Ruling R10: the panel takes its init from the service worker, never from a postMessage the page could forge.
// The content script registers the init under a random nonce that also goes in the iframe's URL fragment; the
// panel claims it once. Kept in chrome.storage.session so a worker restart in between doesn't lose it.
// The same area keeps the notes a replaced panel carries over (ruling R14) and the inits save.html opens with.
import type { PanelCarry, PanelInit } from '../shared/messages.ts';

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

/**
 * Keeps `init` for the panel with this nonce. The tab's carried notes, if any, are used up here: merged in when this
 * panel is the replacement they were kept for, dropped otherwise.
 */
export async function registerPanelInit(area: SessionArea, nonce: unknown, init: PanelInit, tabId: number, now = Date.now()): Promise<boolean> {
  if (!validNonce(nonce)) return false;
  const merged = withCarry(init, await takeCarry(area, tabId, now));
  await area.set({ [key(nonce)]: { init: merged, tabId } satisfies Entry });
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

/** A panel's notes and category, and the kind of panel replacing it: `image` for a snapshot of the image. */
export type Carry = PanelCarry & { for: 'image' | 'recording' };

const carryKey = (tabId: number) => `carry:${tabId}`;

/**
 * How long carried notes stay good. The longest wait is a recording at its 2 minute cap; anything older is left
 * over from a replacement that never finished, and must not land in an unrelated panel later.
 */
const CARRY_TTL_MS = 3 * 60_000;

/** A carry as kept: with the time it was kept (`at`, ms). */
type StoredCarry = Carry & { at?: number };

/** Keeps a replaced panel's notes for the tab's next panel. One per tab; a newer one replaces it. */
export async function storeCarry(area: SessionArea, tabId: number, carry: Carry, now = Date.now()): Promise<void> {
  await area.set({ [carryKey(tabId)]: { ...carry, at: now } satisfies StoredCarry });
}

/** The tab's carried notes, handed out once. Notes kept more than 3 minutes ago (or never dated) are thrown away. */
export async function takeCarry(area: SessionArea, tabId: number, now = Date.now()): Promise<Carry | null> {
  const stored = (await area.get(carryKey(tabId)))[carryKey(tabId)] as StoredCarry | undefined;
  if (!stored) return null;
  await area.remove(carryKey(tabId));
  const { at, ...carry } = stored;
  return typeof at === 'number' && now - at <= CARRY_TTL_MS ? carry : null;
}

/** The replacement ended without a panel (it failed or was cancelled): its notes go. */
export async function dropCarry(area: SessionArea, tabId: number): Promise<void> {
  await area.remove(carryKey(tabId));
}

/** `init` with the carried notes, when it is the kind of panel they were kept for. */
export function withCarry(init: PanelInit, carry: Carry | null): PanelInit {
  if (!carry || carry.for !== init.kind) return init;
  return { ...init, carry: { note: carry.note, category: carry.category, ...(typeof carry.into === 'number' && { into: carry.into }) } };
}

/** Where save.html finds the init for a recording whose tab went away, by the clip's capture ID. */
export const saveInitKey = (captureId: string) => `save:${captureId}`;

/** The init save.html opens with, handed out once. */
export async function takeSaveInit(area: SessionArea, captureId: string): Promise<PanelInit | null> {
  if (!captureId) return null;
  const init = (await area.get(saveInitKey(captureId)))[saveInitKey(captureId)] as PanelInit | undefined;
  if (!init) return null;
  await area.remove(saveInitKey(captureId));
  return init;
}
