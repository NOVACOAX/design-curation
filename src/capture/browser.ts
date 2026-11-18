import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import type { BrowserContext, Cookie, Page } from 'playwright';
import { paths } from '../core/config.ts';

export const DESKTOP_VIEWPORT = { width: 1440, height: 900 };
const RECORDING_SIZE = { width: 1280, height: 800 };

export type ContextOptions = { headed?: boolean; recordVideoDir?: string };

// ---------------------------------------------------------------------------
// Persistent profile, one context at a time
// ---------------------------------------------------------------------------

/** Callers queue here: Chromium cannot open one profile directory twice. */
let queueTail: Promise<void> = Promise.resolve();
/** Headed (sign-in) callers that are running or waiting. */
let headedCount = 0;

/** Thrown when a headless capture asks for the profile while a sign-in window is open or waiting for it. */
export class ProfileBusyError extends Error {
  constructor() {
    super(
      'The browser profile is busy with a sign-in window; try the capture again once it has been closed.',
    );
    this.name = 'ProfileBusyError';
  }
}

/** Emits `'closed'` when the last sign-in window has closed and the profile is free for captures again. */
export const signInEvents = new EventEmitter();

/**
 * Runs `fn` with the shared Playwright profile (`paths().profile`), keeping the user's sign-ins between runs.
 * Callers take turns. A headed sign-in window waits for a running capture to finish, so the user is never
 * turned away; a headless capture asked for while a sign-in window is open (or waiting) is rejected with
 * `ProfileBusyError`, and the caller retries after `signInEvents` emits `'closed'`.
 */
export async function withContext<T>(
  fn: (ctx: BrowserContext) => Promise<T>,
  opts: ContextOptions = {},
): Promise<T> {
  const headed = Boolean(opts.headed);
  if (!headed && headedCount > 0) throw new ProfileBusyError();
  if (headed) headedCount++;

  const previous = queueTail;
  let release!: () => void;
  queueTail = new Promise<void>(resolve => {
    release = resolve;
  });

  try {
    await previous;
    const ctx = await chromium.launchPersistentContext(paths().profile, {
      headless: !headed,
      // A headed window keeps its own size so the user can resize it.
      viewport: headed ? null : DESKTOP_VIEWPORT,
      ...(opts.recordVideoDir
        ? { recordVideo: { dir: opts.recordVideoDir, size: RECORDING_SIZE } }
        : {}),
    });
    try {
      return await fn(ctx);
    } finally {
      await ctx.close().catch(() => undefined);
    }
  } finally {
    release();
    if (headed && --headedCount === 0) signInEvents.emit('closed');
  }
}

export type SignInSession = { finalUrl: string; cookies: Cookie[] };

/**
 * Opens `url` in a visible window on the shared profile; resolves when the user closes the window, with the last
 * top-level page URL seen (so a short link that redirected is known by where it ended up) and the window's
 * cookies.
 *
 * The cookies are read from the live browser, not from the profile afterwards: on macOS, Playwright's headed
 * Chromium and its headless shell can't decrypt each other's stored cookies (the headless one deletes them),
 * and session cookies never survive a relaunch. Closing the last tab leaves the browser running, so the
 * cookies are read then; if the browser quits outright, the snapshot taken every `pollMs` stands in.
 */
export async function openSignInSession(url: string, { pollMs = 1000 } = {}): Promise<SignInSession> {
  return withContext(
    async ctx => {
      let finalUrl = url;
      let cookies: Cookie[] = [];
      let open = true;
      const snapshot = async () => {
        if (!open) return;
        try {
          const now = await ctx.cookies();
          if (open) cookies = now;
        } catch {
          // The browser went away mid-read; keep the last snapshot.
        }
      };
      const track = (page: Page) => {
        page.on('framenavigated', frame => {
          if (frame !== page.mainFrame()) return;
          const next = frame.url();
          if (next && next !== 'about:blank') finalUrl = next;
        });
      };
      const closed = new Promise<'quit' | 'empty'>(resolve => {
        ctx.on('close', () => {
          open = false;
          resolve('quit');
        });
        // Closing the last real tab means the user is done. Blank tabs don't count: a stray empty window
        // (a new tab, or one left off-screen) would otherwise keep the helper waiting and the profile
        // locked, so every later sign-in fails with "profile already in use".
        const checkEmpty = () => {
          if (ctx.pages().every(p => p.url() === 'about:blank')) resolve('empty');
        };
        ctx.on('page', page => {
          track(page);
          page.on('close', checkEmpty);
        });
        for (const page of ctx.pages()) {
          track(page);
          page.on('close', checkEmpty);
        }
      });
      const poll = setInterval(() => void snapshot(), pollMs);
      try {
        await snapshot();
        const page = ctx.pages()[0] ?? (await ctx.newPage());
        // A failed navigation still leaves the window open so the user can type the address themselves.
        await page.goto(url).catch(() => undefined);
        if ((await closed) === 'empty') await snapshot();
      } finally {
        clearInterval(poll);
        open = false;
      }
      return { finalUrl, cookies };
    },
    { headed: true },
  );
}

/** `openSignInSession`, for callers that only need where the window ended up. */
export async function openSignIn(url: string): Promise<string> {
  return (await openSignInSession(url)).finalUrl;
}

// ---------------------------------------------------------------------------
// Cookies for yt-dlp
// ---------------------------------------------------------------------------

export function cookieMatchesHost(cookie: Cookie, host: string): boolean {
  const domain = cookie.domain.replace(/^\./, '').toLowerCase();
  const bare = host.replace(/^www\./, '');
  return host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${bare}`);
}

function netscapeLine(cookie: Cookie): string {
  const subdomains = cookie.domain.startsWith('.');
  const expires = cookie.expires > 0 ? Math.floor(cookie.expires) : 0;
  return [
    `${cookie.httpOnly ? '#HttpOnly_' : ''}${cookie.domain}`,
    subdomains ? 'TRUE' : 'FALSE',
    cookie.path || '/',
    cookie.secure ? 'TRUE' : 'FALSE',
    String(expires),
    cookie.name,
    cookie.value,
  ].join('\t');
}

/** Writes the profile's cookies for `url`'s site as a Netscape cookies.txt that yt-dlp reads. */
export async function exportCookies(url: string, outFile: string): Promise<string> {
  const host = new URL(url).hostname.toLowerCase();
  const cookies = await withContext(ctx => ctx.cookies());
  const lines = [
    '# Netscape HTTP Cookie File',
    '# Written by design-curation for yt-dlp. Delete after use.',
    ...cookies.filter(c => cookieMatchesHost(c, host)).map(netscapeLine),
  ];
  await fs.mkdir(path.dirname(outFile), { recursive: true });
  await fs.writeFile(outFile, `${lines.join('\n')}\n`, { mode: 0o600 });
  return outFile;
}

/** The profile's cookies for any of `hosts`, for a helper that uploads them to another machine. */
export async function cookiesForHosts(hosts: string[]): Promise<Cookie[]> {
  const wanted = hosts.map(host => host.toLowerCase());
  const cookies = await withContext(ctx => ctx.cookies());
  return cookies.filter(cookie => wanted.some(host => cookieMatchesHost(cookie, host)));
}

/** Adds cookies to the profile. Waits its turn on the profile like any capture. */
export async function importCookies(cookies: Cookie[]): Promise<void> {
  await withContext(ctx => ctx.addCookies(cookies));
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

const GOTO_TIMEOUT_MS = 30_000;
const IDLE_WAIT_MS = 5_000;

/** Navigates and waits for load, then (best effort) for the network to settle and web fonts to be ready. */
export async function gotoSettled(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'load', timeout: GOTO_TIMEOUT_MS });
  await page.waitForLoadState('networkidle', { timeout: IDLE_WAIT_MS }).catch(() => undefined);
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
}

/** Scrolls to the bottom in steps (so lazy content and scroll reveals fire), then back to the top. */
export async function scrollThrough(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const step = Math.max(200, Math.floor(window.innerHeight * 0.8));
    const limit = 60;
    for (let i = 0; i < limit; i++) {
      window.scrollBy({ top: step, behavior: 'instant' });
      await wait(120);
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2) break;
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
    await wait(300);
  });
}

/** A login page, judged by its address, or by a password field on a page with almost nothing else. */
export async function isLoginWall(page: Page): Promise<boolean> {
  const pathname = new URL(page.url()).pathname;
  if (/(login|signin|accounts\/login)/i.test(pathname)) return true;
  return page.evaluate(() => {
    const hasPassword = document.querySelector('input[type=password]') !== null;
    const textLength = (document.body?.innerText ?? '').trim().length;
    return hasPassword && textLength < 400;
  });
}

// ---------------------------------------------------------------------------
// Computed styles
// ---------------------------------------------------------------------------

export type StyleRole = 'h1' | 'h2' | 'h3' | 'body' | 'button' | 'nav' | 'label';

export type StylesJson = {
  fonts: { family: string; weight: string; size: string; role: StyleRole }[];
  loaded_faces: string[];
  colours: { hex: string; role: 'text' | 'background' | 'border'; weight: number }[];
};

/** Reads the real fonts, loaded font faces and area-weighted colours from the live page. */
export async function extractStyles(page: Page): Promise<StylesJson> {
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);
  return page.evaluate((): StylesJson => {
    type Role = 'h1' | 'h2' | 'h3' | 'body' | 'button' | 'nav' | 'label';
    const isRendered = (el: Element): boolean => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };

    // --- fonts: the first rendered element of each kind
    const selectors: [Role, string][] = [
      ['h1', 'h1'], ['h2', 'h2'], ['h3', 'h3'], ['body', 'p'],
      ['button', 'button'], ['nav', 'nav a'], ['label', 'label'],
    ];
    const fonts: StylesJson['fonts'] = [];
    for (const [role, selector] of selectors) {
      const el = Array.from(document.querySelectorAll(selector)).find(isRendered);
      if (!el) continue;
      const style = getComputedStyle(el);
      fonts.push({ family: style.fontFamily, weight: style.fontWeight, size: style.fontSize, role });
    }

    // --- fonts the browser actually downloaded and decoded
    const loaded_faces: string[] = [];
    document.fonts.forEach(face => {
      if (face.status !== 'loaded') return;
      const family = face.family.replace(/^["']|["']$/g, '');
      const italic = face.style !== 'normal' ? ` ${face.style}` : '';
      loaded_faces.push(`${family} ${face.weight}${italic}`);
    });

    // --- colours: any CSS colour syntax to #RRGGBB, via a canvas pixel
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    const cache = new Map<string, string | null>();
    const toHex = (css: string): string | null => {
      if (cache.has(css)) return cache.get(css)!;
      g.clearRect(0, 0, 1, 1);
      g.fillStyle = '#000000';
      g.fillStyle = css;
      g.fillRect(0, 0, 1, 1);
      const [r, gr, b, a] = g.getImageData(0, 0, 1, 1).data as unknown as number[];
      const hex = a === 0
        ? null
        : `#${[r, gr, b].map(v => v!.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
      cache.set(css, hex);
      return hex;
    };

    const totals = {
      text: new Map<string, number>(),
      background: new Map<string, number>(),
      border: new Map<string, number>(),
    };
    const add = (role: keyof typeof totals, css: string, weight: number): void => {
      const hex = toHex(css);
      if (hex) totals[role].set(hex, (totals[role].get(hex) ?? 0) + weight);
    };

    const elements = [document.documentElement, document.body, ...Array.from(document.body.querySelectorAll('*'))]
      .slice(0, 5000);
    for (const el of elements) {
      if (!isRendered(el)) continue;
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      const style = getComputedStyle(el);
      add('background', style.backgroundColor, area);
      const hasOwnText = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent!.trim() !== '');
      if (hasOwnText) add('text', style.color, area);
      if (parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none') {
        add('border', style.borderTopColor, area);
      }
    }
    // A page with no background of its own paints on the browser's white canvas.
    const root = getComputedStyle(document.documentElement).backgroundColor;
    const body = getComputedStyle(document.body).backgroundColor;
    if (toHex(root) === null && toHex(body) === null) {
      add('background', '#ffffff', window.innerWidth * window.innerHeight);
    }

    const colours: StylesJson['colours'] = [];
    for (const role of ['text', 'background', 'border'] as const) {
      const sum = Array.from(totals[role].values()).reduce((a, b) => a + b, 0);
      Array.from(totals[role].entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .forEach(([hex, weight]) => {
          colours.push({ hex, role, weight: Math.round((weight / sum) * 10000) / 10000 });
        });
    }
    return { fonts, loaded_faces, colours };
  });
}
