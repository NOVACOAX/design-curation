// Starting the library on this computer from the app. `pnpm run install-local` installs the Design Curation
// Starter, which handles design-curation-start:// links by starting the server (scripts/start.ts).

export const START_LINK = 'design-curation-start://open';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** True when the app is served from this computer (as a local install is), not from a home server. */
export function isLocalOrigin(hostname: string = window.location.hostname): boolean {
  return LOOPBACK.has(hostname.toLowerCase());
}

/**
 * Hands the start link to the operating system. The page stays where it is: an external link never
 * navigates it. The browser may ask once whether to open the starter.
 */
export function requestLocalStart(): void {
  const link = document.createElement('a');
  link.href = START_LINK;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.append(link);
  link.click();
  link.remove();
}
