import { useEffect, useId, useRef } from 'react';

type Props = {
  title: string;
  text: string;
  onClose: () => void;
};

/** Shows text the browser wouldn't copy, already selected, so ⌘C copies it. */
export function ManualCopyDialog({ title, text, onClose }: Props) {
  const ids = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    box.current?.select();
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);

  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal modal--confirm" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`}>
        <div className="modal__head">
          <h2 id={`${ids}-title`} className="modal__title">{title}</h2>
        </div>
        <div className="modal__form">
          <p className="confirm__text">The browser wouldn't copy it. It's selected below: press ⌘C.</p>
          <textarea
            ref={box}
            className="manual-copy__text"
            value={text}
            readOnly
            rows={12}
            aria-label={title}
          />
          <div className="modal__actions">
            <button type="button" className="button button--ink" onClick={onClose}>Done</button>
          </div>
        </div>
      </div>
    </div>
  );
}
