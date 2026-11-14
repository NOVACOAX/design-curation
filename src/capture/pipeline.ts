import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_TIMEOUTS } from '../core/config.ts';
import { listRefs, readRef, refFiles, renameRef, writeRef } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import type { CaptureState } from '../core/schema.ts';
import { ProfileBusyError, signInEvents } from './browser.ts';
import { detectSource } from './detect.ts';
import { extractFrames, makeThumb, normalizeUpload, probe } from './media.ts';
import type { FramesManifest } from './media.ts';
import { captureSocial } from './social.ts';
import { CaptureError, downloadVideo } from './video.ts';
import { captureWebsite } from './website.ts';
import { captureWhatships } from './whatships.ts';

// ---------------------------------------------------------------------------
// One capture
// ---------------------------------------------------------------------------

export type CaptureHooks = {
  /** Called with the id after every capture-state write. */
  onChange?: (id: number) => void;
  /** Called when a sign-in window holds the browser profile; the ref is left `queued` to be retried later. */
  onBusy?: (id: number) => void;
};

type Outcome = {
  signinNeeded: boolean;
  /** A title found by the capture, used only while the ref is still `Untitled`. */
  title?: string;
  author?: string;
};

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.tif', '.tiff']);

/** HEIC/HEIF files are already a `.jpg` by the time this is asked: `normalizeUpload` converts them first. */
const isImageFile = (file: string): boolean => IMAGE_EXTENSIONS.has(path.extname(file).toLowerCase());

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}

/** Passed into the work so a ref that timed out stops spending effort on later steps. */
type Guard = { aborted: boolean };

function check(guard: Guard): void {
  if (guard.aborted) throw new CaptureError('other', 'Capture timed out');
}

async function firstImageInSource(sourceDir: string): Promise<string | undefined> {
  let names: string[];
  try {
    names = await fs.readdir(sourceDir);
  } catch {
    return undefined;
  }
  const name = names.sort().find(n => IMAGE_EXTENSIONS.has(path.extname(n).toLowerCase()));
  return name ? path.join(sourceDir, name) : undefined;
}

/** `capture/desktop.png`, else the first image in `source/`, else the middle of the sparse frames. */
async function pickThumbSource(ref: Ref, manifest: FramesManifest | undefined): Promise<string | undefined> {
  const desktop = path.join(refFiles(ref).capture, 'desktop.png');
  if (await exists(desktop)) return desktop;
  const image = await firstImageInSource(refFiles(ref).source);
  if (image) return image;
  const sparse = manifest?.sparse ?? [];
  const middle = sparse[Math.floor(sparse.length / 2)];
  return middle ? path.join(ref.dir, middle.file) : undefined;
}

async function makeRefThumb(ref: Ref, source: string | undefined): Promise<void> {
  if (!source) throw new CaptureError('other', 'Nothing was captured to make a thumbnail from');
  await makeThumb(source, refFiles(ref).thumb);
}

function framesFor(ref: Ref, video: string): Promise<FramesManifest> {
  const { category, source } = ref.fm;
  return extractFrames(video, ref.dir, {
    dense: category === 'motion' || category === 'videography',
    range: source.range,
  });
}

/** The title of a captured page: the `# heading` that `captureWebsite` writes first into `capture/page.md`. */
async function websiteTitle(ref: Ref, url: string): Promise<string | undefined> {
  try {
    const text = await fs.readFile(path.join(refFiles(ref).capture, 'page.md'), 'utf8');
    const title = /^#\s+(.+?)\s*$/m.exec(text)?.[1];
    return title && title !== url ? title : undefined;
  } catch {
    return undefined;
  }
}

/** A file the user supplied (an upload, or one attached to rescue a failed link). */
async function captureFile(ref: Ref, fileName: string, guard: Guard): Promise<Outcome> {
  const original = path.join(refFiles(ref).source, fileName);
  if (!(await exists(original))) throw new CaptureError('other', `The file ${fileName} is missing from the ref's source folder`);
  const file = await normalizeUpload(original);
  check(guard);

  if (isImageFile(file)) {
    await makeRefThumb(ref, file);
    return { signinNeeded: false };
  }
  if (!(await probe(file)).hasVideo) throw new CaptureError('other', `${fileName} is neither an image nor a video`);
  const manifest = await framesFor(ref, file);
  check(guard);
  await makeRefThumb(ref, await pickThumbSource(ref, manifest));
  return { signinNeeded: false };
}

async function captureLink(ref: Ref, url: string, guard: Guard): Promise<Outcome> {
  const { strategy } = detectSource(url);

  if (strategy === 'website') {
    const { signinNeeded } = await captureWebsite(url, ref.dir);
    check(guard);
    if (signinNeeded) return { signinNeeded: true };
    await makeRefThumb(ref, await pickThumbSource(ref, undefined));
    return { signinNeeded: false, title: await websiteTitle(ref, url) };
  }

  let video: string | undefined;
  let title: string | undefined;
  let author: string | undefined;

  if (strategy === 'video') {
    try {
      // The whole video is downloaded: sparse frames cover all of it, and `extractFrames` applies the range for dense ones.
      const downloaded = await downloadVideo(url, ref.dir);
      video = downloaded.file;
      title = downloaded.info.title;
      author = downloaded.info.uploader;
    } catch (error) {
      if (error instanceof CaptureError && error.kind === 'signin') return { signinNeeded: true };
      throw error;
    }
  } else if (strategy === 'whatships') {
    // Re-read so edits made while this ref waited in the queue are not overwritten by the strategy's own write.
    const captured = await captureWhatships(await readRef(ref.fm.id));
    video = captured.videoFile;
    title = captured.meta.title;
  } else {
    const captured = await captureSocial(await readRef(ref.fm.id));
    if (captured.signinNeeded) return { signinNeeded: true };
    if (!captured.videoFile && captured.imageFiles.length === 0) {
      throw new CaptureError('no_video', 'The post had no video or images to capture');
    }
    video = captured.videoFile;
    title = captured.title;
    author = captured.uploader;
  }
  check(guard);

  const manifest = video ? await framesFor(ref, video) : undefined;
  check(guard);
  await makeRefThumb(ref, await pickThumbSource(ref, manifest));
  return { signinNeeded: false, title, author };
}

function capture(ref: Ref, guard: Guard): Promise<Outcome> {
  const { file_name, url } = ref.fm.source;
  // A named file wins: it is either the upload itself, or what was attached to rescue a failed link.
  if (file_name) return captureFile(ref, file_name, guard);
  if (ref.fm.source.kind === 'link' && url) return captureLink(ref, url, guard);
  return Promise.reject(new CaptureError('other', 'This ref has neither an uploaded file nor a link to capture'));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Reads the ref fresh (so edits made while capturing survive), applies `change`, writes, then dispatches. */
async function writeState(
  id: number,
  hooks: CaptureHooks,
  change: (fm: Ref['fm']) => void,
  state: CaptureState['state'],
  error?: string,
): Promise<Ref> {
  const ref = await readRef(id);
  change(ref.fm);
  const capture: CaptureState = { state, updated: new Date().toISOString() };
  if (error !== undefined) capture.error = error;
  ref.fm.capture = capture;
  await writeRef(ref);
  hooks.onChange?.(id);
  return ref;
}

function fillTitle(fm: Ref['fm'], title: string | undefined): void {
  const untitled = !fm.title.trim() || fm.title === 'Untitled';
  const text = title?.replace(/\s+/g, ' ').trim();
  if (text && untitled && !fm.locked_fields.includes('title')) fm.title = text;
}

/** A ref imported without a title has a placeholder slug (`untitled`, `untitled-2`…). */
const PLACEHOLDER_SLUG = /^untitled(-\d+)?$/;

/**
 * Once capture has found a title for an Untitled ref, its slug and folder follow it, so the ref can be
 * found by name. The capture itself has succeeded either way, so a failed move is only logged.
 */
async function slugFromTitle(ref: Ref, hooks: CaptureHooks): Promise<void> {
  if (!PLACEHOLDER_SLUG.test(ref.fm.slug) || ref.fm.title === 'Untitled') return;
  try {
    const moved = await renameRef(ref.fm.id, ref.fm.title);
    if (moved.dir !== ref.dir) hooks.onChange?.(ref.fm.id);
  } catch (error) {
    console.warn(`Ref ${ref.fm.id} keeps the slug "${ref.fm.slug}": ${errorMessage(error)}`);
  }
}

/**
 * Captures one ref and leaves its `capture.state` at exactly one of `done`, `signin_needed` or `failed`
 * (a failed ref also becomes `capture_failed`). The single exception is a sign-in window holding the
 * browser profile: the ref stays `queued` and `hooks.onBusy` is told, so the queue can try again later.
 */
export async function runCapture(id: number, hooks: CaptureHooks = {}): Promise<void> {
  const ref = await writeState(id, hooks, () => undefined, 'capturing');

  const guard: Guard = { aborted: false };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      guard.aborted = true;
      reject(new CaptureError('other', 'Capture timed out'));
    }, CAPTURE_TIMEOUTS.captureMs);
  });
  const job = capture(ref, guard);
  job.catch(() => undefined); // if the timeout wins, the job's later failure must not go unhandled

  try {
    const outcome = await Promise.race([job, timeout]);
    if (outcome.signinNeeded) {
      await writeState(id, hooks, () => undefined, 'signin_needed');
      return;
    }
    const done = await writeState(id, hooks, fm => {
      fillTitle(fm, outcome.title);
      if (outcome.author && !fm.source.author) fm.source.author = outcome.author;
      if (fm.status === 'capture_failed') fm.status = 'pending';
    }, 'done');
    await slugFromTitle(done, hooks);
  } catch (error) {
    if (error instanceof ProfileBusyError) {
      // Told before anything else is awaited, so a sign-in window closing in the meantime cannot be missed.
      hooks.onBusy?.(id);
      await writeState(id, hooks, () => undefined, 'queued');
      return;
    }
    await writeState(id, hooks, fm => {
      fm.status = 'capture_failed';
    }, 'failed', errorMessage(error));
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

/** Runs captures one at a time. Emits `'changed'` with the ref id after every state write. */
export class CaptureQueue extends EventEmitter {
  waiting: number[] = [];
  running: number | null = null;
  private pump: Promise<void> | null = null;

  /** Adds a ref to the line. A ref that is already waiting or running is left alone. */
  enqueue(id: number): void {
    if (id === this.running || this.waiting.includes(id)) return;
    this.push(id);
  }

  private push(id: number): void {
    if (!this.waiting.includes(id)) this.waiting.push(id);
    this.pump ??= this.drain().finally(() => {
      this.pump = null;
    });
  }

  /** Puts a failed (or stuck) ref back in the line. A ref that is already waiting or running is left alone. */
  retry(id: number): void {
    if (id === this.running || this.waiting.includes(id)) return;
    void this.requeue(id);
  }

  /** Resolves once nothing is running or waiting. */
  async whenIdle(): Promise<void> {
    while (this.pump) await this.pump;
  }

  private async requeue(id: number): Promise<void> {
    try {
      await writeState(id, { onChange: changed => this.emit('changed', changed) }, fm => {
        if (fm.status === 'capture_failed') fm.status = 'pending';
      }, 'queued');
    } catch (error) {
      console.error(`Could not requeue ref ${id}: ${errorMessage(error)}`);
      return;
    }
    this.push(id);
  }

  private async drain(): Promise<void> {
    for (let id = this.waiting.shift(); id !== undefined; id = this.waiting.shift()) {
      this.running = id;
      try {
        await runCapture(id, {
          onChange: changed => this.emit('changed', changed),
          // Come back when the sign-in window has closed and the profile is free.
          onBusy: busy => {
            // The capture that was turned away may still be winding down, so this bypasses the "running" check.
            signInEvents.once('closed', () => this.push(busy));
          },
        });
      } catch (error) {
        console.error(`Capture of ref ${id} crashed: ${errorMessage(error)}`);
      }
      this.running = null;
    }
  }
}

/** The queue the server shares; tests make their own. */
export const captureQueue = new CaptureQueue();

/** Enqueues every ref left in `queued` or `capturing`, such as after the server was stopped mid-capture. */
export async function resumeUnfinished(queue: CaptureQueue): Promise<void> {
  const { refs } = await listRefs();
  for (const { fm } of refs) {
    if (fm.capture.state === 'queued' || fm.capture.state === 'capturing') queue.enqueue(fm.id);
  }
}

/** Copies `file` into the ref's `source/`, names it in `source.file_name`, and queues the ref for capture again. */
export async function attachFileToRef(id: number, file: string, queue: CaptureQueue = captureQueue): Promise<void> {
  const ref = await readRef(id);
  const fileName = path.basename(file);
  const sourceDir = refFiles(ref).source;
  await fs.mkdir(sourceDir, { recursive: true });
  await fs.copyFile(file, path.join(sourceDir, fileName));
  ref.fm.source.file_name = fileName;
  ref.fm.status = 'pending';
  ref.fm.capture = { state: 'queued', updated: new Date().toISOString() };
  await writeRef(ref);
  queue.emit('changed', id);
  queue.enqueue(id);
}
