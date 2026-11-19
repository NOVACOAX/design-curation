// Finds the <img> or <video> a context-menu item was used on. The menu only gives its srcUrl, so the content
// script remembers the last right-clicked element. That element can be stale: a right-click inside an iframe never
// reaches this (top-frame) script. So it's used only when its source is the menu's srcUrl, and only once.

type MediaTag = 'img' | 'video';

const sourceOf = (el: HTMLImageElement | HTMLVideoElement) => el.currentSrc || el.src;

export function trackContextTarget(doc: Document): { take<K extends MediaTag>(tag: K, srcUrl: string | undefined): HTMLElementTagNameMap[K] | null } {
  let last: Element | null = null;
  doc.addEventListener(
    'contextmenu',
    event => {
      const target = event.composedPath()[0];
      last = target instanceof Element ? target : null;
    },
    true,
  );

  return {
    take<K extends MediaTag>(tag: K, srcUrl: string | undefined): HTMLElementTagNameMap[K] | null {
      const near = last?.closest(tag) as HTMLElementTagNameMap[K] | null | undefined;
      last = null;
      if (!srcUrl) return null;
      if (near && sourceOf(near) === srcUrl) return near;
      return [...doc.querySelectorAll(tag)].find(el => sourceOf(el) === srcUrl) ?? null;
    },
  };
}
