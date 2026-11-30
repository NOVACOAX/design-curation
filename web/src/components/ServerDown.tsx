import { useCallback, useEffect, useRef, useState } from 'react';
import { isLocalOrigin, requestLocalStart } from '../localServer.ts';

/** How often to look while nothing is starting, and while a start is under way. */
const RETRY_MS = 5000;
const STARTING_RETRY_MS = 1000;
/** A start that takes longer than this is probably stuck; say what to do. */
const STALLED_MS = 20_000;
/** After this, go back to the slow pace. */
const STARTING_WINDOW_MS = 90_000;

type Props = {
  onRetry: () => void;
  /** True while a retry is in flight. */
  checking: boolean;
  /** True when the app is served from this computer, so opening it can start the server. Defaults to the page's origin. */
  local?: boolean;
};

/**
 * Shown instead of the library when /api/stats can't be reached, and retries by itself.
 * On this computer it starts the library through the Design Curation Starter (pnpm run install-local)
 * as soon as it appears, so opening the installed app is all it takes.
 */
export function ServerDown({ onRetry, checking, local = isLocalOrigin() }: Props) {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const autoStarted = useRef(false);

  const start = useCallback(() => {
    const at = Date.now();
    setStartedAt(at);
    setNow(at);
    requestLocalStart();
    onRetry();
  }, [onRetry]);

  useEffect(() => {
    if (!local || autoStarted.current) return;
    autoStarted.current = true;
    start();
  }, [local, start]);

  const starting = startedAt !== null && now - startedAt < STARTING_WINDOW_MS;
  const stalled = startedAt !== null && now - startedAt >= STALLED_MS;
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
      onRetry();
    }, starting ? STARTING_RETRY_MS : RETRY_MS);
    return () => clearInterval(timer);
  }, [onRetry, starting]);

  const note = checking ? 'Checking…' : `Checking again every ${starting ? 'second' : '5 seconds'}`;

  if (local) {
    return (
      <main className="server-down">
        <p className="wordmark" aria-hidden="true">Design <em>Curation</em></p>
        <div className="server-down__panel" role="alert">
          <h1 className="server-down__title">{starting && !stalled ? 'Starting your library…' : "Your library isn't running"}</h1>
          <p className="server-down__text">
            Design Curation starts the library on this computer when you open it. It takes a few seconds.
          </p>
          <p className="server-down__hint">
            If your browser asks whether to open <strong>Design Curation Starter</strong>, tick <strong>Always allow</strong> and click <strong>Open</strong>.
          </p>
          {stalled && (
            <div className="server-down__help">
              <p>Still not running? Click <strong>Start library</strong> again.</p>
              <p>
                If nothing happens, the starter may be missing. Ask Claude Code to "repair the Design Curation install", or run this in the Design Curation folder:
              </p>
              <pre className="command"><code>pnpm run install-local</code></pre>
            </div>
          )}
          <div className="server-down__actions">
            <button type="button" className="button button--ink" onClick={start}>
              Start library
            </button>
            <button type="button" className="button" onClick={onRetry}>
              Retry
            </button>
            <span className="server-down__note" aria-live="polite">{note}</span>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="server-down">
      <p className="wordmark" aria-hidden="true">Design <em>Curation</em></p>
      <div className="server-down__panel" role="alert">
        <h1 className="server-down__title">Library server isn't running</h1>
        <p className="server-down__text">On a home server, start the container:</p>
        <pre className="command"><code>docker start design-curation</code></pre>
        <p className="server-down__text">On your own computer, run this in the Design Curation folder:</p>
        <pre className="command"><code>pnpm run start</code></pre>
        <div className="server-down__actions">
          <button type="button" className="button button--ink" onClick={onRetry}>
            Retry
          </button>
          <span className="server-down__note" aria-live="polite">{note}</span>
        </div>
      </div>
    </main>
  );
}
