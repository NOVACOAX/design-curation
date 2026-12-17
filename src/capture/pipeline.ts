import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_TIMEOUTS } from '../core/config.ts';
import { isVideoCategory } from '../core/categories.ts';
import type { Category } from '../core/categories.ts';
import { itemDir, listRefs, readRef, refFiles, renameRef, updateRef } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import type { CaptureState, RefItem, Source } from '../core/schema.ts';
import { ProfileBusyError, signInEvents } from './browser.ts';
import { detectSource } from './detect.ts';
import { extractFrames, makeThumb, normalizeUpload, probe } from './media.ts';
import type { FramesManifest } from './media.ts';
import { captureSocial } from './social.ts';
import { measureSound } from './sound.ts';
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
  originalPost?: string;
  /** The captured video, when there is one. */
  video?: string;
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

/** One item of a ref to capture: its source, and the folder its `source/`, `capture/` and `frames/` live in. */
type Target = { dir: string; source: Source; category: Category };

const targetFiles = (target: Target) => refFiles({ dir: target.dir } as Ref);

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
async function pickThumbSource(target: Target, manifest: FramesManifest | undefined): Promise<string | undefined> {
  const files = targetFiles(target);
  const desktop = path.join(files.capture, 'desktop.png');
  if (await exists(desktop)) return desktop;
  const image = await firstImageInSource(files.source);
  if (image) return image;
  const sparse = manifest?.sparse ?? [];
  const middle = sparse[Math.floor(sparse.length / 2)];
  return middle ? path.join(target.dir, middle.file) : undefined;
}

async function makeTargetThumb(target: Target, source: string | undefined): Promise<void> {
  if (!source) throw new CaptureError('other', 'Nothing was captured to make a thumbnail from');
  await makeThumb(source, targetFiles(target).thumb);
}

function framesFor(target: Target, video: string): Promise<FramesManifest> {
  const { category, source } = target;
  return extractFrames(video, target.dir, {
    dense: isVideoCategory(category),
    range: source.range,
  });
}

/** The title of a captured page: the `# heading` that `captureWebsite` writes first into `capture/page.md`. */
async function websiteTitle(target: Target, url: string): Promise<string | undefined> {
  try {
    const text = await fs.readFile(path.join(targetFiles(target).capture, 'page.md'), 'utf8');
    const title = /^#\s+(.+?)\s*$/m.exec(text)?.[1];
    return title && title !== url ? title : undefined;
  } catch {
    return undefined;
  }
}

/** A file the user supplied (an upload, or one attached to rescue a failed link). */
async function captureFile(target: Target, fileName: string, guard: Guard): Promise<Outcome> {
  const original = path.join(targetFiles(target).source, fileName);
  if (!(await exists(original))) throw new CaptureError('other', `The file ${fileName} is missing from the ref's source folder`);
  const file = await normalizeUpload(original);
  check(guard);

  if (isImageFile(file)) {
    await makeTargetThumb(target, file);
    return { signinNeeded: false };
  }
  if (!(await probe(file)).hasVideo) throw new CaptureError('other', `${fileName} is neither an image nor a video`);
  const manifest = await framesFor(target, file);
  check(guard);
  await makeTargetThumb(target, await pickThumbSource(target, manifest));
  return { signinNeeded: false, video: file };
}

async function captureLink(target: Target, url: string, guard: Guard): Promise<Outcome> {
  const { strategy } = detectSource(url);

  if (strategy === 'website') {
    const { signinNeeded } = await captureWebsite(url, target.dir);
    check(guard);
    if (signinNeeded) return { signinNeeded: true };
    await makeTargetThumb(target, await pickThumbSource(target, undefined));
    return { signinNeeded: false, title: await websiteTitle(target, url) };
  }

  let video: string | undefined;
  let title: string | undefined;
  let author: string | undefined;
  let originalPost: string | undefined;

  if (strategy === 'video') {
    try {
      // The whole video is downloaded: sparse frames cover all of it, and `extractFrames` applies the range for dense ones.
      const downloaded = await downloadVideo(url, target.dir);
      video = downloaded.file;
      title = downloaded.info.title;
      author = downloaded.info.uploader;
    } catch (error) {
      if (error instanceof CaptureError && error.kind === 'signin') return { signinNeeded: true };
      throw error;
    }
  } else if (strategy === 'whatships') {
    const captured = await captureWhatships({ url, dir: target.dir });
    video = captured.videoFile;
    title = captured.meta.title;
    author = captured.meta.author;
    originalPost = captured.meta.original_post;
  } else {
    const captured = await captureSocial({ url, dir: target.dir });
    if (captured.signinNeeded) return { signinNeeded: true };
    if (!captured.videoFile && captured.imageFiles.length === 0) {
      throw new CaptureError('no_video', 'The post had no video or images to capture');
    }
    video = captured.videoFile;
    title = captured.title;
    author = captured.uploader;
  }
  check(guard);

  const manifest = video ? await framesFor(target, video) : undefined;
  check(guard);
  await makeTargetThumb(target, await pickThumbSource(target, manifest));
  return { signinNeeded: false, title, author, originalPost, video };
}

function capture(target: Target, guard: Guard): Promise<Outcome> {
  const { file_name, url } = target.source;
  // A named file wins: it is either the upload itself, or what was attached to rescue a failed link.
  if (file_name) return captureFile(target, file_name, guard);
  if (target.source.kind === 'link' && url) return captureLink(target, url, guard);
  return Promise.reject(new CaptureError('other', 'This ref has neither an uploaded file nor a link to capture'));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Item 1 is the ref's own `source` and `capture`; later items are in `items`. */
type Part = { source: Source; capture: CaptureState };

function partOf(fm: Ref['fm'], n: number): Part | undefined {
  return n === 1 ? fm : fm.items?.find(item => item.n === n);
}

/**
 * Reads the ref fresh (so edits made while capturing survive), applies `change` to it and to item `n`,
 * sets that item's capture state, writes, then dispatches. Null when the item was removed meanwhile.
 */
async function writeState(
  id: number,
  n: number,
  hooks: CaptureHooks,
  change: (fm: Ref['fm'], part: Part) => void,
  state: CaptureState['state'],
  error?: string,
): Promise<Ref | null> {
  let found = true;
  const ref = await updateRef(id, ({ fm }) => {
    const part = partOf(fm, n);
    if (!part) {
      found = false;
      return;
    }
    change(fm, part);
    const capture: CaptureState = { state, updated: new Date().toISOString() };
    if (error !== undefined) capture.error = error;
    part.capture = capture;
  });
  hooks.onChange?.(id);
  return found ? ref : null;
}

const cleanTitle = (title: string | undefined): string | undefined => title?.replace(/\s+/g, ' ').trim() || undefined;

function fillTitle(fm: Ref['fm'], title: string | undefined): void {
  const untitled = !fm.title.trim() || fm.title === 'Untitled';
  const text = cleanTitle(title);
  if (text && untitled && !fm.locked_fields.includes('title')) fm.title = text;
}

/** What a finished capture found, recorded on the ref (item 1) or on the item itself. */
function recordOutcome(fm: Ref['fm'], n: number, part: Part, outcome: Outcome): void {
  if (n === 1) {
    fillTitle(fm, outcome.title);
    if (fm.status === 'capture_failed') fm.status = 'pending';
  } else {
    const item = part as RefItem;
    const title = cleanTitle(outcome.title);
    if (title && !item.title) item.title = title;
  }
  if (outcome.author && !part.source.author) part.source.author = outcome.author;
  if (outcome.originalPost) part.source.original_post = outcome.originalPost;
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
 * Measures the sound of a captured video. It comes after the capture proper, with a time limit of its
 * own, and a failure only leaves the ref without a sound report: analysis tries again.
 */
async function captureSound(target: Target, video: string | undefined): Promise<void> {
  if (!video || !isVideoCategory(target.category)) return;
  try {
    await measureSound(video, target.dir);
  } catch (error) {
    console.warn(`${path.basename(target.dir)}: ${errorMessage(error)}`);
  }
}

const WAITING = new Set<CaptureState['state']>(['queued', 'capturing']);

/** Captures item `n`. Returns `'busy'` when a sign-in window holds the browser profile. */
async function capturePart(id: number, n: number, hooks: CaptureHooks): Promise<'busy' | void> {
  const ref = await writeState(id, n, hooks, () => undefined, 'capturing');
  if (!ref) return;
  const target: Target = {
    dir: itemDir(ref, n),
    source: partOf(ref.fm, n)!.source,
    category: ref.fm.category,
  };

  const guard: Guard = { aborted: false };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      guard.aborted = true;
      reject(new CaptureError('other', 'Capture timed out'));
    }, CAPTURE_TIMEOUTS.captureMs);
  });
  const job = capture(target, guard);
  job.catch(() => undefined); // if the timeout wins, the job's later failure must not go unhandled

  try {
    const outcome = await Promise.race([job, timeout]);
    if (outcome.signinNeeded) {
      await writeState(id, n, hooks, () => undefined, 'signin_needed');
      return;
    }
    clearTimeout(timer);
    await captureSound(target, outcome.video);
    const done = await writeState(id, n, hooks, (fm, part) => recordOutcome(fm, n, part, outcome), 'done');
    if (done && n === 1) await slugFromTitle(done, hooks);
  } catch (error) {
    if (error instanceof ProfileBusyError) {
      // Told before anything else is awaited, so a sign-in window closing in the meantime cannot be missed.
      hooks.onBusy?.(id);
      await writeState(id, n, hooks, () => undefined, 'queued');
      return 'busy';
    }
    await writeState(id, n, hooks, fm => {
      if (n === 1) fm.status = 'capture_failed';
    }, 'failed', errorMessage(error));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Captures every item of a ref that is waiting (`queued`, or `capturing` when the server stopped
 * mid-capture). Each item is left at exactly one of `done`,
 * `signin_needed` or `failed`; a failed first item also makes the ref `capture_failed`. The single
 * exception is a sign-in window holding the browser profile: that item and the ones after it stay
 * `queued` and `hooks.onBusy` is told, so the queue can try again later.
 */
export async function runCapture(id: number, hooks: CaptureHooks = {}): Promise<void> {
  const { fm } = await readRef(id);
  const waiting = [fm, ...(fm.items ?? [])]
    .flatMap((part, i) => (WAITING.has(part.capture.state) ? [i === 0 ? 1 : (part as RefItem).n] : []));
  for (const n of waiting) {
    if ((await capturePart(id, n, hooks)) === 'busy') return;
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
  /** Refs given more to capture (a new item) while they were running: they go round once more. */
  private again = new Set<number>();

  /** Adds a ref to the line. A ref already waiting is left alone; one running goes round again when it finishes. */
  enqueue(id: number): void {
    if (this.waiting.includes(id)) return;
    if (id === this.running) {
      this.again.add(id);
      return;
    }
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

  /**
   * Queues the items that failed or wait for a sign-in. When only later items did, the first is left
   * as it is; when none did, the first item is captured again.
   */
  private async requeue(id: number): Promise<void> {
    const stuck = (part: { capture: CaptureState }) => ['failed', 'signin_needed', 'capturing'].includes(part.capture.state);
    try {
      await updateRef(id, ({ fm }) => {
        const queued = (): CaptureState => ({ state: 'queued', updated: new Date().toISOString() });
        const items = fm.items ?? [];
        if (stuck(fm) || !items.some(stuck)) {
          fm.capture = queued();
          if (fm.status === 'capture_failed') fm.status = 'pending';
        }
        for (const item of items) if (stuck(item)) item.capture = queued();
      });
      this.emit('changed', id);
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
      if (this.again.delete(id)) this.push(id);
    }
  }
}

/** The queue the server shares; tests make their own. */
export const captureQueue = new CaptureQueue();

/** Enqueues every ref with an item left in `queued` or `capturing`, such as after the server was stopped mid-capture. */
export async function resumeUnfinished(queue: CaptureQueue): Promise<void> {
  const { refs } = await listRefs();
  for (const { fm } of refs) {
    if ([fm, ...(fm.items ?? [])].some(part => WAITING.has(part.capture.state))) queue.enqueue(fm.id);
  }
}

/** Copies `file` into the ref's `source/`, names it in `source.file_name`, and queues the ref for capture again. */
export async function attachFileToRef(id: number, file: string, queue: CaptureQueue = captureQueue): Promise<void> {
  const fileName = path.basename(file);
  await updateRef(id, async ref => {
    const sourceDir = refFiles(ref).source;
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.copyFile(file, path.join(sourceDir, fileName));
    ref.fm.source.file_name = fileName;
    ref.fm.status = 'pending';
    ref.fm.capture = { state: 'queued', updated: new Date().toISOString() };
  });
  queue.emit('changed', id);
  queue.enqueue(id);
}
