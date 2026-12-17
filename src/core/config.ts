import { join, resolve } from 'node:path';

export const PORT = 4637;
export const DEV_WEB_PORT = 4638;

/** Address the server binds to. Read at call time. */
export function serverHost(): string {
  return process.env.DC_HOST || '127.0.0.1';
}

/** Shared secret for non-loopback use: `DC_TOKEN` trimmed, or null if unset or empty. */
export function authToken(): string | null {
  const token = (process.env.DC_TOKEN ?? '').trim();
  return token === '' ? null : token;
}

/** Public address of the server (`DC_PUBLIC_URL`) without a trailing slash, or null. */
export function publicUrl(): string | null {
  const url = (process.env.DC_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  return url === '' ? null : url;
}

export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '::1' || h === '[::1]' || h === '127.0.0.1';
}

/** Refuse to listen beyond loopback without a token. */
export function assertSafeToStart(host: string, token: string | null): void {
  if (!isLoopback(host) && !token) {
    throw new Error(`DC_TOKEN must be set when the server listens on ${host}`);
  }
}

/**
 * Upper bounds for capture work, in ms. One object, read at call time, so tests can shorten the values.
 * A hung capture must never hold the concurrency-1 queue forever.
 */
export const CAPTURE_TIMEOUTS = {
  /** One yt-dlp run. */
  ytDlpMs: 15 * 60_000,
  /** Downloading the whatships video file. */
  whatshipsVideoMs: 10 * 60_000,
  /** Fetching a whatships page. */
  whatshipsPageMs: 60_000,
  /** Everything for one ref in the pipeline, except measuring its sound. */
  captureMs: 20 * 60_000,
  /**
   * Measuring and listening to one video's soundtrack. Past it, what was finished is kept. An older
   * home server needs a little over half the video's length, so this covers about 80 minutes of video.
   */
  soundMs: 45 * 60_000,
};

/** Repository root (this file lives in `<root>/src/core`). */
export const REPO_ROOT: string = resolve(import.meta.dirname, '..', '..');

/** Where the listening models are kept after their first download (`DC_MODELS_DIR`). Read at call time. */
export function modelsDir(): string {
  return process.env.DC_MODELS_DIR || join(REPO_ROOT, 'models');
}

export interface LibraryPaths {
  library: string;
  refs: string;
  families: string;
  trash: string;
  index: string;
  profile: string;
}

/** Resolved at call time so tests can point DC_LIBRARY_DIR / DC_PROFILE_DIR at a temp dir. */
export function paths(): LibraryPaths {
  const library = process.env.DC_LIBRARY_DIR || join(REPO_ROOT, 'library');
  const profile = process.env.DC_PROFILE_DIR || join(REPO_ROOT, 'browser-profile');
  return {
    library,
    refs: join(library, 'refs'),
    families: join(library, 'families'),
    trash: join(library, 'trash'),
    index: join(library, 'index.sqlite'),
    profile,
  };
}
