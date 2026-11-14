import { useRef, useState } from 'react';
import type { DragEvent } from 'react';
import { ApiError, attachFile, openSignIn, retryCapture } from '../api.ts';

const ACCEPT = 'image/*,video/*,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.mp4,.mov,.webm';

const messageFor = (error: unknown): string =>
  error instanceof ApiError ? error.message : "Couldn't reach the library server.";

type ActionProps = {
  id: number;
  /** Called after the server accepted the action, so the caller can refetch. */
  onDone?: () => void;
};

/** "Open browser to sign in": the server opens a visible browser with the capture profile. */
export function SignInAction({ id, onDone }: ActionProps) {
  const [state, setState] = useState<'idle' | 'busy' | 'opened'>('idle');
  const [error, setError] = useState<string | null>(null);

  const open = async () => {
    setState('busy');
    setError(null);
    try {
      await openSignIn(id);
      setState('opened');
      onDone?.();
    } catch (err) {
      setState('idle');
      setError(messageFor(err));
    }
  };

  return (
    <div className="capture-action">
      <button type="button" className="button button--ink" onClick={() => void open()} disabled={state === 'busy'}>
        Open browser to sign in
      </button>
      <p className="capture-action__note" role="status">
        {state === 'opened' && 'A browser window opened — sign in, then close it'}
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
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
