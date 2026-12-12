import { useEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { thumbUrl } from '../api.ts';
import type { RefCard as Card } from '../api.ts';

const MAX_TAGS = 3;

type Props = {
  card: Card;
  /** 1-based position in the current view. */
  index: number;
  total: number;
  /** Display name of `card.family`; the slug is shown if it isn't known. */
  familyName?: string;
};

type Badge = { label: string; tone: 'quiet' | 'busy' | 'alert' };

function badgeFor(card: Card): Badge | null {
  if (card.capture_state === 'signin_needed') return { label: 'SIGN-IN NEEDED', tone: 'alert' };
  if (card.capture_state === 'failed' || card.status === 'capture_failed') return { label: 'CAPTURE FAILED', tone: 'alert' };
  if (card.capture_state === 'queued' || card.capture_state === 'capturing') return { label: 'CAPTURING…', tone: 'busy' };
  if (card.status === 'pending') return { label: 'AWAITING ANALYSIS', tone: 'quiet' };
  return null;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** How long the pointer rests on a card before its video loads, so sweeping across the grid loads nothing. */
export const PREVIEW_DELAY_MS = 120;

/**
 * Plays `card.preview` while the card is under the pointer or has keyboard focus. The video is mounted only
 * then, so the grid downloads nothing until asked, and it shows over the thumbnail once it is really playing.
 */
function usePreview(preview: string | undefined) {
  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const start = () => {
    if (!preview) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setActive(true), PREVIEW_DELAY_MS);
  };
  const stop = () => {
    clearTimeout(timer.current);
    setActive(false);
    setPlaying(false);
  };
  const handlers = {
    // A touch is a tap that opens the ref: nothing to preview.
    onPointerEnter: (event: PointerEvent) => { if (event.pointerType !== 'touch') start(); },
    onPointerLeave: stop,
    onFocus: start,
    onBlur: stop,
  };
  const video = active && preview ? (
    <video
      className="ref-card__preview"
      data-playing={playing}
      src={thumbUrl(preview)}
      muted
      loop
      autoPlay
      playsInline
      preload="auto"
      aria-hidden="true"
      onPlaying={() => setPlaying(true)}
    />
  ) : null;
  return { handlers, video };
}

export function RefCard({ card, index, total, familyName }: Props) {
  const badge = badgeFor(card);
  const shown = card.tags.slice(0, MAX_TAGS);
  const more = card.tags.length - shown.length;
  const subtitle = [card.category, card.tags[0]].filter(Boolean).join(' · ');
  const preview = usePreview(card.preview);

  return (
    <article className="ref-card">
      <Link to={`/ref/${card.id}`} className="ref-card__link" {...preview.handlers}>
        <div className="ref-card__thumb">
          {card.thumb ? (
            <img src={thumbUrl(card.thumb)} alt="" loading="lazy" decoding="async" />
          ) : (
            <div className="ref-card__no-thumb" aria-hidden="true">
              {card.hexes.length > 0 && card.hexes.slice(0, 6).map(hex => <span key={hex} style={{ background: hex }} />)}
            </div>
          )}
          {preview.video}
          {badge && <span className={`ref-card__badge ref-card__badge--${badge.tone}`}>{badge.label}</span>}
          {card.items && <span className="ref-card__count">{card.items} items</span>}
        </div>
        <div className="ref-card__body">
          <div className="ref-card__head">
            <h3 className="ref-card__title">{card.title}</h3>
            <p className="ref-card__sub">{subtitle}</p>
          </div>
          <ul className="ref-card__tags" aria-label="Tags">
            {shown.length === 0 && <li className="tag tag--empty">—</li>}
            {shown.map(tag => <li key={tag} className="tag">{tag}</li>)}
            {more > 0 && <li className="tag tag--more" aria-label={`${more} more tags`}>+{more}</li>}
          </ul>
          <div className="ref-card__foot">
            {card.family
              ? <span className="ref-card__family">◆ {familyName ?? card.family}</span>
              : <span className="ref-card__family ref-card__family--none">◇ Unsorted</span>}
            <span className="ref-card__index">{pad(index)} / {total}</span>
          </div>
        </div>
      </Link>
    </article>
  );
}
