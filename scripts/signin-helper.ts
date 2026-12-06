// The computer side of signing in. The app's "Sign in" link opens design-curation-signin://ref/<id>;
// the handler install-signin-helper.ts set up hands the link to this script, which opens the ref's site
// in a Chromium window on a profile kept on this computer, then uploads that site's cookies to the server,
// which imports them and captures the ref again. The server can be a home server or this computer.
//
// Run: pnpm run signin-helper -- design-curation-signin://ref/7
//      pnpm run signin-helper -- --set-token        (server URL and token, saved with mode 600)
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Cookie } from 'playwright';
import { cookieMatchesHost, openSignInSession } from '../src/capture/browser.ts';
import { isLoopback } from '../src/core/config.ts';
import { appDirs } from './platform.ts';
import { ask } from './shell.ts';
import type { SignInSession } from '../src/capture/browser.ts';

export const SCHEME = 'design-curation-signin';
export const DEFAULT_SERVER = 'http://127.0.0.1:4637';
export const SUPPORT_DIR = appDirs().support;
export const CONFIG_FILE = path.join(SUPPORT_DIR, 'signin.json');
export const HELPER_PROFILE = path.join(SUPPORT_DIR, 'browser-profile');
export const TOKEN_REJECTED = 'Token rejected; run pnpm run signin-helper -- --set-token';
export const PROFILE_IN_USE =
  'A sign-in window is already open. Finish there and close it, or quit "Google Chrome for Testing", then click Sign in again.';

/** The notification for a failed sign-in: one line, with a plain explanation for the known cases. */
export function failureMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/profile is already in use|Opening in existing browser session/i.test(message)) return PROFILE_IN_USE;
  return `Sign-in failed: ${message.split('\n')[0]}`;
}
const NOTIFY_TITLE = 'Design Curation Sign-In';

export type HelperConfig = { server: string; token: string };

/** The ref id in `design-curation-signin://ref/<id>`. Anything else in the link is refused, never trusted. */
export function parseSignInLink(link: string): number {
  const match = new RegExp(`^${SCHEME}://ref/([1-9][0-9]{0,8})/?$`).exec(link.trim());
  if (!match) throw new Error(`Not a sign-in link: ${link}`);
  return Number(match[1]);
}

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

function normalise(cfg: { server?: unknown; token?: unknown }): HelperConfig | null {
  const server = typeof cfg.server === 'string' ? cfg.server.trim().replace(/\/+$/, '') : '';
  // A token copied from the compose file may come with its quotes.
  const token = typeof cfg.token === 'string' ? cfg.token.trim().replace(/^(["'])(.*)\1$/, '$2').trim() : '';
  if (!isHttpUrl(server)) return null;
  // A server on this computer runs with auth off, so it needs no token.
  return token !== '' || isLoopback(new URL(server).hostname) ? { server, token } : null;
}

export async function readConfig(file: string = CONFIG_FILE): Promise<HelperConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    parsed = null;
  }
  const cfg = parsed && typeof parsed === 'object' ? normalise(parsed) : null;
  if (!cfg) throw new Error(`No server and token in ${file}; run pnpm run signin-helper -- --set-token`);
  return cfg;
}

/** Saves the config readable only by the user (mode 600), creating its folder. */
export async function writeConfig(cfg: HelperConfig, file: string = CONFIG_FILE): Promise<void> {
  const clean = normalise(cfg);
  if (!clean) throw new Error('The server must be an http(s) address, and the token must not be empty unless the server is this computer');
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(file, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 });
  // `mode` only applies when the file is created.
  await fs.chmod(file, 0o600);
}

export type SignInDeps = {
  cfg: HelperConfig;
  fetch: typeof fetch;
  openSignIn: (url: string) => Promise<string>;
  cookiesForHosts: (hosts: string[]) => Promise<Cookie[]>;
  notify: (msg: string) => void;
};

class TokenRejected extends Error {}

async function call(deps: SignInDeps, method: string, apiPath: string, body?: unknown): Promise<unknown> {
  const res = await deps.fetch(`${deps.cfg.server}${apiPath}`, {
    method,
    headers: {
      ...(deps.cfg.token !== '' && { authorization: `Bearer ${deps.cfg.token}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  }).catch(() => {
    throw new Error(`Couldn't reach ${deps.cfg.server}`);
  });
  if (res.status === 401) throw new TokenRejected();
  const data = (await res.json().catch(() => null)) as { error?: unknown } | null;
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' ? data.error : `${method} ${apiPath}: HTTP ${res.status}`);
  }
  return data;
}

/**
 * Signs in for ref `id`: reads its link from the server (never from the sign-in link), opens it for the user,
 * and uploads the cookies for its site and for wherever the window ended up (a short link's real site).
 */
export async function runSignIn(id: number, deps: SignInDeps): Promise<void> {
  try {
    type Part = { source?: { url?: unknown }; capture?: { state?: unknown } };
    const ref = (await call(deps, 'GET', `/api/refs/${id}`)) as { fm?: Part & { items?: Part[] } };
    // The item waiting for a sign-in, when it's a further page of the ref; else the ref's own link.
    const waiting = (ref.fm?.items ?? []).find(item => item?.capture?.state === 'signin_needed');
    const url = isHttpUrl(waiting?.source?.url) ? waiting.source.url : ref.fm?.source?.url;
    if (!isHttpUrl(url)) throw new Error('This ref has no link to sign in to');

    const finalUrl = await deps.openSignIn(url);
    const hosts = [new URL(url).hostname.toLowerCase()];
    const landed = isHttpUrl(finalUrl) ? finalUrl : null;
    if (landed) hosts.push(new URL(landed).hostname.toLowerCase());
    const cookies = await deps.cookiesForHosts([...new Set(hosts)]);
    if (cookies.length === 0) {
      deps.notify(`No cookies for ${hosts[0]} were found, so nothing was sent. Sign in, then close the window.`);
      return;
    }

    await call(deps, 'POST', `/api/refs/${id}/cookies`, { cookies, ...(landed && { finalUrl: landed }) });
    deps.notify(`Signed in: ${cookies.length} cookies sent; the capture is running again.`);
  } catch (error) {
    if (error instanceof TokenRejected) {
      deps.notify(TOKEN_REJECTED);
      return;
    }
    throw error;
  }
}

/**
 * `openSignIn` and `cookiesForHosts` backed by one sign-in window: the cookies come from the live window
 * (see `openSignInSession`), not from reopening the profile, which loses them on macOS.
 */
export function fromSession(
  open: (url: string) => Promise<SignInSession>,
): Pick<SignInDeps, 'openSignIn' | 'cookiesForHosts'> {
  let collected: Cookie[] = [];
  return {
    openSignIn: async url => {
      const session = await open(url);
      collected = session.cookies;
      return session.finalUrl;
    },
    cookiesForHosts: async hosts => {
      const wanted = hosts.map(host => host.toLowerCase());
      return collected.filter(cookie => wanted.some(host => cookieMatchesHost(cookie, host)));
    },
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const appleString = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

export const notificationScript = (msg: string): string =>
  `display notification ${appleString(msg)} with title ${appleString(NOTIFY_TITLE)}`;

function notify(msg: string): void {
  console.log(`${new Date().toISOString()} ${msg}`);
  if (process.platform === 'darwin') execFile('osascript', ['-e', notificationScript(msg)], () => undefined);
}

/** Asks for the server URL and the token (the token isn't echoed), then saves them. */
export async function promptConfig(file: string = CONFIG_FILE): Promise<void> {
  const current = await readConfig(file).catch(() => null);
  const fallback = current?.server ?? DEFAULT_SERVER;
  const server = (await ask(`Server address [${fallback}]: `)) || fallback;
  const token = await ask('Token (paste it; it won\'t show): ', { hidden: true });
  await writeConfig({ server, token }, file);
  console.log(`Saved ${file} (mode 600).`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter(arg => arg !== '--');
  if (args.includes('--set-token')) {
    await promptConfig().catch(error => {
      console.error(`\nNothing was saved: ${(error as Error).message}. Copy the token first; it doesn't show while you paste it.`);
      process.exitCode = 1;
    });
    return;
  }
  const link = args[0];
  if (!link) {
    console.error('Usage: pnpm run signin-helper -- design-curation-signin://ref/<id>   or   -- --set-token');
    process.exit(2);
  }
  try {
    const id = parseSignInLink(link);
    const cfg = await readConfig();
    // The helper keeps its own profile, never the library's browser-profile/; paths() reads this at call time.
    process.env.DC_PROFILE_DIR = HELPER_PROFILE;
    await runSignIn(id, { cfg, fetch, notify, ...fromSession(url => openSignInSession(url)) });
  } catch (error) {
    console.error(error); // the full error and call log, for signin.log
    notify(failureMessage(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
