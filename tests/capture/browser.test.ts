import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

type LaunchOptions = { headless: boolean; viewport: unknown; recordVideo?: unknown };

class FakePage extends EventEmitter {
  frame = { url: () => this.currentUrl };
  currentUrl = 'about:blank';
  mainFrame = () => this.frame;
  url = () => this.currentUrl;
  /** Simulates a top-level navigation. */
  navigate(url: string) {
    this.currentUrl = url;
    this.emit('framenavigated', this.frame);
  }
  goto = vi.fn(async () => undefined);
  isClosed = false;
  close = vi.fn(async () => {
    this.isClosed = true;
    this.emit('close');
  });
}

class FakeContext extends EventEmitter {
  pageList: FakePage[] = [];
  cookieList: Record<string, unknown>[] = [];
  closed = false;
  pages = () => this.pageList.filter(p => !p.isClosed);
  newPage = vi.fn(async () => {
    const page = new FakePage();
    this.pageList.push(page);
    this.emit('page', page);
    return page;
  });
  cookies = vi.fn(async () => {
    if (this.closed) throw new Error('Target page, context or browser has been closed');
    return this.cookieList;
  });
  addCookies = vi.fn(async (cookies: Record<string, unknown>[]) => {
    this.cookieList.push(...cookies);
  });
  close = vi.fn(async () => {
    this.closed = true;
    this.emit('close');
  });
}

const mock = vi.hoisted(() => ({
  launches: [] as { dir: string; opts: unknown }[],
  contexts: [] as unknown[],
  cookies: [] as Record<string, unknown>[],
  launchGate: null as Promise<void> | null,
}));

vi.mock('playwright', () => ({
  chromium: {
    launchPersistentContext: async (dir: string, opts: unknown) => {
      mock.launches.push({ dir, opts });
      await mock.launchGate;
      const ctx = new FakeContext();
      ctx.cookieList = mock.cookies;
      mock.contexts.push(ctx);
      return ctx;
    },
  },
}));

const { withContext, openSignIn, openSignInSession, exportCookies, importCookies, cookiesForHosts, ProfileBusyError, signInEvents } = await import('../../src/capture/browser.ts');

let tmp: string;
const savedProfile = process.env.DC_PROFILE_DIR;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-browser-'));
  process.env.DC_PROFILE_DIR = path.join(tmp, 'profile');
  mock.launches.length = 0;
  mock.contexts.length = 0;
  mock.cookies = [];
  mock.launchGate = null;
});

afterEach(async () => {
  if (savedProfile === undefined) delete process.env.DC_PROFILE_DIR;
  else process.env.DC_PROFILE_DIR = savedProfile;
  await fs.rm(tmp, { recursive: true, force: true });
});

const launchOpts = (i: number) => mock.launches[i]!.opts as LaunchOptions;

describe('withContext', () => {
  test('opens the profile from paths().profile, headless by default, and closes afterwards', async () => {
    const result = await withContext(async ctx => {
      expect((ctx as unknown as FakeContext).closed).toBe(false);
      return 42;
    });
    expect(result).toBe(42);
    expect(mock.launches[0]!.dir).toBe(path.join(tmp, 'profile'));
    expect(launchOpts(0).headless).toBe(true);
    expect((mock.contexts[0] as FakeContext).closed).toBe(true);
  });

  test('passes the video directory through as a recording', async () => {
    await withContext(async () => undefined, { recordVideoDir: '/somewhere' });
    expect(launchOpts(0).recordVideo).toMatchObject({ dir: '/somewhere' });
  });

  test('closes the context and releases the profile when the callback throws', async () => {
    await expect(withContext(async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect((mock.contexts[0] as FakeContext).closed).toBe(true);
    await expect(withContext(async () => 'next')).resolves.toBe('next');
  });

  test('a second caller waits for the first to finish instead of opening the profile twice', async () => {
    const order: string[] = [];
    let finishFirst!: () => void;
    const first = withContext(async () => {
      order.push('first start');
      await new Promise<void>(resolve => { finishFirst = resolve; });
      order.push('first end');
    });
    const second = withContext(async () => { order.push('second start'); });
    await vi.waitFor(() => expect(order).toContain('first start'));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(order).toEqual(['first start']);
    expect(mock.launches).toHaveLength(1);
    finishFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(['first start', 'first end', 'second start']);
  });

  test('a headed sign-in waits for a running headless capture instead of being rejected', async () => {
    const order: string[] = [];
    let finishCapture!: () => void;
    const capture = withContext(async () => {
      order.push('capture start');
      await new Promise<void>(resolve => { finishCapture = resolve; });
      order.push('capture end');
    });
    await vi.waitFor(() => expect(order).toContain('capture start'));
    const signIn = withContext(async () => { order.push('sign-in start'); }, { headed: true });
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(order).toEqual(['capture start']);
    expect(mock.launches).toHaveLength(1);
    finishCapture();
    await Promise.all([capture, signIn]);
    expect(order).toEqual(['capture start', 'capture end', 'sign-in start']);
    expect(launchOpts(1).headless).toBe(false);
  });

  test('a headless capture is rejected while a sign-in window is open or waiting', async () => {
    let finishHeaded!: () => void;
    const headed = withContext(() => new Promise<void>(resolve => { finishHeaded = resolve; }), { headed: true });
    await vi.waitFor(() => expect(mock.launches).toHaveLength(1));
    const error = await withContext(async () => undefined).catch(e => e);
    expect(error).toBeInstanceOf(ProfileBusyError);
    expect(error.message).toMatch(/profile is busy/);
    finishHeaded();
    await headed;
    // A rejected request leaves nothing locked.
    await expect(withContext(async () => 'ok')).resolves.toBe('ok');
  });

  test('a headless capture is also rejected while a sign-in is only waiting its turn', async () => {
    let finishCapture!: () => void;
    const capture = withContext(() => new Promise<void>(resolve => { finishCapture = resolve; }));
    await vi.waitFor(() => expect(mock.launches).toHaveLength(1));
    const signIn = withContext(async () => undefined, { headed: true });
    await expect(withContext(async () => undefined)).rejects.toBeInstanceOf(ProfileBusyError);
    finishCapture();
    await Promise.all([capture, signIn]);
  });

  test('signInEvents emits "closed" once the last sign-in window is done', async () => {
    const closed = vi.fn();
    signInEvents.on('closed', closed);
    try {
      let finishFirst!: () => void;
      const first = withContext(() => new Promise<void>(resolve => { finishFirst = resolve; }), { headed: true });
      const second = withContext(async () => undefined, { headed: true });
      await vi.waitFor(() => expect(mock.launches).toHaveLength(1));
      finishFirst();
      await Promise.all([first, second]);
      expect(closed).toHaveBeenCalledTimes(1); // not between the two windows
      await withContext(async () => undefined); // headless runs do not signal
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      signInEvents.off('closed', closed);
    }
  });

  test('signInEvents also emits when a sign-in fails to start', async () => {
    const closed = vi.fn();
    signInEvents.on('closed', closed);
    try {
      await expect(withContext(async () => { throw new Error('boom'); }, { headed: true })).rejects.toThrow('boom');
      expect(closed).toHaveBeenCalledTimes(1);
    } finally {
      signInEvents.off('closed', closed);
    }
  });
});

describe('openSignIn', () => {
  test('opens a headed window at the url and resolves when the window closes', async () => {
    const done = vi.fn();
    const promise = openSignIn('https://example.com/login').then(done);
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    expect(launchOpts(0).headless).toBe(false);
    expect(launchOpts(0).viewport).toBeNull();
    expect(ctx.pageList[0]!.goto).toHaveBeenCalledWith('https://example.com/login');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(done).not.toHaveBeenCalled();

    await ctx.pageList[0]!.close(); // the user closes the last tab
    await promise;
    expect(done).toHaveBeenCalled();
  });

  test('resolves with the last top-level url seen, across pages', async () => {
    const promise = openSignIn('https://pin.it/x');
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    const first = ctx.pageList[0]!;
    first.navigate('https://pin.it/x');
    first.navigate('https://www.pinterest.com/login');
    // A subframe navigation is not the page's url.
    first.emit('framenavigated', { url: () => 'https://ads.example.com/frame' });
    const second = await ctx.newPage(); // popup or new tab
    second.navigate('https://www.pinterest.com/pin/1');
    await first.close();
    await second.close();
    expect(await promise).toBe('https://www.pinterest.com/pin/1');
  });

  test('resolves with the starting url when nothing navigated', async () => {
    const promise = openSignIn('https://example.com/login');
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    await ctx.pageList[0]!.close();
    expect(await promise).toBe('https://example.com/login');
  });
});

describe('openSignInSession', () => {
  const sid = { name: 'sid', value: 'v', domain: '.instagram.com', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' };

  test('reads the cookies from the live window when its last tab closes, session cookies included', async () => {
    const promise = openSignInSession('https://www.instagram.com/p/abc/');
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    ctx.pageList[0]!.navigate('https://www.instagram.com/accounts/login/');
    ctx.cookieList.push(sid); // set by the login, after the last snapshot
    await ctx.pageList[0]!.close();
    expect(await promise).toEqual({ finalUrl: 'https://www.instagram.com/accounts/login/', cookies: [sid] });
    expect(ctx.closed).toBe(true);
  });

  test('keeps the last cookies seen when the browser quits outright', async () => {
    const promise = openSignInSession('https://www.instagram.com/p/abc/', { pollMs: 5 });
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    ctx.cookieList.push(sid);
    await vi.waitFor(() => expect(ctx.cookies.mock.calls.length).toBeGreaterThan(1));
    await ctx.close(); // Cmd-Q: the context is gone before anyone can ask it
    expect((await promise).cookies).toEqual([sid]);
  });

  test('finishes when only blank tabs are left, so a stray empty window cannot hold the profile', async () => {
    const promise = openSignInSession('https://www.instagram.com/p/abc/');
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    ctx.pageList[0]!.navigate('https://www.instagram.com/accounts/login/');
    await ctx.newPage(); // a new tab or window that stays on about:blank, possibly off-screen
    ctx.cookieList.push(sid);
    await ctx.pageList[0]!.close(); // the user closes the Instagram window
    expect(await promise).toEqual({ finalUrl: 'https://www.instagram.com/accounts/login/', cookies: [sid] });
    expect(ctx.closed).toBe(true); // the blank window goes with it
  });

  test('openSignIn still resolves with just the final url', async () => {
    const promise = openSignIn('https://example.com/login');
    await vi.waitFor(() => expect(mock.contexts).toHaveLength(1));
    const ctx = mock.contexts[0] as FakeContext;
    await vi.waitFor(() => expect(ctx.pageList).toHaveLength(1));
    await ctx.pageList[0]!.close();
    expect(await promise).toBe('https://example.com/login');
  });
});

describe('importCookies', () => {
  test('adds the cookies to the profile through withContext', async () => {
    const cookies = [
      { name: 'sid', value: 'v', domain: '.instagram.com', path: '/', expires: 1900000000, httpOnly: true, secure: true, sameSite: 'Lax' as const },
    ];
    await importCookies(cookies);
    expect(mock.launches).toHaveLength(1);
    expect(launchOpts(0).headless).toBe(true);
    const ctx = mock.contexts[0] as FakeContext;
    expect(ctx.addCookies).toHaveBeenCalledWith(cookies);
    expect(ctx.closed).toBe(true);
  });
});

describe('cookiesForHosts', () => {
  test('returns cookies matching any of the hosts', async () => {
    mock.cookies = [
      { name: 'a', value: '1', domain: '.instagram.com', path: '/', expires: -1, httpOnly: false, secure: false },
      { name: 'b', value: '2', domain: 'www.pinterest.com', path: '/', expires: -1, httpOnly: false, secure: false },
      { name: 'c', value: '3', domain: '.example.com', path: '/', expires: -1, httpOnly: false, secure: false },
      { name: 'd', value: '4', domain: '.notinstagram.com', path: '/', expires: -1, httpOnly: false, secure: false },
    ];
    const found = await cookiesForHosts(['www.instagram.com', 'pinterest.com']);
    expect(found.map(c => c.name)).toEqual(['a', 'b']);
    expect(await cookiesForHosts([])).toEqual([]);
  });
});

describe('exportCookies', () => {
  test('writes only that site\'s cookies in Netscape format', async () => {
    mock.cookies = [
      { name: 'sessionid', value: 'abc', domain: '.instagram.com', path: '/', expires: 1900000000.5, httpOnly: true, secure: true },
      { name: 'csrftoken', value: 'xyz', domain: 'www.instagram.com', path: '/', expires: -1, httpOnly: false, secure: false },
      { name: 'other', value: 'nope', domain: '.example.com', path: '/', expires: -1, httpOnly: false, secure: false },
      { name: 'lookalike', value: 'nope', domain: '.notinstagram.com', path: '/', expires: -1, httpOnly: false, secure: false },
    ];
    const out = path.join(tmp, 'cookies.txt');
    expect(await exportCookies('https://www.instagram.com/p/abc/', out)).toBe(out);
    const lines = (await fs.readFile(out, 'utf8')).trim().split('\n');
    expect(lines[0]).toBe('# Netscape HTTP Cookie File');
    expect(lines.slice(2)).toEqual([
      '#HttpOnly_.instagram.com\tTRUE\t/\tTRUE\t1900000000\tsessionid\tabc',
      'www.instagram.com\tFALSE\t/\tFALSE\t0\tcsrftoken\txyz',
    ]);
    expect((await fs.stat(out)).mode & 0o777).toBe(0o600);
  });
});
