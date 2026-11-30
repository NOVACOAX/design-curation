import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { attachFile, messageFor, retryCapture } from '../api.ts';

const ACCEPT = 'image/*,video/*,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.mp4,.mov,.webm';

type ActionProps = {
  id: number;
  /** Called after the server accepted the action, so the caller can refetch. */
  onDone?: () => void;
};

/** Where to send the user for a sign-in: the sign-in helper handles this link (`pnpm run install-signin-helper`, or install-local). */
export const signInLink = (id: number): string => `design-curation-signin://ref/${id}`;

/**
 * "Sign in": opens the ref in the Design Curation Sign-In helper on this computer, which uploads the site's
 * cookies to the library when its window closes. On a computer without the helper, nothing opens.
 */
export function SignInAction({ id }: { id: number }) {
  return (
    <div className="capture-action">
      <a className="button button--ink" href={signInLink(id)}>
        Sign in
      </a>
      <p className="capture-action__note">
        Opens the site in a sign-in window (the Design Curation Sign-In helper). Log in, close the window, and the capture runs again.
      </p>
    </div>
  );
}

/** Queues the capture again, for links that failed for a passing reason. */
export function RetryAction({ id, onDone }: ActionProps) {
  const [state, setState] = useState<'idle' | 'busy' | 'queued'>('idle');
  const [error, setError] = useState<string | null>(null);

  const retry = async () => {
    setState('busy');
    setError(null);
    try {
      await retryCapture(id);
      setState('queued');
      onDone?.();
    } catch (err) {
      setState('idle');
      setError(messageFor(err));
    }
  };

  return (
    <div className="capture-action">
      <button type="button" className="button" onClick={() => void retry()} disabled={state === 'busy'}>
        Retry capture
      </button>
      <p className="capture-action__note" role="status">{state === 'queued' && 'Capturing it again.'}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

/** A drop zone that attaches a screenshot or the file itself to a ref whose capture failed. */
export function AttachDrop({ id, onDone, compact = false }: ActionProps & { compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'attached'>('idle');
  const [error, setError] = useState<string | null>(null);

  const attach = async (file: File | undefined) => {
    if (!file) return;
    setState('busy');
    setError(null);
    try {
      await attachFile(id, file);
      setState('attached');
      onDone?.();
    } catch (err) {
      setState('idle');
      setError(messageFor(err));
    }
  };

  const onDrop = (event: DragEvent) => {
    // Handled here, so the app-wide drop doesn't also open the import modal.
    event.preventDefault();
    setDragging(false);
    void attach(event.dataTransfer.files[0]);
  };

  return (
    <div
      className={`drop-zone attach-drop${compact ? ' attach-drop--compact' : ''}${dragging ? ' drop-zone--over' : ''}`}
      onDragOver={event => { event.preventDefault(); setDragging(true); }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      aria-busy={state === 'busy'}
    >
      <p className="drop-zone__lead">{state === 'busy' ? 'Attaching…' : 'Drop a screenshot or the file here'}</p>
      <p className="drop-zone__hint">
        <button type="button" className="link-button" onClick={() => input.current?.click()} disabled={state === 'busy'}>
          Choose a file
        </button>
      </p>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        hidden
        aria-label="Attach a file"
        onChange={event => { void attach(event.target.files?.[0]); event.target.value = ''; }}
      />
      <p className="capture-action__note" role="status">{state === 'attached' && 'Attached. Capturing it now.'}</p>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
