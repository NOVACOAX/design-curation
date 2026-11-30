// Installing the app from the page. Chrome and Edge fire `beforeinstallprompt` once the page can be installed;
// it is kept here from the start (it can fire before React mounts) so the banner can offer a one-click install.
import { useEffect, useState } from 'react';

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export type InstallState = 'unavailable' | 'available' | 'installed';

let deferred: InstallPromptEvent | null = null;
let state: InstallState = 'unavailable';
const listeners = new Set<(next: InstallState) => void>();

function set(next: InstallState): void {
  state = next;
  for (const listener of listeners) listener(next);
}

/** Starts listening. Called once, from main.tsx, before the app renders. */
export function watchInstallPrompt(target: Window = window): void {
  target.addEventListener('beforeinstallprompt', event => {
    // Keep the browser's own mini-infobar away; the banner offers the same thing.
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    set('available');
  });
  target.addEventListener('appinstalled', () => {
    deferred = null;
    set('installed');
  });
}

/** Shows the browser's install dialog. Resolves true when the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'accepted') set('installed');
  else set('unavailable');
  return outcome === 'accepted';
}

export function useInstallState(): InstallState {
  const [current, setCurrent] = useState(state);
  useEffect(() => {
    listeners.add(setCurrent);
    setCurrent(state);
    return () => {
      listeners.delete(setCurrent);
    };
  }, []);
  return current;
}

/** For tests. */
export function resetInstallPrompt(): void {
  deferred = null;
  state = 'unavailable';
}
