import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserContext } from 'playwright';
import { exportCookies, gotoSettled, isLoginWall, scrollThrough, withContext } from './browser.ts';
import { CaptureError, downloadVideo } from './video.ts';

export type SocialCapture = {
  signinNeeded: boolean;
  videoFile?: string;
  imageFiles: string[];
  /** From yt-dlp's info when a video was downloaded, else from the page's og:title and author tags. */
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

/** Where to capture from and into: a link, and the folder of the ref (or of one of its items). */
export type SocialTarget = { url: string; dir: string };

type PageFacts = { ogImage?: string; title?: string; author?: string; images: string[] };

function extensionFor(contentType: string | undefined, url: string): string {
  const fromType = EXTENSIONS[(contentType ?? '').split(';')[0]!.trim().toLowerCase()];
  if (fromType) return fromType;
  const fromUrl = /\.(jpe?g|png|webp|gif|avif)(?:$|\?)/i.exec(url)?.[1]?.toLowerCase();
  return fromUrl === 'jpeg' ? 'jpg' : (fromUrl ?? 'jpg');
}

async function readPageFacts(ctx: BrowserContext, target: SocialTarget): Promise<{ signinNeeded: true } | PageFacts> {
  const page = await ctx.newPage();
  try {
    try {
      await gotoSettled(page, target.url);
    } catch (error) {
      const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
      throw new CaptureError('unavailable', `Could not open ${target.url}: ${message}`);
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

/** Saves the post's images; its title and author are returned for the pipeline to record. */
async function captureImages(target: SocialTarget): Promise<SocialCapture> {
  return withContext(async ctx => {
    const facts = await readPageFacts(ctx, target);
    if ('signinNeeded' in facts) return { signinNeeded: true, imageFiles: [] };

    const urls = [...new Set([facts.ogImage, ...facts.images].filter((u): u is string => Boolean(u)))];
    const imageFiles = await saveImages(ctx, urls.slice(0, MAX_IMAGES + 5), path.join(target.dir, 'source'));
    return {
      signinNeeded: false,
      imageFiles,
      ...(facts.title ? { title: facts.title } : {}),
      ...(facts.author ? { uploader: facts.author } : {}),
    };
  });
}

/** Video first (yt-dlp with the profile's cookies); a post with no video falls back to saving its images. */
export async function captureSocial(target: SocialTarget): Promise<SocialCapture> {
  const { url } = target;

  const cookieDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-cookies-'));
  try {
    const cookiesFile = await exportCookies(url, path.join(cookieDir, 'cookies.txt'));
    const { file, info } = await downloadVideo(url, target.dir, { cookiesFile });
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
  return captureImages(target);
}
