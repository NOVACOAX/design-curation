import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { serve } from '@hono/node-server';
import { chromium } from 'playwright';
import type { BrowserContext, Frame, Page, Worker } from 'playwright';
import sharp from 'sharp';
import { probe } from '../../src/capture/media.ts';
import type { CaptureQueue } from '../../src/capture/pipeline.ts';
import { listRefs, readRef, refFiles } from '../../src/core/refStore.ts';
import type { Ref } from '../../src/core/refStore.ts';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { createApp } from '../../src/server/app.ts';
import { EventHub } from '../../src/server/events.ts';
import { startSiteServer } from '../capture/siteServer.ts';

// End to end: the built extension in headless Chromium, saving to a local createApp with a temp library and a
// fake capture queue. Saves are started the way the context menus start them (a `start` message from the service
// worker to the tab), since Playwright can't drive Chrome's own menus. Never touches the home server.
// Run with `pnpm vitest run --project smoke tests/smoke/extension.test.ts`.

const run = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, '..', '..');
const DIST = path.join(REPO, 'extension', 'dist');
const TOKEN = 'test';
const WRONG_TOKEN = 'Wrong token. Check the extension settings.';
// A 2× display, as on a Retina Mac. `--force-device-scale-factor` makes captureVisibleTab really 2× (Task 7).
const DSF = 2;
const STEP = 60_000;
// The fixture images' colour (tests/capture/siteServer.ts), #C2512E.
const BLOCK = [194, 81, 46];

let tmp: string;
let api: Server;
let apiBase: string;
let site: { server: Server; base: string };
let ctx: BrowserContext;
let extId: string;

function launch(profile: string, extra: string[]): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profile, {
    headless: true,
    channel: 'chromium',
    viewport: { width: 1000, height: 700 },
    deviceScaleFactor: DSF,
    args: [`--force-device-scale-factor=${DSF}`, `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, ...extra],
  });
}

async function serviceWorker(context: BrowserContext): Promise<Worker> {
  const found = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://'));
  return found ?? context.waitForEvent('serviceworker');
}

/** Saves the address and token through the real options page and returns its status line. */
async function saveSettings(server: string, token: string, expected: string): Promise<void> {
  const options = await ctx.newPage();
  try {
    await options.goto(`chrome-extension://${extId}/options.html`);
    await options.fill('#server', server);
    await options.fill('#token', token);
    await options.click('#save');
    await options.locator('#status', { hasText: expected }).waitFor({ timeout: 10_000 });
  } finally {
    await options.close();
  }
}

/** Opens a fixture page and waits until the extension's content script answers in its tab. */
async function openPage(pathname: string): Promise<Page> {
  const page = await ctx.newPage();
  await page.goto(`${site.base}${pathname}`);
  await page.bringToFront();
  const worker = await serviceWorker(ctx);
  for (let i = 0; i < 50; i++) {
    const ready = await worker.evaluate(async url => {
      const [tab] = await chrome.tabs.query({ url });
      return tab?.id !== undefined && Boolean(await chrome.tabs.sendMessage(tab.id, { type: 'ping' }).catch(() => false));
    }, page.url());
    if (ready) return page;
    await page.waitForTimeout(100);
  }
  throw new Error(`the content script never answered on ${pathname}`);
}

type Start = { kind: 'page' | 'link' | 'image' | 'video' | 'snapshot' | 'recording'; srcUrl?: string; linkUrl?: string };

/** Starts a save in the page's tab exactly as the context menu (or a shortcut) does. */
async function start(page: Page, message: Start): Promise<void> {
  const worker = await serviceWorker(ctx);
  await worker.evaluate(
    async ({ url, message }) => {
      const [tab] = await chrome.tabs.query({ url });
      await chrome.tabs.sendMessage(tab!.id!, { type: 'start', ...message });
    },
    { url: page.url(), message },
  );
}

/** The save panel's frame (panel.html#<nonce>, inside a closed shadow root), once `selector` is in it. */
async function panelFrame(page: Page, selector = 'textarea[name="notes"]'): Promise<Frame> {
  for (let i = 0; i < 150; i++) {
    for (const frame of page.frames()) {
      if (frame.url().startsWith(`chrome-extension://${extId}/panel.html#`) && (await frame.$(selector).catch(() => null))) return frame;
    }
    await page.waitForTimeout(100);
  }
  throw new Error(`no save panel with ${selector}`);
}

const pickedCategory = (panel: Frame) => panel.$eval('[data-category][aria-pressed="true"]', el => (el as HTMLElement).dataset.category);

/** Types a note and saves with Enter. */
async function saveWithNote(panel: Frame, note: string): Promise<void> {
  await panel.fill('textarea[name="notes"]', note);
  await panel.press('textarea[name="notes"]', 'Enter');
}

/** Waits for "Saved · #N" and returns N. */
async function savedId(panel: Frame, timeout = 20_000): Promise<number> {
  const done = panel.locator('.done');
  await done.waitFor({ state: 'visible', timeout });
  const id = Number(/#(\d+)/.exec((await done.textContent()) ?? '')?.[1]);
  expect(id).toBeGreaterThan(0);
  return id;
}

/** The one file a ref's upload stored. */
async function sourceFile(ref: Ref): Promise<string> {
  const dir = refFiles(ref).source;
  const files = await fs.readdir(dir);
  expect(files).toHaveLength(1);
  return path.join(dir, files[0]!);
}

/** Drags a box with the mouse from its bottom right to its top left (CSS px). */
async function drag(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<void> {
  await page.locator('design-curation-selection').waitFor({ state: 'attached', timeout: 5_000 });
  await page.mouse.move(box.x + box.width, box.y + box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.move(box.x, box.y, { steps: 5 });
  await page.mouse.up();
}

beforeAll(async () => {
  await run('pnpm', ['run', 'build:extension'], { cwd: REPO });

  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-ext-smoke-'));
  process.env.DC_LIBRARY_DIR = path.join(tmp, 'library');
  const webDir = path.join(tmp, 'web');
  await fs.mkdir(webDir, { recursive: true });
  const queue = { enqueue() {}, retry() {}, emit() {} } as unknown as CaptureQueue;
  const app = createApp({ queue, events: new EventHub(), importCookies: async () => {}, webDir, token: () => TOKEN });
  const port = await new Promise<number>(resolve => {
    api = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, info => resolve(info.port)) as Server;
  });
  apiBase = `http://127.0.0.1:${port}`;
  site = await startSiteServer();

  // The unpacked extension's ID comes from its path. Learn it, then relaunch with it allowlisted, which lets
  // tabCapture record without a toolbar click (Task 8).
  const profile = path.join(tmp, 'profile');
  ctx = await launch(profile, []);
  extId = new URL((await serviceWorker(ctx)).url()).host;
  await ctx.close();
  ctx = await launch(profile, [`--allowlisted-extension-id=${extId}`]);
  await serviceWorker(ctx);

  await saveSettings(apiBase, TOKEN, 'Connected · 0 refs');
}, 180_000);

afterAll(async () => {
  await ctx?.close();
  api?.close();
  site?.server.close();
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  if (tmp) await fs.rm(tmp, { recursive: true, force: true });
});

describe('chrome extension, end to end (headless)', { timeout: STEP }, () => {
  // Saves from one site are remembered so its next page joins the same ref; each test starts without that memory.
  beforeEach(async () => {
    const worker = await serviceWorker(ctx);
    await worker.evaluate(() => chrome.storage.local.remove('recentSaves'));
  });

  test('the next page of a site goes into the ref its first page made', async () => {
    const first = await openPage('/login.html');
    let id: number;
    try {
      await start(first, { kind: 'page' });
      const panel = await panelFrame(first);
      expect(await panel.getAttribute('.picker', 'data-target')).toBe('');
      await saveWithNote(panel, 'sign-in page');
      id = await savedId(panel);
    } finally {
      await first.close();
    }

    // Another page of the same site (a URL no other test saves, since an item's link counts as a duplicate).
    const next = await openPage('/login.html?step=2');
    try {
      await start(next, { kind: 'page' });
      const panel = await panelFrame(next);
      expect(await panel.getAttribute('.picker', 'data-target')).toBe(String(id));
      expect(await panel.locator('.chips').isHidden()).toBe(true);
      await saveWithNote(panel, 'the second step');
      await panel.locator('.done', { hasText: `Added to #${id}` }).waitFor({ timeout: 20_000 });
      const ref = await readRef(id);
      expect(ref.fm.items).toEqual([expect.objectContaining({
        n: 2, note: 'the second step', source: expect.objectContaining({ kind: 'link', url: `${site.base}/login.html?step=2` }),
      })]);
    } finally {
      await next.close();
    }
  });

  test('page save creates a link ref with the guessed category and note', async () => {
    const page = await openPage('/post.html');
    try {
      await start(page, { kind: 'page' });
      const panel = await panelFrame(page);
      // 127.0.0.1 is no recognised site and nothing has been remembered yet, so the guess is Web.
      expect(await pickedCategory(panel)).toBe('web');
      await saveWithNote(panel, 'warm editorial grid');
      const ref = await readRef(await savedId(panel));
      expect(ref.fm.category).toBe('web');
      expect(ref.fm.user_notes).toBe('warm editorial grid');
      // No title is sent for a page: the server fills it from its capture (spec §5), which this fake queue skips.
      expect(ref.fm.source).toMatchObject({ kind: 'link', url: `${site.base}/post.html` });
    } finally {
      await page.close();
    }
  });

  test('image save uploads the file with page_url', async () => {
    const page = await openPage('/post.html');
    try {
      const srcUrl = `${site.base}/img/cover.png`;
      await page.click('img[alt="cover"]', { button: 'right' });
      await start(page, { kind: 'image', srcUrl });
      const panel = await panelFrame(page, '.preview img.media');
      expect(await pickedCategory(panel)).toBe('graphic');
      await saveWithNote(panel, 'cover crop');
      const ref = await readRef(await savedId(panel));
      expect(ref.fm.category).toBe('graphic');
      expect(ref.fm.user_notes).toBe('cover crop');
      expect(ref.fm.title).toBe('Post page');
      expect(ref.fm.source).toMatchObject({ kind: 'upload', page_url: `${site.base}/post.html` });
      const meta = await sharp(await sourceFile(ref)).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual(['png', 800, 600]);
    } finally {
      await page.close();
    }
  });

  test('snapshot saves a PNG of the dragged area at device resolution', async () => {
    const page = await openPage('/post.html');
    try {
      expect(await page.evaluate(() => devicePixelRatio)).toBe(DSF);
      // A box well inside the first (solid #C2512E) image.
      const image = (await page.locator('img[alt="wide shot"]').boundingBox())!;
      const box = { x: Math.round(image.x) + 40, y: Math.round(image.y) + 30, width: 200, height: 120 };
      await start(page, { kind: 'snapshot' });
      await drag(page, box);
      const panel = await panelFrame(page, '.preview img.media');
      expect(await page.locator('design-curation-selection').count()).toBe(0);
      expect(await pickedCategory(panel)).toBe('web');
      await saveWithNote(panel, 'snapshot box');
      const ref = await readRef(await savedId(panel));
      expect(ref.fm.user_notes).toBe('snapshot box');
      expect(ref.fm.source).toMatchObject({ kind: 'upload', page_url: `${site.base}/post.html` });

      const { data, info } = await sharp(await sourceFile(ref)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([box.width * DSF, box.height * DSF]);
      const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
      const w = info.width - 1;
      const h = info.height - 1;
      // All four corners are the block: no overlay, border or label was captured, and the crop isn't shifted.
      expect([pixel(0, 0), pixel(w, 0), pixel(0, h), pixel(w, h)]).toEqual([BLOCK, BLOCK, BLOCK, BLOCK]);
    } finally {
      await page.close();
    }
  });

  test('duplicate page save shows Save anyway and force creates a second ref', async () => {
    let first: number;
    const page1 = await openPage('/index.html');
    try {
      await start(page1, { kind: 'page' });
      const panel = await panelFrame(page1);
      await saveWithNote(panel, 'first');
      first = await savedId(panel);
    } finally {
      await page1.close();
    }

    const page2 = await openPage('/index.html');
    try {
      await start(page2, { kind: 'page' });
      const panel = await panelFrame(page2);
      // The same site's next page defaults to the ref just made; a second copy is asked for with New ref.
      expect(await panel.getAttribute('.picker', 'data-target')).toBe(String(first));
      // The list searches the library: the ref just made is found by its number.
      await panel.locator('input[name="target"]').click();
      await panel.locator('input[name="target"]').fill(String(first));
      await panel.getByRole('option', { name: new RegExp(`^#${first} · `) }).waitFor({ timeout: 10_000 });
      await panel.getByRole('option', { name: 'New ref' }).click();
      expect(await panel.getAttribute('.picker', 'data-target')).toBe('');
      await saveWithNote(panel, 'second');
      await panel.locator('.status', { hasText: `Already in the library as #${first}` }).waitFor({ timeout: 10_000 });
      await panel.getByRole('button', { name: 'Save anyway' }).click();
      const second = await savedId(panel);
      expect(second).not.toBe(first);
      const ref = await readRef(second);
      expect(ref.fm.user_notes).toBe('second');
      expect(ref.fm.source.url).toBe(`${site.base}/index.html`);
    } finally {
      await page2.close();
    }
  });

  test('wrong token keeps notes and shows the error', async () => {
    await saveSettings(apiBase, 'not-the-token', WRONG_TOKEN);
    const before = (await listRefs()).refs.length;
    const page = await openPage('/gated.html');
    try {
      await start(page, { kind: 'page' });
      const panel = await panelFrame(page);
      await panel.click('[data-category="app"]');
      await saveWithNote(panel, 'members area');
      await panel.locator('.status.error', { hasText: WRONG_TOKEN }).waitFor({ timeout: 10_000 });
      expect(await panel.inputValue('textarea[name="notes"]')).toBe('members area');
      expect(await pickedCategory(panel)).toBe('app');
      expect((await listRefs()).refs.length).toBe(before);

      // Once the token is fixed, Save in the same panel sends the kept notes and category.
      await saveSettings(apiBase, TOKEN, 'Connected ·');
      await panel.click('[data-action="save"]');
      const ref = await readRef(await savedId(panel));
      expect(ref.fm.category).toBe('app');
      expect(ref.fm.user_notes).toBe('members area');
    } finally {
      await saveSettings(apiBase, TOKEN, 'Connected ·');
      await page.close();
    }
  });

  test('panel works on hostile.html', async () => {
    const page = await ctx.newPage();
    try {
      const response = await page.goto(`${site.base}/hostile.html`);
      // The page is as hostile as intended: a strict CSP that is enforced, and an overlay over everything.
      expect(response?.headers()['content-security-policy']).toBe("default-src 'self'");
      expect(await page.evaluate(() => (window as unknown as { inlineScriptRan?: boolean }).inlineScriptRan)).toBeUndefined();
      expect(await page.evaluate(() => document.elementFromPoint(500, 350)?.id)).toBe('overlay');
      await page.close();

      const hostile = await openPage('/hostile.html');
      try {
        await start(hostile, { kind: 'page' });
        const panel = await panelFrame(hostile);
        // The panel is what the pointer hits, above the overlay.
        const box = (await hostile.locator('design-curation-panel').boundingBox())!;
        expect(box.width).toBe(360);
        expect(box.height).toBeGreaterThan(100);
        const hit = await hostile.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.localName, [box.x + box.width / 2, box.y + box.height / 2]);
        expect(hit).toBe('design-curation-panel');
        await panel.click('[data-category="graphic"]');
        expect(await pickedCategory(panel)).toBe('graphic');
        await saveWithNote(panel, 'survived the overlay');
        const ref = await readRef(await savedId(panel));
        expect(ref.fm.category).toBe('graphic');
        expect(ref.fm.user_notes).toBe('survived the overlay');
        expect(ref.fm.source.url).toBe(`${site.base}/hostile.html`);
      } finally {
        await hostile.close();
      }
    } finally {
      if (!page.isClosed()) await page.close();
    }
  });

  test('recording saves a clip that the server can read', async () => {
    const page = await openPage('/motion.html');
    try {
      await page.mouse.click(900, 650); // focus the page, as the user's click would
      const stage = (await page.locator('#stage').boundingBox())!;
      const box = { x: stage.x + 20, y: stage.y + 20, width: 300, height: 180 };
      await start(page, { kind: 'recording' });
      await drag(page, box);
      await page.locator('design-curation-recording').waitFor({ state: 'attached', timeout: 10_000 });
      await page.waitForTimeout(3_000);
      await page.keyboard.press('Escape');

      const panel = await panelFrame(page, '.preview video.media');
      expect(await page.locator('design-curation-recording').count()).toBe(0);
      expect(await pickedCategory(panel)).toBe('motion');
      await saveWithNote(panel, 'slide timing');
      const ref = await readRef(await savedId(panel, 40_000));
      expect(ref.fm.category).toBe('motion');
      expect(ref.fm.user_notes).toBe('slide timing');

      // Headless tab audio is silent, so only the picture is checked here; audio is on the manual checklist.
      const file = await sourceFile(ref);
      expect(path.basename(file)).toMatch(/^recording-127\.0\.0\.1-\d{8}-\d{6}\.(mp4|webm)$/);
      const info = await probe(file);
      expect(info.hasVideo).toBe(true);
      expect(info.duration).toBeGreaterThan(2);
      expect([info.width, info.height]).toEqual([box.width * DSF, box.height * DSF]);
      const { stdout } = await run('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file]);
      expect(Number(stdout.trim())).toBeGreaterThan(30);
    } finally {
      await page.close();
    }
  });
});
