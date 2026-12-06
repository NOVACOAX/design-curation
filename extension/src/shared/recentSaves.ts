// The refs this extension saved to lately, so the next page of the same site can go into the same ref.
import { detectSource } from '../../../src/capture/detect.ts';

/** One save: the ref it made or added to, the site it came from, and when. */
export type RecentSave = { id: number; host: string; at: number };

const KEY = 'recentSaves';
const KEEP = 10;
/** How long after a save the next page of that site is offered as part of the same ref. */
export const SAME_VISIT_MS = 2 * 60 * 60 * 1000;

export async function getRecentSaves(): Promise<RecentSave[]> {
  const { [KEY]: saved } = await chrome.storage.local.get(KEY);
  if (!Array.isArray(saved)) return [];
  return saved.filter((s): s is RecentSave =>
    typeof s?.id === 'number' && typeof s?.host === 'string' && typeof s?.at === 'number');
}

/** Puts `save` first, dropping an older entry for the same ref. */
export function withSave(list: RecentSave[], save: RecentSave): RecentSave[] {
  return [save, ...list.filter(s => s.id !== save.id)].slice(0, KEEP);
}

/** Drops ref `id` from the list, for a ref that was deleted. */
export async function forgetSave(id: number): Promise<void> {
  await chrome.storage.local.set({ [KEY]: (await getRecentSaves()).filter(s => s.id !== id) });
}

export async function rememberSave(save: RecentSave): Promise<void> {
  await chrome.storage.local.set({ [KEY]: withSave(await getRecentSaves(), save) });
}

/**
 * The ref a save should go into without asking: the last one saved from this site within the visit, but only for
 * a page of an ordinary website (the pages of one site belong together; two posts on a social site usually don't).
 * Null means "a new ref".
 */
export function defaultTarget(
  recent: RecentSave[],
  save: { kind: string; tabUrl: string },
  now: number,
): number | null {
  if (save.kind !== 'page' || detectSource(save.tabUrl).strategy !== 'website') return null;
  const host = hostOf(save.tabUrl);
  const last = host ? recent.find(s => s.host === host) : undefined;
  return last && now - last.at < SAME_VISIT_MS ? last.id : null;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
