import path from 'node:path';
import { paths } from '../core/config.ts';
import { mediaLink } from '../server/auth.ts';

/** Turns an absolute file under `library/refs/` into a download link. */
export type Linker = (absFile: string) => string;

/**
 * `base` is the public address of the server. With a `key` the links are signed (valid 7 days);
 * without one they are plain. Throws for a file outside `paths().refs`, so a path never leaks.
 */
export function makeLinker(base: string, key: string | null, nowS: () => number = () => Math.floor(Date.now() / 1000)): Linker {
  return absFile => {
    const rel = path.relative(paths().refs, absFile);
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error('Cannot link a file outside the library refs folder');
    }
    return mediaLink(base, rel.split(path.sep).join('/'), key, nowS());
  };
}
