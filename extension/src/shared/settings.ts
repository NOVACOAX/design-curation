/** The server address and token. Kept in chrome.storage.local only, never in sync. */
export type Settings = { server: string; token: string };

/** The library on this computer, as `pnpm run install-local` sets it up. It needs no token. */
export const LOCAL_SERVER = 'http://127.0.0.1:4637';

/** Whether `server` is on this computer, where the library runs without a token. */
export function isLocalServer(server: string): boolean {
  try {
    const host = new URL(server).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

/** The saved settings, or null until they're saved. A server on this computer needs no token. */
export async function getSettings(): Promise<Settings | null> {
  const { server, token } = await chrome.storage.local.get(['server', 'token']);
  if (typeof server !== 'string' || !server) return null;
  const saved = typeof token === 'string' ? token : '';
  if (!saved && !isLocalServer(server)) return null;
  return { server, token: saved };
}

/** Trims both values and drops trailing slashes from the server. Throws if either is unusable. */
export function normaliseSettings(s: Settings): Settings {
  const server = s.server.trim().replace(/\/+$/, '');
  let protocol = '';
  try {
    protocol = new URL(server).protocol;
  } catch {
    protocol = '';
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('The server address must start with http:// or https://');
  }
  const token = s.token.trim();
  if (!token && !isLocalServer(server)) throw new Error('Enter the token.');
  return { server, token };
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set(normaliseSettings(s));
}
