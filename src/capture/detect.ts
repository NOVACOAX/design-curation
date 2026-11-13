import type { Category } from '../core/categories.ts';
import type { Platform } from '../core/schema.ts';

export type Strategy = 'website' | 'video' | 'social' | 'whatships';

export type DetectedSource = { platform: Platform; defaultCategory: Category; strategy: Strategy };

const isHost = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/** Decides how a pasted link is captured, and which category it most likely belongs in. */
export function detectSource(url: string): DetectedSource {
  let host: string;
  let pathname: string;
  try {
    const u = new URL(url.trim());
    host = u.hostname.toLowerCase();
    pathname = u.pathname;
  } catch {
    return { platform: 'website', strategy: 'website', defaultCategory: 'web' };
  }

  if (isHost(host, 'youtube.com') || isHost(host, 'youtu.be')) {
    return { platform: 'youtube', strategy: 'video', defaultCategory: 'videography' };
  }
  if (isHost(host, 'vimeo.com')) return { platform: 'vimeo', strategy: 'video', defaultCategory: 'videography' };
  if (isHost(host, 'tiktok.com')) return { platform: 'tiktok', strategy: 'video', defaultCategory: 'videography' };
  if (isHost(host, 'x.com') || isHost(host, 'twitter.com')) {
    return { platform: 'x', strategy: 'social', defaultCategory: 'videography' };
  }
  if (isHost(host, 'instagram.com')) return { platform: 'instagram', strategy: 'social', defaultCategory: 'photography' };
  if (/(^|\.)pinterest\.[a-z.]+$/.test(host) || isHost(host, 'pin.it')) {
    return { platform: 'pinterest', strategy: 'social', defaultCategory: 'graphic' };
  }
  if (isHost(host, 'dribbble.com')) return { platform: 'dribbble', strategy: 'social', defaultCategory: 'web' };
  if (isHost(host, 'behance.net')) return { platform: 'behance', strategy: 'social', defaultCategory: 'graphic' };
  if (isHost(host, 'whatships.com') && pathname.startsWith('/videos/')) {
    return { platform: 'whatships', strategy: 'whatships', defaultCategory: 'motion' };
  }
  return { platform: 'website', strategy: 'website', defaultCategory: 'web' };
}
