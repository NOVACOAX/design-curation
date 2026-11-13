import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext } from 'playwright';
import { refFiles, writeRef } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import { exportCookies, gotoSettled, isLoginWall, scrollThrough, withContext } from './browser.ts';
import { CaptureError, downloadVideo } from './video.ts';

export type SocialCapture = {
  signinNeeded: boolean;
  videoFile?: string;
  imageFiles: string[];
  /** From yt-dlp's info, when a video was downloaded. */
  title?: string;
  uploader?: string;
};

const MAX_IMAGES = 10;
const MIN_IMAGE_WIDTH = 600;

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

type PageFacts = { ogImage?: string; title?: string; author?: string; images: string[] };

function extensionFor(contentType: string | undefined, url: string): string {
  const fromType = EXTENSIONS[(contentType ?? '').split(';')[0]!.trim().toLowerCase()];
  if (fromType) return fromType;
  const fromUrl = /\.(jpe?g|png|webp|gif|avif)(?:$|\?)/i.exec(url)?.[1]?.toLowerCase();
  return fromUrl === 'jpeg' ? 'jpg' : (fromUrl ?? 'jpg');
}

async function readPageFacts(ctx: BrowserContext, ref: Ref): Promise<{ signinNeeded: true } | PageFacts> {
  const page = await ctx.newPage();
  try {
    try {
      await gotoSettled(page, ref.fm.source.url!);
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
      throw new CaptureError('unavailable', `Could not open ${ref.fm.source.url}: ${message}`);
    }
    if (await isLoginWall(page)) return { signinNeeded: true };
    await scrollThrough(page); // lazy images only get their real size once they have been near the viewport
    return await page.evaluate(minWidth => {
      const meta = (selector: string) =>
        document.querySelector<HTMLMetaElement>(selector)?.content?.trim() || undefined;
      const absolute = (value: string | undefined) => {
        if (!value) return undefined;
        try {
          return new URL(value, document.baseURI).href;
        } catch {
          return undefined;
        }
      };
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('article img, main img'))
        .filter(img => img.naturalWidth >= minWidth)
        .map(img => absolute(img.currentSrc || img.src))
        .filter((src): src is string => Boolean(src) && !src!.startsWith('data:'));
      return {
        ogImage: absolute(meta('meta[property="og:image"]')),
        title: meta('meta[property="og:title"]'),
        author:
          meta('meta[property="article:author"]') ??
          meta('meta[name="author"]') ??
          meta('meta[name="twitter:creator"]'),
        images,
      };
    }, MIN_IMAGE_WIDTH);
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function saveImages(ctx: BrowserContext, urls: string[], sourceDir: string): Promise<string[]> {
  await fs.mkdir(sourceDir, { recursive: true });
  for (const name of await fs.readdir(sourceDir)) {
    if (/^image-\d+\./.test(name)) await fs.rm(path.join(sourceDir, name), { force: true });
  }
  const saved: string[] = [];
  for (const url of urls) {
    if (saved.length >= MAX_IMAGES) break;
    try {
      const res = await ctx.request.get(url, { timeout: 30_000 });
      if (!res.ok()) continue;
      const file = path.join(
        sourceDir,
        `image-${String(saved.length + 1).padStart(2, '0')}.${extensionFor(res.headers()['content-type'], url)}`,
      );
      await fs.writeFile(file, await res.body());
      saved.push(file);
    } catch {
      // One image that fails to download shouldn't lose the others.
    }
  }
  return saved;
}

async function captureImages(ref: Ref): Promise<SocialCapture> {
  return withContext(async ctx => {
    const facts = await readPageFacts(ctx, ref);
    if ('signinNeeded' in facts) return { signinNeeded: true, imageFiles: [] };

    const urls = [...new Set([facts.ogImage, ...facts.images].filter((u): u is string => Boolean(u)))];
    const imageFiles = await saveImages(ctx, urls.slice(0, MAX_IMAGES + 5), refFiles(ref).source);

    let changed = false;
    if (facts.author && !ref.fm.source.author) {
      ref.fm.source.author = facts.author;
      changed = true;
    }
    const untitled = !ref.fm.title.trim() || ref.fm.title === 'Untitled';
    if (facts.title && untitled && !ref.fm.locked_fields.includes('title')) {
      ref.fm.title = facts.title;
      changed = true;
    }
    if (changed) await writeRef(ref);
    return { signinNeeded: false, imageFiles };
  });
}

/** Video first (yt-dlp with the profile's cookies); a post with no video falls back to saving its images. */
export async function captureSocial(ref: Ref): Promise<SocialCapture> {
  const url = ref.fm.source.url;
  if (!url) throw new CaptureError('other', 'This ref has no URL to capture');

  const cookieDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-cookies-'));
  try {
    const cookiesFile = await exportCookies(url, path.join(cookieDir, 'cookies.txt'));
    const { file, info } = await downloadVideo(url, ref.dir, { cookiesFile });
    return {
      signinNeeded: false,
      videoFile: file,
      imageFiles: [],
      ...(info.title ? { title: info.title } : {}),
      ...(info.uploader ? { uploader: info.uploader } : {}),
    };
  } catch (error) {
    if (!(error instanceof CaptureError)) throw error;
    if (error.kind === 'signin') return { signinNeeded: true, imageFiles: [] };
    if (error.kind !== 'no_video') throw error;
  } finally {
    await fs.rm(cookieDir, { recursive: true, force: true });
  }
  return captureImages(ref);
}
