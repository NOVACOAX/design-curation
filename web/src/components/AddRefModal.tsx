import { useEffect, useId, useRef, useState } from 'react';
import type { DragEvent, FormEvent, KeyboardEvent } from 'react';
import { CATEGORIES, CATEGORY_LABELS } from '../../../src/core/categories.ts';
import { ApiError, createRef, detectSource } from '../api.ts';
import type { Category } from '../api.ts';

/** What the modal opens with: dropped, pasted or "Open with" files, or a pasted link. */
export type ImportSeed = { files?: File[]; url?: string };

type Props = {
  seed?: ImportSeed;
  onClose: () => void;
  onCreated: (ids: number[]) => void;
  onOpenExisting: (id: number) => void;
};

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif'];
const VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm'];
const ACCEPT = ['image/*', 'video/*', ...IMAGE_EXTENSIONS, ...VIDEO_EXTENSIONS].join(',');
/** Dense frames cover at most this many seconds of a video. */
const DENSE_SPAN_S = 90;
const DETECT_DELAY_MS = 250;
const HTTP_URL = /^https?:\/\/\S+$/i;

const extension = (name: string): string => /\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? '';

function fileKind(file: File): 'image' | 'video' | null {
  const ext = extension(file.name);
  if (IMAGE_EXTENSIONS.includes(ext)) return 'image';
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video';
  return null;
}

const categoryForFile = (file: File): Category => (fileKind(file) === 'video' ? 'videography' : 'photography');

/** Turns a paste into something to import: image/video files, or text that is an http(s) link. */
export function readClipboard(data: DataTransfer | null): ImportSeed | null {
  if (!data) return null;
  const files = Array.from(data.files ?? []).filter(file => fileKind(file) || /^(image|video)\//.test(file.type));
  if (files.length) return { files: files.map(withExtension) };
  const text = data.getData('text/plain').trim();
  return HTTP_URL.test(text) ? { url: text } : null;
}

/** Clipboard images can arrive without a usable name; the server needs an extension. */
function withExtension(file: File): File {
  if (fileKind(file)) return file;
  const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg').replace('quicktime', 'mov') ?? 'png';
  return new File([file], `pasted.${ext}`, { type: file.type });
}

const formatSize = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const formatTime = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Reads a local video's length with a detached <video> element; null until known or if unreadable. */
function useVideoDuration(file: File | null): number | null {
  const [duration, setDuration] = useState<number | null>(null);
  useEffect(() => {
    setDuration(null);
    if (!file || typeof URL.createObjectURL !== 'function') return;
    const src = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => setDuration(Number.isFinite(video.duration) ? video.duration : null);
    video.src = src;
    return () => {
      video.onloadedmetadata = null;
      video.removeAttribute('src');
      URL.revokeObjectURL(src);
    };
  }, [file]);
  return duration;
}

type Job = { key: string; label: string; file?: File; url?: string };
type JobResult =
  | { state: 'saving' }
  | { state: 'saved'; id: number }
  | { state: 'duplicate'; duplicateOf: number }
  | { state: 'error'; message: string };

export function AddRefModal({ seed, onClose, onCreated, onOpenExisting }: Props) {
  const ids = useId();
  const panel = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>(() => seed?.files ?? []);
  const [url, setUrl] = useState(seed?.url ?? '');
  const [category, setCategory] = useState<Category | ''>(() => (seed?.files?.[0] ? categoryForFile(seed.files[0]) : ''));
  const [categoryChosen, setCategoryChosen] = useState(false);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, JobResult>>({});
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  // Escape and backdrop clicks are easy to hit by accident; ignore them while saving.
  const busyNow = useRef(false);
  useEffect(() => {
    busyNow.current = busy;
  }, [busy]);
  const dismiss = () => {
    if (!busyNow.current) onClose();
  };

  // Results are keyed per file and per link, so editing the list never mixes up which item a result belongs to.
  const fileKeys = useRef({ next: 0, ids: new WeakMap<File, number>() });
  const fileKey = (file: File): number => {
    const keys = fileKeys.current;
    if (!keys.ids.has(file)) keys.ids.set(file, keys.next++);
    return keys.ids.get(file)!;
  };

  const singleVideo = files.length === 1 && fileKind(files[0]!) === 'video' ? files[0]! : null;
  const duration = useVideoDuration(singleVideo);
  const showRange = singleVideo !== null && !url.trim() && duration !== null && duration > DENSE_SPAN_S;
  const trimmedUrl = url.trim();
  const jobs: Job[] = [
    ...files.map(file => ({ key: `file:${fileKey(file)}`, label: file.name, file })),
    ...(trimmedUrl ? [{ key: `url:${trimmedUrl}`, label: trimmedUrl, url: trimmedUrl }] : []),
  ];
  const savedIds = (all: Record<string, JobResult>) =>
    jobs.flatMap(job => { const r = all[job.key]; return r?.state === 'saved' ? [r.id] : []; });

  // Links: the server knows which category a platform usually means.
  useEffect(() => {
    if (categoryChosen || files.length || !HTTP_URL.test(trimmedUrl)) return;
    let current = true;
    const timer = setTimeout(() => {
      detectSource(trimmedUrl).then(
        detected => { if (current) setCategory(detected.defaultCategory); },
        () => undefined,
      );
    }, DETECT_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmedUrl, files.length, categoryChosen]);

  // Focus the first field on open; Escape closes; focus returns to where it was.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLElement>(files.length ? 'select' : 'input[type="url"]')?.focus();
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
    // Only on open: re-running would steal focus while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addFiles = (incoming: File[]) => {
    const accepted = incoming.filter(file => fileKind(file));
    const rejected = incoming.filter(file => !fileKind(file));
    setError(rejected.length
      ? `Can't import ${rejected.map(f => f.name).join(', ')}. Use jpg, png, webp, gif, heic, mp4, mov or webm.`
      : null);
    if (!accepted.length) return;
    setFiles(current => [...current, ...accepted]);
    if (!categoryChosen && !files.length) setCategory(categoryForFile(accepted[0]!));
  };

  // While open, a paste outside the text fields adds to this import.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      const pasted = readClipboard(event.clipboardData);
      if (!pasted) return;
      event.preventDefault();
      if (pasted.files) addFiles(pasted.files);
      if (pasted.url) setUrl(pasted.url);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  const parseRange = (): { start: number; end: number } | undefined | 'invalid' => {
    if (!showRange || (!rangeStart.trim() && !rangeEnd.trim())) return undefined;
    const start = Number(rangeStart);
    const end = Number(rangeEnd);
    if (!rangeStart.trim() || !rangeEnd.trim() || !(start >= 0) || !(end > start) || end > duration! + 0.5) return 'invalid';
    return { start, end };
  };

  const save = async (job: Job, chosen: Category, range: { start: number; end: number } | undefined, force: boolean): Promise<JobResult> => {
    try {
      const result = await createRef({
        category: chosen,
        file: job.file,
        url: job.url,
        title: jobs.length === 1 ? title.trim() || undefined : undefined,
        note: note.trim() || undefined,
        range: job.file ? range : undefined,
        force,
      });
      return result.created ? { state: 'saved', id: result.id } : { state: 'duplicate', duplicateOf: result.duplicateOf };
    } catch (err) {
      return { state: 'error', message: err instanceof ApiError ? err.message : "Couldn't reach the library server." };
    }
  };

  /** The chosen category; for a link saved before detection answered, the detected one. */
  const resolveCategory = async (): Promise<Category | null> => {
    if (category) return category;
    if (files.length || !trimmedUrl) return null;
    const detected = await detectSource(trimmedUrl).catch(() => null);
    if (detected) setCategory(detected.defaultCategory);
    return detected?.defaultCategory ?? null;
  };

  const run = async (todo: Job[], force: boolean) => {
    const range = parseRange();
    if (range === 'invalid') {
      setError(`Give both times in seconds, with the start before the end and within ${formatTime(duration ?? 0)}.`);
      return;
    }
    setBusy(true);
    setError(null);
    const chosen = await resolveCategory();
    if (!chosen) {
      setBusy(false);
      setError('Choose a category.');
      return;
    }
    let all = results;
    for (const job of todo) {
      all = { ...all, [job.key]: { state: 'saving' } };
      setResults(all);
      all = { ...all, [job.key]: await save(job, chosen, range, force) };
      setResults(all);
    }
    setBusy(false);
    if (jobs.every(job => all[job.key]?.state === 'saved')) onCreated(savedIds(all));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!jobs.length) return setError('Drop a file, choose one, or paste a link.');
    if (trimmedUrl && !HTTP_URL.test(trimmedUrl)) return setError('Links must start with http:// or https://');
    void run(jobs.filter(job => results[job.key]?.state !== 'saved'), false);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    addFiles(Array.from(event.dataTransfer.files));
  };

  // Keep Tab inside the dialog.
  const trapFocus = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || !panel.current) return;
    const focusable = Array.from(panel.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]'))
      .filter(el => !el.hasAttribute('disabled') && el.tabIndex !== -1);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  const problems = jobs.filter(job => ['duplicate', 'error'].includes(results[job.key]?.state ?? ''));

  return (
    <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div
        ref={panel}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${ids}-heading`}
        onKeyDown={trapFocus}
      >
        <div className="modal__head">
          <h2 id={`${ids}-heading`} className="modal__title">Add a ref</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={onClose}>×</button>
        </div>

        <form className="modal__form" onSubmit={submit} noValidate>
          <div
            className={`drop-zone${dragging ? ' drop-zone--over' : ''}`}
            onDragOver={event => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <p className="drop-zone__lead">Drop images or videos here</p>
            <p className="drop-zone__hint">
              <button type="button" className="link-button" onClick={() => fileInput.current?.click()}>Choose files</button>
              {' '}or paste an image
            </p>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }}
            />
            {files.length > 0 && (
              <ul className="file-list" aria-label="Files to import">
                {files.map(file => (
                  <li key={fileKey(file)}>
                    <span className="file-list__name">{file.name}</span>
                    <span className="file-list__meta">{fileKind(file)} · {formatSize(file.size)}</span>
                    <button
                      type="button"
                      className="icon-button icon-button--small"
                      aria-label={`Remove ${file.name}`}
                      onClick={() => setFiles(current => current.filter(f => f !== file))}
                    >×</button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="field">
            <label htmlFor={`${ids}-url`}>Link</label>
            <input
              id={`${ids}-url`}
              type="url"
              inputMode="url"
              placeholder="https://"
              autoComplete="off"
              value={url}
              onChange={event => setUrl(event.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor={`${ids}-category`}>Category</label>
            <select
              id={`${ids}-category`}
              value={category}
              onChange={event => { setCategory(event.target.value as Category); setCategoryChosen(true); }}
            >
              <option value="" disabled>Choose a category</option>
              {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
            </select>
          </div>

          {jobs.length <= 1 && (
            <div className="field">
              <label htmlFor={`${ids}-title`}>Title <span className="field__optional">optional</span></label>
              <input id={`${ids}-title`} type="text" value={title} onChange={event => setTitle(event.target.value)} />
            </div>
          )}

          <div className="field">
            <label htmlFor={`${ids}-note`}>Note <span className="field__optional">optional</span></label>
            <textarea
              id={`${ids}-note`}
              rows={2}
              placeholder="What caught your eye"
              value={note}
              onChange={event => setNote(event.target.value)}
            />
          </div>

          {showRange && (
            <fieldset className="field range">
              <legend>The part I like <span className="field__optional">optional</span></legend>
              <p className="field__help">
                This video is {formatTime(duration!)} long. Detailed frames cover {DENSE_SPAN_S} s: the first {DENSE_SPAN_S} s, or from your start time.
              </p>
              <div className="range__inputs">
                <label>
                  <span>Start (s)</span>
                  <input type="number" min={0} max={Math.floor(duration!)} step="any" value={rangeStart} onChange={e => setRangeStart(e.target.value)} />
                </label>
                <label>
                  <span>End (s)</span>
                  <input type="number" min={0} max={Math.ceil(duration!)} step="any" value={rangeEnd} onChange={e => setRangeEnd(e.target.value)} />
                </label>
              </div>
            </fieldset>
          )}

          {problems.length > 0 && (
            <ul className="import-problems" aria-live="polite">
              {problems.map(job => {
                const result = results[job.key]!;
                return (
                  <li key={job.key} className="import-problem">
                    <p className="import-problem__item">{job.label}</p>
                    {result.state === 'duplicate' ? (
                      <>
                        <p className="import-problem__title">Already in your library</p>
                        <div className="import-problem__actions">
                          <button type="button" className="button" onClick={() => onOpenExisting(result.duplicateOf)}>Open it</button>
                          <button type="button" className="button" disabled={busy} onClick={() => void run([job], true)}>Add anyway</button>
                        </div>
                      </>
                    ) : (
                      result.state === 'error' && <p className="import-problem__title" role="alert">{result.message}</p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {error && <p className="form-error" role="alert">{error}</p>}

          <div className="modal__actions">
            <button type="button" className="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="button button--ink" disabled={busy}>
              {busy ? 'Saving…' : 'Save to library'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
