import { useState } from 'react';
import { promptInstall, useInstallState } from '../installPrompt.ts';
import { isLocalOrigin } from '../localServer.ts';

const DISMISS_KEY = 'dc-install-banner-dismissed';

function readDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

function saveDismissed(): void {
  try {
    localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    // Private window or blocked storage: the banner just comes back next time.
  }
}

/**
 * Offers to install Design Curation as an app while the browser says it can be installed, and says
 * what changes once it is. On this computer, the installed app also starts the library by itself.
 */
export function InstallBanner({ local = isLocalOrigin() }: { local?: boolean }) {
  const state = useInstallState();
  const [dismissed, setDismissed] = useState(readDismissed);
  const [justInstalled, setJustInstalled] = useState(false);

  if (state === 'installed' || justInstalled) {
    return (
      <p className="install-bar" role="status">
        Installed. From now on, open <strong>Design Curation</strong> from your apps{local ? '; it starts the library by itself' : ''}.
      </p>
    );
  }
  if (state !== 'available' || dismissed) return null;

  const install = async () => {
    if (await promptInstall()) setJustInstalled(true);
  };
  const dismiss = () => {
    saveDismissed();
    setDismissed(true);
  };

  return (
    <div className="install-bar" role="region" aria-label="Install the app">
      <p className="install-bar__text">
        Install Design Curation as an app: it gets its own window{local ? ', and opening it starts the library' : ''}.
      </p>
      <button type="button" className="button button--ink install-bar__button" onClick={() => void install()}>
        Install app
      </button>
      <button type="button" className="install-bar__close" aria-label="Not now" onClick={dismiss}>
        ×
      </button>
    </div>
  );
}
