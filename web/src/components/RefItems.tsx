import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { refFileUrl } from '../api.ts';
import type { ItemFiles, RefDetail, RefFrontMatter } from '../api.ts';
import { RetryAction, SignInAction } from './CaptureActions.tsx';

type Source = RefFrontMatter['source'];
type CaptureState = RefFrontMatter['capture'];

/** One design in a ref: item 1 is the ref's own source, the rest come from `fm.items`. */
export type Part = { n: number; title?: string; note?: string; source: Source; capture: CaptureState; files: ItemFiles };

const NO_FILES: ItemFiles = { base: '', capture: [], frames: null, source: [] };

export function partsOf(detail: RefDetail): Part[] {
  const { fm } = detail;
  return [
    { n: 1, source: fm.source, capture: fm.capture, files: detail.files },
    ...(fm.items ?? []).map(item => ({
      ...item,
      files: detail.items?.find(i => i.n === item.n)?.files ?? { ...NO_FILES, base: `items/${item.n}` },
    })),
  ];
}

/** A short name for an item: the page's path (its host for a home page), or the file's name. */
export function partLabel(part: Part): string {
  const { url, file_name } = part.source;
  if (url) {
    try {
      const u = new URL(url);
      const pathname = decodeURIComponent(u.pathname).replace(/\/+$/, '');
      return pathname ? pathname : u.host.replace(/^www\./, '');
    } catch {
      return url;
    }
  }
  return file_name ?? part.title ?? `Item ${part.n}`;
}

const STATE_LABELS: Partial<Record<CaptureState['state'], string>> = {
  queued: 'Capturing…',
  capturing: 'Capturing…',
  signin_needed: 'Sign-in needed',
  failed: 'Failed',
};

/** How long each item shows before the carousel moves on. */
export const CAROUSEL_MS = 6000;

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A ref's items as a carousel: it moves to the next item every few seconds, pauses while the pointer is on the media or
 * focus is in it,
 * and stops for good once the user picks an item, steps through them or uses the media (Play starts it again).
 * It doesn't play by itself for someone who asked for reduced motion.
 */
export function ItemCarousel({ fm, parts, active, onSelect, children }: {
  fm: Pick<RefFrontMatter, 'id' | 'slug'>;
  parts: Part[];
  active: number;
  onSelect: (n: number) => void;
  children: ReactNode;
}) {
  const [playing, setPlaying] = useState(() => !reducedMotion());
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const index = Math.max(0, parts.findIndex(part => part.n === active));
  const step = (by: number) => parts[(index + by + parts.length) % parts.length]!.n;
  const running = playing && !hovered && !focused;
  const pick = (n: number) => {
    setPlaying(false);
    onSelect(n);
  };

  return (
    <section
      className="item-carousel"
      aria-roledescription="carousel"
      aria-label={`${parts.length} items in this ref`}
      // Focus on Play/Pause itself doesn't hold it: that button is how it's started.
      onFocus={event => setFocused(!(event.target as HTMLElement).classList.contains('item-carousel__play'))}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <div className="item-carousel__bar">
        <button type="button" className="item-carousel__step" aria-label="Previous item" onClick={() => pick(step(-1))}>‹</button>
        <span className="item-carousel__count" aria-hidden="true">{index + 1} / {parts.length}</span>
        <button type="button" className="item-carousel__step" aria-label="Next item" onClick={() => pick(step(1))}>›</button>
        <button type="button" className="link-button item-carousel__play" aria-pressed={playing} onClick={() => setPlaying(!playing)}>
          {playing ? 'Pause' : 'Play'}
        </button>
      </div>
      <ItemStrip fm={fm} parts={parts} active={active} onSelect={pick} progress={playing ? { running, onDone: () => onSelect(step(1)) } : undefined} />
      {/* Using the media (a view switch, a video, a long page) means the user is looking: it stays put. */}
      <div
        key={active}
        className="item-carousel__slide"
        role="group"
        aria-roledescription="slide"
        aria-label={`Item ${index + 1} of ${parts.length}`}
        aria-live={playing ? 'off' : 'polite'}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={() => setPlaying(false)}
        onKeyDown={() => setPlaying(false)}
      >
        {children}
      </div>
    </section>
  );
}

/** The row of items above the media, shown once a ref holds more than one. */
export function ItemStrip({ fm, parts, active, onSelect, progress }: {
  fm: Pick<RefFrontMatter, 'id' | 'slug'>;
  parts: Part[];
  active: number;
  onSelect: (n: number) => void;
  /**
   * While the carousel plays, a bar on the shown item fills, and the carousel moves on when it's full. The bar's
   * animation is the clock, so a pause (hover, focus, a tab in the background) holds both where they are.
   */
  progress?: { running: boolean; onDone: () => void };
}) {
  return (
    <ol className="items-strip" aria-label="Items">
      {parts.map(part => {
        const label = partLabel(part);
        const state = STATE_LABELS[part.capture.state];
        return (
          <li key={part.n}>
            <button
              type="button"
              className="item-tab"
              aria-pressed={part.n === active}
              title={[part.title, part.source.url ?? part.source.file_name].filter(Boolean).join('\n')}
              onClick={() => onSelect(part.n)}
            >
              {/* Keyed on the capture, so a thumbnail that was missing while capturing is fetched again once it's done. */}
              <ItemThumb key={part.capture.updated} url={refFileUrl(fm, part.files.base ? `${part.files.base}/thumb.webp` : 'thumb.webp')} />
              <span className="item-tab__text">
                <span className="item-tab__n">{part.n}</span>
                <span className="item-tab__label">{label}</span>
              </span>
              {state && <span className={`item-tab__state item-tab__state--${part.capture.state}`}>{state}</span>}
              {progress && part.n === active && <Progress {...progress} />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Progress({ running, onDone }: { running: boolean; onDone: () => void }) {
  const bar = useRef<HTMLSpanElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  // A plain listener: React only hears animationend where the browser has AnimationEvent.
  useEffect(() => {
    const node = bar.current;
    const end = () => done.current();
    node?.addEventListener('animationend', end);
    return () => node?.removeEventListener('animationend', end);
  }, []);
  return (
    <span ref={bar} className="item-tab__progress" data-running={running} style={{ animationDuration: `${CAROUSEL_MS}ms` }} aria-hidden="true" />
  );
}

function ItemThumb({ url }: { url: string }) {
  const [missing, setMissing] = useState(false);
  return missing
    ? <span className="item-tab__thumb item-tab__thumb--empty" aria-hidden="true" />
    : <img className="item-tab__thumb" src={url} alt="" loading="lazy" decoding="async" onError={() => setMissing(true)} />;
}

/** Under the media of an added item: its note, how its capture went, and a way to take it out of the ref. */
export function ItemPanel({ id, part, onChanged, onRemove }: {
  id: number;
  part: Part;
  onChanged: () => void;
  onRemove: () => void;
}) {
  const { state, error } = part.capture;
  return (
    <div className="item-panel">
      {part.note && <p className="item-panel__note">{part.note}</p>}
      {(state === 'queued' || state === 'capturing') && <p className="item-panel__state">Capturing this item…</p>}
      {state === 'failed' && (
        <div className="item-panel__problem">
          <p className="status-panel__error">{error ?? 'No reason was recorded.'}</p>
          <RetryAction id={id} onDone={onChanged} />
        </div>
      )}
      {state === 'signin_needed' && <SignInAction id={id} />}
      <button type="button" className="link-button item-panel__remove" onClick={onRemove}>
        Remove item {part.n} from this ref
      </button>
    </div>
  );
}
