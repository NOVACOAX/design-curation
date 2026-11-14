import { useEffect, useId, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

type Props = {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  /** True while the confirmed action runs: the dialog can't be dismissed then. */
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
};

/** A Paper Archive confirm, in place of window.confirm. Focus starts on Cancel, the safe choice. */
export function ConfirmDialog({ title, children, confirmLabel, busy = false, error, onConfirm, onCancel }: Props) {
  const ids = useId();
  const panel = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const busyNow = useRef(busy);
  useEffect(() => {
    busyNow.current = busy;
  }, [busy]);
  const dismiss = useRef(onCancel);
  useEffect(() => {
    dismiss.current = onCancel;
  });

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    cancel.current?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !busyNow.current) dismiss.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);

  const trapFocus = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || !panel.current) return;
    const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>('button')).filter(el => !el.hasAttribute('disabled'));
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onCancel(); }}>
      <div
        ref={panel}
        className="modal modal--confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${ids}-title`}
        aria-describedby={children ? `${ids}-text` : undefined}
        onKeyDown={trapFocus}
      >
        <div className="modal__head">
          <h2 id={`${ids}-title`} className="modal__title">{title}</h2>
        </div>
        <div className="modal__form">
          {children && <div id={`${ids}-text`} className="confirm__text">{children}</div>}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="modal__actions">
            <button ref={cancel} type="button" className="button" onClick={onCancel} disabled={busy}>Cancel</button>
            <button type="button" className="button button--danger" onClick={onConfirm} disabled={busy}>
              {busy ? 'Working…' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
