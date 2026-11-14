import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CATEGORY_LABELS } from '../../../src/core/categories.ts';
import { getRef, listRefs, thumbUrl, useLibraryEvents } from '../api.ts';
import type { LibraryEvent, RefCard } from '../api.ts';
import { AttachDrop, RetryAction, SignInAction } from '../components/CaptureActions.tsx';

const EVENT_SETTLE_MS = 150;

type Group = 'signin' | 'failed' | 'capturing' | 'awaiting';

const GROUPS: { key: Group; title: string; note: string }[] = [
  { key: 'awaiting', title: 'Awaiting analysis', note: 'Captured and ready for Claude.' },
  { key: 'capturing', title: 'Capturing', note: 'These fill in by themselves.' },
  { key: 'signin', title: 'Sign-in needed', note: 'Sign in once in the capture browser; the capture then runs again.' },
  { key: 'failed', title: 'Capture failed', note: 'Drop a screenshot or the file itself on a ref, or try the capture again.' },
];

function groupOf(card: RefCard): Group | null {
  if (card.capture_state === 'signin_needed') return 'signin';
  if (card.capture_state === 'failed' || card.status === 'capture_failed') return 'failed';
  if (card.capture_state === 'queued' || card.capture_state === 'capturing') return 'capturing';
  if (card.status === 'pending') return 'awaiting';
  return null;
}

/** `/queue`: everything not yet analysed, grouped by what it's waiting on. */
export function QueuePage() {
  const [cards, setCards] = useState<RefCard[] | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState(false);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await listRefs({ status: 'needs_attention' });
      if (request !== latest.current) return;
      setCards(next);
      setFailed(false);
      // Cards don't carry the capture error; fetch it for the few that failed.
      const failedIds = next.filter(card => groupOf(card) === 'failed').map(card => card.id);
      const details = await Promise.all(failedIds.map(id => getRef(id).catch(() => null)));
      if (request !== latest.current) return;
      setErrors(Object.fromEntries(details.flatMap(d => (d?.fm.capture.error ? [[d.fm.id, d.fm.capture.error]] : []))));
    } catch {
      if (request === latest.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLibraryEvents(useCallback((event: LibraryEvent) => {
    if (event.type === 'family' || (event.type === 'connection' && !event.connected)) return;
    clearTimeout(settle.current);
    settle.current = setTimeout(() => void load(), EVENT_SETTLE_MS);
  }, [load]));
  useEffect(() => () => clearTimeout(settle.current), []);

  const grouped = new Map<Group, RefCard[]>();
  for (const card of cards ?? []) {
    const group = groupOf(card);
    if (group) grouped.set(group, [...(grouped.get(group) ?? []), card]);
  }
  const refresh = () => void load();

  return (
    <main className="queue-page" aria-labelledby="queue-title">
      <header className="page-head">
        <h1 id="queue-title" className="page-title">Queue</h1>
        <p className="queue-hint">In Claude Code, say <strong>analyse new refs</strong>.</p>
      </header>

      {failed && !cards && <p className="library__status" role="alert">Couldn't load the queue. It will appear when the server answers again.</p>}
      {!cards && !failed && <p className="library__status library__status--loading">Loading…</p>}
      {cards && grouped.size === 0 && (
        <div className="empty-state">
          <p className="empty-state__title">Nothing waiting</p>
          <p className="empty-state__text">Every ref is captured and analysed.</p>
        </div>
      )}

      {GROUPS.filter(group => grouped.has(group.key)).map(group => {
        const items = grouped.get(group.key)!;
        return (
          <section key={group.key} className="queue-group" aria-labelledby={`queue-${group.key}`}>
            <div className="queue-group__head">
              <h2 id={`queue-${group.key}`} className="queue-group__title">
                {group.title} <span className="count">{items.length}</span>
              </h2>
              <p className="queue-group__note">{group.note}</p>
            </div>
            <ul className="queue-list">
              {items.map(card => (
                <li key={card.id} className={`queue-item queue-item--${group.key}`}>
                  <Link to={`/ref/${card.id}`} className="queue-item__thumb" tabIndex={-1} aria-hidden="true">
                    {card.thumb ? <img src={thumbUrl(card.thumb)} alt="" loading="lazy" /> : <span className="queue-item__no-thumb" />}
                  </Link>
                  <div className="queue-item__body">
                    <Link to={`/ref/${card.id}`} className="queue-item__title">{card.title}</Link>
                    <p className="queue-item__meta">
                      Ref {String(card.id).padStart(2, '0')} · {CATEGORY_LABELS[card.category]}
                    </p>
                    {group.key === 'failed' && errors[card.id] && <p className="queue-item__error">{errors[card.id]}</p>}
                  </div>
                  <div className="queue-item__actions">
                    {group.key === 'signin' && <SignInAction id={card.id} onDone={refresh} />}
                    {group.key === 'failed' && (
                      <>
                        <AttachDrop id={card.id} onDone={refresh} compact />
                        <RetryAction id={card.id} onDone={refresh} />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </main>
  );
}
