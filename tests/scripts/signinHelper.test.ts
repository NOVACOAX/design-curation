import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Cookie } from 'playwright';
import {
  PROFILE_IN_USE, TOKEN_REJECTED, failureMessage, fromSession, notificationScript, parseSignInLink, readConfig, runSignIn, writeConfig,
} from '../../scripts/signin-helper.ts';
import type { SignInDeps } from '../../scripts/signin-helper.ts';
import {
  HELPER_ID, appletSource, installHelper, removeHelper, helperPaths, shQuote, stagingPath,
} from '../../scripts/install-signin-helper.ts';
import type { HelperPaths } from '../../scripts/install-signin-helper.ts';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-signin-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const cookie = (name: string, domain: string): Cookie => ({
  name, value: 'v', domain, path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax',
});

const CFG = { server: 'http://server.test:4637', token: 'tok' };

function deps(over: Partial<SignInDeps> & { routes?: Record<string, (init?: RequestInit) => Response> } = {}) {
  const routes = over.routes ?? {
    'GET /api/refs/7': () => json({ fm: { id: 7, source: { kind: 'link', url: 'https://pin.it/x' } }, files: {}, body: '' }),
    'POST /api/refs/7/cookies': () => json({ ok: true, imported: 2, dropped: 0 }),
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const handler = routes[`${(init?.method ?? 'GET').toUpperCase()} ${url.pathname}`];
    return handler ? handler(init) : json({ error: 'Not found' }, 404);
  });
  const d = {
    cfg: CFG,
    fetch: fetchMock as unknown as typeof fetch,
    openSignIn: vi.fn(async () => 'https://www.pinterest.com/pin/1'),
    cookiesForHosts: vi.fn(async () => [cookie('a', '.pinterest.com'), cookie('b', 'pin.it')]),
    notify: vi.fn(),
    ...over,
  };
  return { d, fetchMock };
}

test('parseSignInLink accepts ref links and rejects others', () => {
  expect(parseSignInLink('design-curation-signin://ref/7')).toBe(7);
  expect(parseSignInLink('design-curation-signin://ref/123/')).toBe(123);
  for (const bad of [
    'design-curation-signin://ref/',
    'design-curation-signin://ref/0',
    'design-curation-signin://ref/7?url=https://evil.test',
    'design-curation-signin://ref/../7',
    'design-curation-signin://other/7',
    'https://ref/7',
    'design-curation-signin://ref/1e3',
  ]) {
    expect(() => parseSignInLink(bad), bad).toThrow();
  }
});

test('writeConfig writes mode 600 and readConfig reads it back', async () => {
  const f = path.join(tmp, 'nested', 'signin.json');
  await writeConfig({ server: 'http://server.test:4637/', token: ' tok\n' }, f);
  expect((await fs.stat(f)).mode & 0o777).toBe(0o600);
  expect(await readConfig(f)).toEqual({ server: 'http://server.test:4637', token: 'tok' });
});

test('writeConfig drops quotes copied with the token', async () => {
  const f = path.join(tmp, 'quoted.json');
  await writeConfig({ server: 'http://server.test:4637', token: '"tok"' }, f);
  expect((await readConfig(f)).token).toBe('tok');
});

test('writeConfig tightens an existing file to 600', async () => {
  const f = path.join(tmp, 'signin.json');
  await fs.writeFile(f, '{}', { mode: 0o644 });
  await writeConfig(CFG, f);
  expect((await fs.stat(f)).mode & 0o777).toBe(0o600);
});

test('readConfig explains how to set the token when there is no config', async () => {
  await expect(readConfig(path.join(tmp, 'missing.json'))).rejects.toThrow(/--set-token/);
  const f = path.join(tmp, 'bad.json');
  await fs.writeFile(f, JSON.stringify({ server: 'ftp://x', token: 'tok' }));
  await expect(readConfig(f)).rejects.toThrow(/--set-token/);
});

test('runSignIn posts cookies for both hosts', async () => {
  const { d, fetchMock } = deps();
  await runSignIn(7, d);

  expect(d.openSignIn).toHaveBeenCalledWith('https://pin.it/x');
  expect(d.cookiesForHosts).toHaveBeenCalledWith(['pin.it', 'www.pinterest.com']);
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
  expect(String(post[0])).toBe('http://server.test:4637/api/refs/7/cookies');
  const body = JSON.parse(String(post[1]!.body)) as { cookies: Cookie[]; finalUrl: string };
  expect(body.finalUrl).toBe('https://www.pinterest.com/pin/1');
  expect(body.cookies.map(c => c.name)).toEqual(['a', 'b']);
  for (const [, init] of fetchMock.mock.calls) {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok');
  }
  expect(d.notify).toHaveBeenCalledWith('Signed in: 2 cookies sent; the capture is running again.');
});

test('a server on this computer needs no token, and gets no Authorization header', async () => {
  const f = path.join(tmp, 'local.json');
  await writeConfig({ server: 'http://127.0.0.1:4637', token: '' }, f);
  expect(await readConfig(f)).toEqual({ server: 'http://127.0.0.1:4637', token: '' });
  await expect(writeConfig({ server: 'http://server.test:4637', token: '' }, f)).rejects.toThrow(/token must not be empty/);

  const { d, fetchMock } = deps({ cfg: { server: 'http://127.0.0.1:4637', token: '' } });
  await runSignIn(7, d);
  expect(fetchMock).toHaveBeenCalled();
  for (const [, init] of fetchMock.mock.calls) expect(new Headers(init?.headers).has('authorization')).toBe(false);
});

test('runSignIn reports a rejected token', async () => {
  const { d } = deps({ routes: { 'GET /api/refs/7': () => json({ error: 'Wrong token' }, 401) } });
  await runSignIn(7, d);
  expect(d.notify).toHaveBeenCalledWith(TOKEN_REJECTED);
  expect(TOKEN_REJECTED).toBe('Token rejected; run pnpm run signin-helper -- --set-token');
  expect(d.openSignIn).not.toHaveBeenCalled();
});

test('runSignIn reports a token rejected at upload', async () => {
  const { d } = deps({
    routes: {
      'GET /api/refs/7': () => json({ fm: { id: 7, source: { kind: 'link', url: 'https://pin.it/x' } } }),
      'POST /api/refs/7/cookies': () => json({ error: 'Wrong token' }, 401),
    },
  });
  await runSignIn(7, d);
  expect(d.notify).toHaveBeenCalledWith(TOKEN_REJECTED);
});

test('runSignIn ignores a final page that is not http(s)', async () => {
  const { d, fetchMock } = deps({ openSignIn: vi.fn(async () => 'chrome-error://chromewebdata/') });
  await runSignIn(7, d);
  expect(d.cookiesForHosts).toHaveBeenCalledWith(['pin.it']);
  const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
  expect(JSON.parse(String(post[1]!.body))).not.toHaveProperty('finalUrl');
});

test('runSignIn sends nothing when the site set no cookies', async () => {
  const { d, fetchMock } = deps({ cookiesForHosts: vi.fn(async () => []) });
  await runSignIn(7, d);
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  expect(d.notify).toHaveBeenCalledWith(expect.stringMatching(/No cookies/));
});

test('runSignIn throws the server error for a ref with no link', async () => {
  const { d } = deps({ routes: { 'GET /api/refs/7': () => json({ fm: { id: 7, source: { kind: 'file' } } }) } });
  await expect(runSignIn(7, d)).rejects.toThrow('This ref has no link to sign in to');
  const missing = deps({ routes: {} });
  await expect(runSignIn(7, missing.d)).rejects.toThrow('Not found');
});

test('fromSession serves the cookies from the sign-in window, filtered by host', async () => {
  const open = vi.fn(async () => ({
    finalUrl: 'https://www.pinterest.com/pin/1',
    cookies: [cookie('a', '.pinterest.com'), cookie('g', '.google.com'), cookie('b', 'pin.it')],
  }));
  const { openSignIn, cookiesForHosts } = fromSession(open);
  expect(await openSignIn('https://pin.it/x')).toBe('https://www.pinterest.com/pin/1');
  expect(open).toHaveBeenCalledWith('https://pin.it/x');
  expect((await cookiesForHosts(['pin.it', 'WWW.pinterest.com'])).map(c => c.name)).toEqual(['a', 'b']);
});

test('notificationScript escapes quotes and backslashes', () => {
  expect(notificationScript('say "hi" \\ bye')).toBe(
    'display notification "say \\"hi\\" \\\\ bye" with title "Design Curation Sign-In"',
  );
});

// ---------------------------------------------------------------------------
// Installer
// ---------------------------------------------------------------------------

let p: HelperPaths;
const calls: string[][] = [];
/** Fakes osacompile by writing a minimal applet bundle, and records every command. */
const exec = async (cmd: string, args: string[]) => {
  calls.push([cmd, ...args]);
  if (cmd === 'osacompile') {
    const out = args[args.indexOf('-o') + 1]!;
    await fs.mkdir(path.join(out, 'Contents'), { recursive: true });
    await fs.writeFile(path.join(out, 'Contents', 'Info.plist'), '<plist><dict></dict></plist>');
  }
  if (cmd === 'plutil' && args[0] === '-replace' && args[1] === 'CFBundleIdentifier') {
    const plist = args.at(-1)!;
    await fs.writeFile(plist, `<plist><dict><key>CFBundleIdentifier</key><string>${args[3]}</string></dict></plist>`);
  }
  return { stdout: '', stderr: '' };
};

const exists = (file: string) => fs.access(file).then(() => true, () => false);

beforeEach(async () => {
  p = helperPaths(path.join(tmp, 'home'), path.join(tmp, 'Applications'));
  await fs.mkdir(path.join(tmp, 'Applications'), { recursive: true });
  calls.length = 0;
});

test('shQuote survives spaces and single quotes', () => {
  expect(shQuote("/Users/you/it's")).toBe(`'/Users/you/it'\\''s'`);
});

test('helperPaths puts the app in Applications and the log in Logs', () => {
  const paths = helperPaths('/Users/you', '/Applications');
  expect(paths.app).toBe('/Applications/Design Curation Sign-In.app');
  expect(paths.log).toBe('/Users/you/Library/Logs/Design Curation/signin.log');
});

test('the applet runs the helper in the background with the link quoted', () => {
  const source = appletSource({
    node: '/n/bin/node', repo: '/r/Design "Curation"', log: '/Users/you/Library/Logs/Design Curation/signin.log',
  });
  expect(source).toContain('on open location theURL');
  expect(source).toContain('quoted form of theURL');
  expect(source).toContain(`'/n/bin/node' --disable-warning=ExperimentalWarning '/r/Design \\"Curation\\"/scripts/signin-helper.ts' `);
  expect(source).toContain(`>> '/Users/you/Library/Logs/Design Curation/signin.log' 2>&1 &`);
  expect(source).toContain('on run');
});

test('installHelper compiles the applet, registers the scheme and the app', async () => {
  await installHelper({ paths: p, node: '/n/bin/node', repo: '/r', exec });
  expect(await exists(path.join(p.app, 'Contents', 'Info.plist'))).toBe(true);
  expect(await exists(path.dirname(p.log))).toBe(true);
  const plist = path.join(stagingPath(p), 'Contents', 'Info.plist');
  const flat = calls.map(c => c.join(' '));
  expect(calls[0]![0]).toBe('osacompile');
  expect(flat).toContain(`plutil -replace CFBundleIdentifier -string ${HELPER_ID} ${plist}`);
  const urlTypes = calls.find(c => c[0] === 'plutil' && c[2] === 'CFBundleURLTypes')!;
  expect(JSON.parse(urlTypes[4]!)).toEqual([{ CFBundleURLName: 'Design Curation Sign-In', CFBundleURLSchemes: ['design-curation-signin'] }]);
  expect(flat.some(c => c.startsWith('codesign --force --sign -'))).toBe(true);
  expect(flat.some(c => c.endsWith(`lsregister -f ${p.app}`))).toBe(true);
  expect(await exists(stagingPath(p))).toBe(false);
  expect(path.basename(stagingPath(p))).toMatch(/\.app$/);
});

test('installHelper refuses to replace an app that is not the helper', async () => {
  await fs.mkdir(path.join(p.app, 'Contents'), { recursive: true });
  await fs.writeFile(path.join(p.app, 'Contents', 'Info.plist'), '<key>CFBundleIdentifier</key><string>com.other</string>');
  await expect(installHelper({ paths: p, node: '/n', repo: '/r', exec })).rejects.toThrow(/not the Design Curation Sign-In app/);
});

test('on Windows, installHelper registers the sign-in scheme with a launcher that passes the link', async () => {
  const win: HelperPaths = { app: '', vbs: path.join(tmp, 'w', 'signin.vbs'), log: path.join(tmp, 'w', 'signin.log'), trash: '' };
  await installHelper({ paths: win, node: 'C:\\node\\node.exe', repo: 'C:\\dc', exec, env: {}, platform: 'win32' });
  const vbs = await fs.readFile(win.vbs, 'utf8');
  expect(vbs).toContain('C:\\dc\\scripts\\signin-helper.ts');
  expect(vbs).toContain('WScript.Arguments(0)');
  expect(calls.at(-1)).toEqual(['reg', 'add', 'HKCU\\Software\\Classes\\design-curation-signin\\shell\\open\\command', '/ve', '/d', expect.stringContaining('"%1"'), '/f']);
  calls.length = 0;
  expect(await removeHelper({ paths: win, exec, platform: 'win32' })).toBe(true);
  expect(calls).toEqual([['reg', 'delete', 'HKCU\\Software\\Classes\\design-curation-signin', '/f']]);
});

test('removeHelper moves the helper to the Trash and leaves other apps alone', async () => {
  await installHelper({ paths: p, node: '/n', repo: '/r', exec });
  expect(await removeHelper({ paths: p, exec })).toBe(true);
  expect(await exists(p.app)).toBe(false);
  expect(await exists(path.join(p.trash, 'Design Curation Sign-In.app'))).toBe(true);

  await fs.mkdir(path.join(p.app, 'Contents'), { recursive: true });
  await fs.writeFile(path.join(p.app, 'Contents', 'Info.plist'), '<key>CFBundleIdentifier</key><string>com.other</string>');
  expect(await removeHelper({ paths: p, exec })).toBe(false);
  expect(await exists(p.app)).toBe(true);
});

test('a profile already in use says another sign-in window is open', () => {
  const error = new Error('browserType.launchPersistentContext: Opening in existing browser session. This usually means that the profile is already in use by another instance of Chromium.\nCall log: …');
  expect(failureMessage(error)).toBe(PROFILE_IN_USE);
  expect(PROFILE_IN_USE).toMatch(/already open/);
  expect(failureMessage(new Error('boom\nmore'))).toBe('Sign-in failed: boom');
});
