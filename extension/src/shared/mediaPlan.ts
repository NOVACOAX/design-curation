import { detectSource } from '../../../src/capture/detect.ts';

/** Image formats the server takes. Anything else is converted to PNG first. */
const SERVER_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);
const SERVER_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/gif']);

export type ImagePlan = { kind: 'fetch'; url: string; convertToPng: boolean } | { kind: 'snapshot-element' };

/** True/false when the format is known from the URL, undefined when it is not. */
function isServerImageFormat(url: string): boolean | undefined {
  if (url.startsWith('data:')) {
    const mime = /^data:([^;,]*)/.exec(url)?.[1]?.trim().toLowerCase();
    return mime ? SERVER_IMAGE_MIMES.has(mime) : undefined;
  }
  if (url.startsWith('blob:')) return undefined;
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return undefined;
  }
  const last = pathname.slice(pathname.lastIndexOf('/') + 1);
  const dot = last.lastIndexOf('.');
  if (dot < 0) return undefined;
  return SERVER_IMAGE_EXTENSIONS.has(last.slice(dot + 1).toLowerCase());
}

/**
 * How to save an <img>. `currentSrc` is what the browser picked from a srcset. An unknown format
 * is not converted here; the fetched blob's type settles that later.
 */
export function planImageSave(img: { currentSrc: string; src: string }): ImagePlan {
  const url = img.currentSrc || img.src;
  if (!url) return { kind: 'snapshot-element' };
  return { kind: 'fetch', url, convertToPng: isServerImageFormat(url) === false };
}

export type VideoPlan = { primary: 'link' | 'file' | 'choose'; fileUrl?: string };

/**
 * How to save a <video>. On a site the server knows how to capture, the link is the default and
 * the file is the alternative; elsewhere the file is the default when there is a real one.
 */
export function planVideoSave(video: { currentSrc: string }, tabUrl: string, sitePref?: 'link' | 'file'): VideoPlan {
  const knownSite = detectSource(tabUrl).strategy !== 'website';
  const src = video.currentSrc;
  const isFile = /^https?:\/\//i.test(src);
  if (knownSite) return isFile ? { primary: sitePref ?? 'link', fileUrl: src } : { primary: 'link' };
  return isFile ? { primary: 'file', fileUrl: src } : { primary: 'choose' };
}

const EXTENSIONS: Record<string, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const pad = (n: number, width = 2): string => String(n).padStart(width, '0');

/** `<kind>-<host>-<YYYYMMDD>-<HHMMSS>.<ext>` in local time, e.g. `snapshot-dribbble.com-20261119-143005.png`. */
export function fileNameFor(kind: 'snapshot' | 'recording' | 'image' | 'video', host: string, mime: string, now: Date): string {
  const ext = EXTENSIONS[mime.split(';')[0].trim().toLowerCase()] ?? 'bin';
  const safeHost = host.toLowerCase().replace(/[^a-z0-9.-]/g, '') || 'site';
  const date = `${pad(now.getFullYear(), 4)}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${kind}-${safeHost}-${date}-${time}.${ext}`;
}
