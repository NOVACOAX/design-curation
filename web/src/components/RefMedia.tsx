import { useRef, useState } from 'react';
import { refFileUrl } from '../api.ts';
import type { RefDetail } from '../api.ts';

type Props = { detail: RefDetail };

/** What a website capture can hold, in switcher order. */
const CAPTURE_VIEWS = [
  { file: 'desktop.png', label: 'Desktop', kind: 'image' },
  { file: 'tablet.png', label: 'Tablet', kind: 'image' },
  { file: 'mobile.png', label: 'Mobile', kind: 'image' },
  { file: 'full-page.png', label: 'Full page', kind: 'full' },
  { file: 'scroll.mp4', label: 'Scroll video', kind: 'video' },
] as const;

const VIDEO = /\.(mp4|m4v|mov|webm)$/i;
// HEIC can't be shown by Chrome; those refs fall back to the thumbnail.
const IMAGE = /\.(jpe?g|png|webp|gif|avif)$/i;

const fileName = (url: string): string => decodeURIComponent(url.split('/').at(-1) ?? '');

export const formatTime = (s: number): string => {
  const tenths = Math.round(Math.max(0, s) * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
};

/** The hero's left column: website captures, a video with its frames, or the source images. */
export function RefMedia({ detail }: Props) {
  const { fm, files } = detail;
  const captures = new Map(files.capture.map(url => [fileName(url), url]));
  const views = CAPTURE_VIEWS.flatMap(view => {
    const url = captures.get(view.file);
    return url ? [{ ...view, url }] : [];
  });
  const videos = files.source.filter(url => VIDEO.test(fileName(url)));
  const images = files.source.filter(url => IMAGE.test(fileName(url)));

  if (views.length > 0) return <CaptureViews views={views} title={fm.title} />;
  if (videos.length > 0) return <VideoWithFrames detail={detail} src={videos[0]!} />;
  if (images.length > 0) return <ImageSet images={images} title={fm.title} />;
  if (files.frames?.sparse.length) {
    return <ImageSet images={files.frames.sparse.map(frame => refFileUrl(fm, frame.file))} title={fm.title} />;
  }
  return <Thumb detail={detail} />;
}

type View = { file: string; label: string; kind: 'image' | 'full' | 'video'; url: string };

function CaptureViews({ views, title }: { views: View[]; title: string }) {
  const [active, setActive] = useState(views[0]!.file);
  const view = views.find(v => v.file === active) ?? views[0]!;
  return (
    <div className="media">
      <div className="media__switch" role="group" aria-label="Capture">
        {views.map(v => (
          <button
            key={v.file}
            type="button"
            className="media__view"
            aria-pressed={v.file === view.file}
            onClick={() => setActive(v.file)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div className={`media__stage media__stage--${view.kind}${view.file === 'mobile.png' ? ' media__stage--narrow' : ''}`}>
        {view.kind === 'video'
          ? <video key={view.url} src={view.url} controls preload="metadata" />
          : <img key={view.url} src={view.url} alt={`${title}, ${view.label.toLowerCase()} capture`} />}
      </div>
    </div>
  );
}

function VideoWithFrames({ detail, src }: { detail: RefDetail; src: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const frames = detail.files.frames?.sparse ?? [];
  const seek = (t: number) => {
    if (video.current) video.current.currentTime = t;
  };
  return (
    <div className="media">
      <div className="media__stage media__stage--video">
        <video ref={video} src={src} controls preload="metadata" />
      </div>
      {frames.length > 0 && (
        <ol className="frames-strip" aria-label="Frames">
          {frames.map(frame => (
            <li key={frame.file}>
              <button type="button" className="frame" onClick={() => seek(frame.t)} aria-label={`Jump to ${formatTime(frame.t)}`}>
                <img src={refFileUrl(detail.fm, frame.file)} alt="" loading="lazy" decoding="async" />
                <span className="frame__time">{formatTime(frame.t)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function ImageSet({ images, title }: { images: string[]; title: string }) {
  const [active, setActive] = useState(0);
  const current = images[Math.min(active, images.length - 1)]!;
  return (
    <div className="media">
      <div className="media__stage media__stage--image">
        <img key={current} src={current} alt={title} />
      </div>
      {images.length > 1 && (
        <ol className="frames-strip" aria-label="Images">
          {images.map((url, i) => (
            <li key={url}>
              <button
                type="button"
                className="frame"
                aria-pressed={i === active}
                aria-label={`Image ${i + 1} of ${images.length}`}
                onClick={() => setActive(i)}
              >
                <img src={url} alt="" loading="lazy" decoding="async" />
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const EMPTY_LABELS: Record<RefDetail['fm']['capture']['state'], string> = {
  queued: 'Capturing…',
  capturing: 'Capturing…',
  signin_needed: 'Waiting for sign-in',
  failed: 'Nothing captured',
  done: 'Nothing to show',
};

/** Nothing viewable yet (still capturing, or only HEIC): the card thumbnail, if there is one. */
function Thumb({ detail }: { detail: RefDetail }) {
  const [missing, setMissing] = useState(false);
  return (
    <div className="media">
      <div className="media__stage media__stage--image">
        {missing ? (
          <div className="media__empty">
            <span>{EMPTY_LABELS[detail.fm.capture.state]}</span>
          </div>
        ) : (
          <img src={refFileUrl(detail.fm, 'thumb.webp')} alt={detail.fm.title} onError={() => setMissing(true)} />
        )}
      </div>
    </div>
  );
}
