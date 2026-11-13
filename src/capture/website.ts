import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import {
  DESKTOP_VIEWPORT,
  extractStyles,
  gotoSettled,
  isLoginWall,
  scrollThrough,
  withContext,
} from './browser.ts';
import { webmToMp4 } from './media.ts';
import { CaptureError } from './video.ts';

export type WebsiteCaptureOptions = {
  /** Length of the scroll recording; the page goes down and back up in this time. Default 15. */
  scrollSeconds?: number;
};

const SIZES = [
  { file: 'tablet.png', width: 768, height: 1024 },
  { file: 'mobile.png', width: 390, height: 844 },
] as const;

/** Chromium cannot reliably paint taller than this in one screenshot. */
const MAX_FULL_PAGE_HEIGHT = 16_000;

async function navigate(page: Page, url: string): Promise<void> {
  try {
    await gotoSettled(page, url);
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error);
    throw new CaptureError('unavailable', `Could not open ${url}: ${message}`);
  }
}

async function resize(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  await page.waitForTimeout(400); // let responsive layout and any resize handlers finish
}

/** Visible title, headings and paragraphs in reading order, as markdown. */
async function readPageText(page: Page, url: string): Promise<string> {
  const blocks = await page.evaluate(() => {
    const out: { tag: string; text: string }[] = [];
    const nodes = document.querySelectorAll('h1,h2,h3,h4,p');
    for (const el of Array.from(nodes).slice(0, 600)) {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (rect.width === 0 || rect.height === 0 || style.display === 'none' || style.visibility === 'hidden') continue;
      const text = ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const last = out[out.length - 1];
      if (last && last.tag === el.tagName && last.text === text) continue;
      out.push({ tag: el.tagName.toLowerCase(), text });
    }
    return { title: document.title.trim(), blocks: out };
  });
  const lines = [`# ${blocks.title || url}`, '', `Source: ${url}`, ''];
  for (const { tag, text } of blocks.blocks) {
    lines.push(tag === 'p' ? text : `${'#'.repeat(Math.min(6, Number(tag[1]) + 1))} ${text}`, '');
  }
  return `${lines.join('\n').trim()}\n`;
}

type StillsResult = { signinNeeded: true } | { signinNeeded: false };

/** Screenshots, styles and text from one headless session. Writes nothing when the page is a login wall. */
async function captureStills(url: string, captureDir: string): Promise<StillsResult> {
  return withContext(async ctx => {
    const page = await ctx.newPage();
    await page.setViewportSize(DESKTOP_VIEWPORT);
    await navigate(page, url);
    if (await isLoginWall(page)) return { signinNeeded: true };

    await fs.mkdir(captureDir, { recursive: true });
    const out = (name: string) => path.join(captureDir, name);

    await page.screenshot({ path: out('desktop.png') });
    for (const { file, width, height } of SIZES) {
      await resize(page, width, height);
      await page.screenshot({ path: out(file) });
    }

    // Full page at desktop width, after a pass down the page so lazy content and scroll reveals have run.
    await resize(page, DESKTOP_VIEWPORT.width, DESKTOP_VIEWPORT.height);
    await scrollThrough(page);
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.screenshot({
      path: out('full-page.png'),
      fullPage: true,
      clip: { x: 0, y: 0, width: DESKTOP_VIEWPORT.width, height: Math.min(height, MAX_FULL_PAGE_HEIGHT) },
    });

    const styles = await extractStyles(page);
    await fs.writeFile(out('styles.json'), JSON.stringify(styles, null, 2));
    await fs.writeFile(out('page.md'), await readPageText(page, url));
    return { signinNeeded: false };
  });
}

/** Smooth scroll, top to bottom and back, over `seconds`. Resolves when finished. */
function scrollDownAndBack(page: Page, seconds: number): Promise<void> {
  return page.evaluate(
    ms =>
      new Promise<void>(resolve => {
        const distance = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        const start = performance.now();
        const frame = (now: number) => {
          const t = Math.min(1, (now - start) / ms);
          // 0 -> 1 -> 0 over the run, eased so it starts and ends gently.
          const there = 0.5 - 0.5 * Math.cos(t * 2 * Math.PI);
          window.scrollTo({ top: distance * there, behavior: 'instant' });
          if (t < 1) requestAnimationFrame(frame);
          else resolve();
        };
        requestAnimationFrame(frame);
      }),
    seconds * 1000,
  );
}

async function recordScroll(url: string, outFile: string, seconds: number): Promise<void> {
  const videoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-scroll-'));
  try {
    let webm: string;
    let trimStart = 0;
    await withContext(
      async ctx => {
        const page = await ctx.newPage();
        const created = Date.now();
        await navigate(page, url);
        await page.waitForTimeout(500);
        trimStart = (Date.now() - created) / 1000 - 0.2; // drop the blank load time before the scroll starts
        await scrollDownAndBack(page, seconds);
        await page.waitForTimeout(300);
        const video = page.video();
        await page.close(); // finalises the recording
        webm = await video!.path();
      },
      { recordVideoDir: videoDir },
    );
    await webmToMp4(webm!, outFile, { trimStart });
  } finally {
    await fs.rm(videoDir, { recursive: true, force: true });
  }
}

export async function captureWebsite(
  url: string,
  refDir: string,
  opts: WebsiteCaptureOptions = {},
): Promise<{ signinNeeded: boolean }> {
  const captureDir = path.join(refDir, 'capture');
  const stills = await captureStills(url, captureDir);
  if (stills.signinNeeded) return { signinNeeded: true };
  await recordScroll(url, path.join(captureDir, 'scroll.mp4'), opts.scrollSeconds ?? 15);
  return { signinNeeded: false };
}
