import type { Category } from '../../../src/core/categories.ts';
import { detectSource } from '../../../src/capture/detect.ts';

/** What the extension can save. */
export type SaveKind = 'page' | 'link' | 'image' | 'video' | 'snapshot' | 'recording';

export type CategoryMemory = Partial<Record<SaveKind, Category>>;

const KIND_DEFAULTS: Record<Exclude<SaveKind, 'page' | 'link'>, Category> = {
  image: 'graphic',
  video: 'videography',
  snapshot: 'web',
  recording: 'motion',
};

/**
 * The category to preselect. For a page or link, a recognised site (YouTube, Dribbble …) beats
 * what was remembered; otherwise the last category chosen for that kind, then the default.
 */
export function guessCategory(kind: SaveKind, url: string | undefined, memory: CategoryMemory): Category {
  if (kind === 'page' || kind === 'link') {
    const source = url ? detectSource(url) : undefined;
    if (source && source.platform !== 'website') return source.defaultCategory;
    return memory[kind] ?? source?.defaultCategory ?? 'web';
  }
  return memory[kind] ?? KIND_DEFAULTS[kind];
}

/** The categories last chosen, per kind. Empty before anything has been saved. */
export async function getCategoryMemory(): Promise<CategoryMemory> {
  const { lastCategory } = await chrome.storage.local.get(['lastCategory']);
  return lastCategory && typeof lastCategory === 'object' ? (lastCategory as CategoryMemory) : {};
}

/** Remembers the category chosen for a kind, keeping the others. */
export async function rememberCategory(kind: SaveKind, category: Category): Promise<void> {
  const memory = await getCategoryMemory();
  await chrome.storage.local.set({ lastCategory: { ...memory, [kind]: category } });
}
