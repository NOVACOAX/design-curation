import { useEffect } from 'react';

const RETRY_MS = 5000;

type Props = {
  onRetry: () => void;
  /** True while a retry is in flight. */
  checking: boolean;
};

/** Shown instead of the library when /api/stats can't be reached. Retries by itself every 5 s. */
export function ServerDown({ onRetry, checking }: Props) {
  useEffect(() => {
    const timer = setInterval(onRetry, RETRY_MS);
    return () => clearInterval(timer);
  }, [onRetry]);

  return (
    <main className="server-down">
      <p className="wordmark" aria-hidden="true">Design <em>Curation</em></p>
      <div className="server-down__panel" role="alert">
        <h1 className="server-down__title">Library server isn't running</h1>
        <p className="server-down__text">Start it in Terminal from the Design Curation folder:</p>
        <pre className="command"><code>pnpm run server</code></pre>
        <div className="server-down__actions">
          <button type="button" className="button button--ink" onClick={onRetry}>
            Retry
          </button>
          <span className="server-down__note" aria-live="polite">
            {checking ? 'Checking…' : 'Checking again every 5 seconds'}
          </span>
        </div>
      </div>
    </main>
  );
}
