/** The server address and token. Kept in chrome.storage.local only, never in sync. */
export type Settings = { server: string; token: string };

/** The saved settings, or null until both the server and the token are set. */
export async function getSettings(): Promise<Settings | null> {
  const { server, token } = await chrome.storage.local.get(['server', 'token']);
  if (typeof server !== 'string' || typeof token !== 'string' || !server || !token) return null;
  return { server, token };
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
  if (!token) throw new Error('Enter the token.');
  return { server, token };
}

export async function saveSettings(s: Settings): Promise<void> {
  await chrome.storage.local.set(normaliseSettings(s));
}
