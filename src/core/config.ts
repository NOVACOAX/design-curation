import { join, resolve } from 'node:path';

export const PORT = 4637;
export const HOST = '127.0.0.1';
export const DEV_WEB_PORT = 4638;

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
  /** Everything for one ref in the pipeline. */
  captureMs: 20 * 60_000,
};

/** Repository root (this file lives in `<root>/src/core`). */
export const REPO_ROOT: string = resolve(import.meta.dirname, '..', '..');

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
