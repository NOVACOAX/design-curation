import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { closeIndex, searchRefs } from '../../src/core/searchIndex.ts';
import { addRefItem, createRef, readRef, removeRefItem, writeRef } from '../../src/core/refStore.ts';
import type { Ref } from '../../src/core/refStore.ts';
import type { Category } from '../../src/core/categories.ts';
import type { Source } from '../../src/core/schema.ts';
import { CAPTURE_TIMEOUTS } from '../../src/core/config.ts';

const mock = vi.hoisted(() => ({
  captureWebsite: vi.fn(),
  captureSocial: vi.fn(),
  captureWhatships: vi.fn(),
  downloadVideo: vi.fn(),
}));

vi.mock('../../src/capture/website.ts', () => ({ captureWebsite: mock.captureWebsite }));
vi.mock('../../src/capture/social.ts', () => ({ captureSocial: mock.captureSocial }));
vi.mock('../../src/capture/whatships.ts', () => ({ captureWhatships: mock.captureWhatships }));
vi.mock('../../src/capture/video.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/capture/video.ts')>()),
  downloadVideo: mock.downloadVideo,
}));

const { CaptureQueue, attachFileToRef, resumeUnfinished, runCapture } = await import('../../src/capture/pipeline.ts');
const { CaptureError } = await import('../../src/capture/video.ts');
const { ProfileBusyError, signInEvents } = await import('../../src/capture/browser.ts');

const run = promisify(execFile);

let lib: string;
let fixtures: string;
let png: string;
let clip: string;

beforeAll(async () => {
  fixtures = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-pipeline-fixtures-'));
  png = path.join(fixtures, 'shot.png');
  clip = path.join(fixtures, 'clip.mp4');
  await sharp({ create: { width: 800, height: 600, channels: 3, background: '#C2512E' } }).png().toFile(png);
  await run('ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x180:rate=25',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', clip,
  ]);
}, 60_000);

afterAll(async () => {
  await fs.rm(fixtures, { recursive: true, force: true });
});

beforeEach(async () => {
  lib = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-pipeline-'));
  process.env.DC_LIBRARY_DIR = lib;
  for (const fn of Object.values(mock)) fn.mockReset();
});

afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(lib, { recursive: true, force: true });
});

const exists = (file: string) => fs.access(file).then(() => true, () => false);

async function uploadRef(category: Category, fixture: string, extra: Partial<Source> = {}): Promise<Ref> {
  const fileName = path.basename(fixture);
  const ref = await createRef({
    category,
    source: { kind: 'upload', platform: 'upload', file_name: fileName, ...extra },
  });
  await fs.copyFile(fixture, path.join(ref.dir, 'source', fileName));
  return ref;
}

const linkRef = (url: string, category: Category = 'web', title?: string) =>
  createRef({ category, title, source: { kind: 'link', platform: 'website', url } });

describe('uploads (real media, real thumbnails)', () => {
  test('uploaded image → done with thumb, and the search index sees the thumb', async () => {
    const ref = await uploadRef('photography', png);
    await runCapture(ref.fm.id);

    expect(await exists(path.join(ref.dir, 'thumb.webp'))).toBe(true);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.capture.error).toBeUndefined();
    expect(saved.fm.status).toBe('pending');
    // The index computes `thumb` when the ref is written, so the thumbnail must exist before the final write.
    expect(searchRefs({})[0]!.thumb).toBe(`refs/${path.basename(ref.dir)}/thumb.webp`);
  });

  test('uploaded motion video gets dense frames', async () => {
    const ref = await uploadRef('motion', clip);
    await runCapture(ref.fm.id);

    const manifest = JSON.parse(await fs.readFile(path.join(ref.dir, 'frames', 'frames.json'), 'utf8'));
    expect(manifest.sparse.length).toBeGreaterThan(0);
    expect(manifest.dense.length).toBeGreaterThan(0);
    expect(await exists(path.join(ref.dir, 'thumb.webp'))).toBe(true);
    expect((await readRef(ref.fm.id)).fm.capture.state).toBe('done');
    expect(searchRefs({})[0]!.thumb).toBeTruthy();
  }, 30_000);

  test('a video has its sound measured, in video categories only', async () => {
    const withSound = path.join(fixtures, 'tone.mp4');
    await run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-i', clip, '-f', 'lavfi', '-i', 'sine=duration=3', '-c:v', 'copy', '-shortest', withSound]);
    const motion = await uploadRef('motion', withSound);
    await runCapture(motion.fm.id);
    const report = JSON.parse(await fs.readFile(path.join(motion.dir, 'sound', 'sound.json'), 'utf8'));
    expect(report).toMatchObject({ audible: true });
    expect(report.loudness.integrated_lufs).toBeLessThan(0);
    expect((await readRef(motion.fm.id)).fm.capture.state).toBe('done');

    const photo = await uploadRef('photography', withSound);
    await runCapture(photo.fm.id);
    expect(await exists(path.join(photo.dir, 'sound'))).toBe(false);
  }, 30_000);

  test('a video in another category gets sparse frames only, and the range is passed on', async () => {
    const ref = await uploadRef('photography', clip);
    await runCapture(ref.fm.id);
    const manifest = JSON.parse(await fs.readFile(path.join(ref.dir, 'frames', 'frames.json'), 'utf8'));
    expect(manifest.dense).toBeUndefined();

    const ranged = await uploadRef('videography', clip, { range: { start: 1, end: 2 } });
    await runCapture(ranged.fm.id);
    const rangedManifest = JSON.parse(await fs.readFile(path.join(ranged.dir, 'frames', 'frames.json'), 'utf8'));
    expect(rangedManifest.dense_range).toEqual({ start: 1, end: 2 });
  }, 30_000);

  test('an upload whose file is missing fails with a readable error', async () => {
    const ref = await createRef({
      category: 'graphic',
      source: { kind: 'upload', platform: 'upload', file_name: 'gone.png' },
    });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('failed');
    expect(saved.fm.capture.error).toMatch(/gone\.png/);
    expect(saved.fm.status).toBe('capture_failed');
  });

  test('a file that is neither image nor video fails', async () => {
    const text = path.join(fixtures, 'notes.txt');
    await fs.writeFile(text, 'hello');
    const ref = await uploadRef('graphic', text);
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('failed');
    expect(saved.fm.status).toBe('capture_failed');
  });
});

describe('link strategies (mocked)', () => {
  test('website → done, thumb from desktop.png, Untitled replaced by the page title', async () => {
    mock.captureWebsite.mockImplementation(async (_url: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      await fs.writeFile(path.join(refDir, 'capture', 'page.md'), '# Stillpage — quiet pages\n\nSource: https://stillpage.test/\n');
      return { signinNeeded: false };
    });
    const ref = await linkRef('https://stillpage.test/');
    await runCapture(ref.fm.id);

    expect(mock.captureWebsite).toHaveBeenCalledWith('https://stillpage.test/', ref.dir);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.title).toBe('Stillpage — quiet pages');
    expect(saved.fm.capture.state).toBe('done');
    // The folder follows the captured title, captures and all.
    expect(saved.fm.slug).toBe('stillpage-quiet-pages');
    expect(path.basename(saved.dir)).toBe('0001-stillpage-quiet-pages');
    expect(await exists(ref.dir)).toBe(false);
    expect(await exists(path.join(saved.dir, 'thumb.webp'))).toBe(true);
    expect(await exists(path.join(saved.dir, 'capture', 'desktop.png'))).toBe(true);
    expect(searchRefs({}).find(card => card.id === saved.fm.id)?.slug).toBe('stillpage-quiet-pages');
  });

  test('two untitled links with the same page title get different slugs', async () => {
    mock.captureWebsite.mockImplementation(async (_url: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      await fs.writeFile(path.join(refDir, 'capture', 'page.md'), '# Example Domain\n');
      return { signinNeeded: false };
    });
    const first = await linkRef('https://a.test/');
    const second = await linkRef('https://b.test/');
    await runCapture(first.fm.id);
    await runCapture(second.fm.id);
    expect((await readRef(first.fm.id)).fm.slug).toBe('example-domain');
    expect((await readRef(second.fm.id)).fm.slug).toBe('example-domain-2');
  });

  test('Untitled is replaced by the captured title, but a set or locked title is kept', async () => {
    const withPage = (title: string) => async (_url: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      await fs.writeFile(path.join(refDir, 'capture', 'page.md'), `# ${title}\n`);
      return { signinNeeded: false };
    };
    mock.captureWebsite.mockImplementation(withPage('Captured title'));

    const named = await linkRef('https://a.test/', 'web', 'My own name');
    await runCapture(named.fm.id);
    expect((await readRef(named.fm.id)).fm.title).toBe('My own name');
    expect((await readRef(named.fm.id)).fm.slug).toBe('my-own-name');

    const locked = await linkRef('https://b.test/');
    const lockedRef = await readRef(locked.fm.id);
    lockedRef.fm.locked_fields = ['title'];
    await writeRef(lockedRef);
    await runCapture(locked.fm.id);
    expect((await readRef(locked.fm.id)).fm.title).toBe('Untitled');
    expect((await readRef(locked.fm.id)).dir).toBe(locked.dir);

    const plain = await linkRef('https://c.test/');
    await runCapture(plain.fm.id);
    expect((await readRef(plain.fm.id)).fm.title).toBe('Captured title');
  });

  test('a page title that is only the URL does not replace Untitled', async () => {
    mock.captureWebsite.mockImplementation(async (url: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      await fs.writeFile(path.join(refDir, 'capture', 'page.md'), `# ${url}\n`);
      return { signinNeeded: false };
    });
    const ref = await linkRef('https://untitled.test/');
    await runCapture(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.title).toBe('Untitled');
  });

  test('video: yt-dlp download, frames, thumb, and the yt-dlp title and author', async () => {
    mock.downloadVideo.mockImplementation(async (_url: string, refDir: string) => {
      const file = path.join(refDir, 'source', 'video.mp4');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.copyFile(clip, file);
      return { file, info: { title: 'A launch film', uploader: 'Studio Q' } };
    });
    const ref = await createRef({
      category: 'videography',
      source: { kind: 'link', platform: 'youtube', url: 'https://youtu.be/abc', range: { start: 1, end: 2 } },
    });
    await runCapture(ref.fm.id);

    // The whole video is downloaded; only extractFrames applies the range.
    expect(mock.downloadVideo.mock.calls[0]).toEqual(['https://youtu.be/abc', ref.dir]);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.title).toBe('A launch film');
    expect(saved.fm.source.author).toBe('Studio Q');
    expect(saved.fm.capture.state).toBe('done');
    expect(path.basename(saved.dir)).toBe('0001-a-launch-film');
    const manifest = JSON.parse(await fs.readFile(path.join(saved.dir, 'frames', 'frames.json'), 'utf8'));
    expect(manifest.dense_range).toEqual({ start: 1, end: 2 });
    expect(manifest.duration).toBeGreaterThan(2.5); // sparse frames still cover the whole 3 s video
    expect(await exists(path.join(saved.dir, 'thumb.webp'))).toBe(true);
  }, 30_000);

  test('whatships: the video file is framed and its title fills Untitled', async () => {
    mock.captureWhatships.mockImplementation(async (target: { dir: string }) => {
      const file = path.join(target.dir, 'source', 'video.mp4');
      await fs.copyFile(clip, file);
      return {
        videoFile: file,
        meta: { title: 'Figma — 3D Transforms', tags: [], author: '@figma', original_post: 'https://x.com/figma/status/1' },
      };
    });
    const ref = await createRef({
      category: 'motion',
      source: { kind: 'link', platform: 'whatships', url: 'https://whatships.com/videos/figma-3d-transforms/' },
    });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.title).toBe('Figma — 3D Transforms');
    expect(saved.fm.slug).toBe('figma-3d-transforms');
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.source.author).toBe('@figma');
    expect(saved.fm.source.original_post).toBe('https://x.com/figma/status/1');
    const manifest = JSON.parse(await fs.readFile(path.join(saved.dir, 'frames', 'frames.json'), 'utf8'));
    expect(manifest.dense.length).toBeGreaterThan(0);
  }, 30_000);

  test('social video: the yt-dlp title and uploader fill Untitled and the author, unless locked', async () => {
    mock.captureSocial.mockImplementation(async (target: { dir: string }) => {
      const file = path.join(target.dir, 'source', 'video.mp4');
      await fs.copyFile(clip, file);
      return { signinNeeded: false, videoFile: file, imageFiles: [], title: 'A reel about type', uploader: '@studio' };
    });
    const source = { kind: 'link', platform: 'instagram', url: 'https://www.instagram.com/reel/abc/' } as const;
    const ref = await createRef({ category: 'videography', source });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.title).toBe('A reel about type');
    expect(saved.fm.source.author).toBe('@studio');
    expect(saved.fm.capture.state).toBe('done');

    const locked = await createRef({ category: 'videography', source: { ...source, author: '@kept' } });
    const lockedRef = await readRef(locked.fm.id);
    lockedRef.fm.locked_fields = ['title'];
    await writeRef(lockedRef);
    await runCapture(locked.fm.id);
    const after = await readRef(locked.fm.id);
    expect(after.fm.title).toBe('Untitled');
    expect(after.fm.source.author).toBe('@kept');
  }, 30_000);

  test('whatships and social capture into the folder of the item they are given', async () => {
    const seen: { url: string; dir: string }[] = [];
    mock.captureSocial.mockImplementation(async (target: { url: string; dir: string }) => {
      seen.push(target);
      return { signinNeeded: true, imageFiles: [] };
    });
    const url = 'https://www.pinterest.com/pin/9/';
    const social = await createRef({ category: 'graphic', source: { kind: 'link', platform: 'pinterest', url } });
    await runCapture(social.fm.id);
    expect(seen).toEqual([{ url, dir: social.dir }]);
  });

  test('social with images only: the first saved image becomes the thumb', async () => {
    mock.captureSocial.mockImplementation(async (target: { dir: string }) => {
      const file = path.join(target.dir, 'source', 'image-01.png');
      await fs.copyFile(png, file);
      return { signinNeeded: false, imageFiles: [file] };
    });
    const ref = await createRef({
      category: 'graphic',
      source: { kind: 'link', platform: 'pinterest', url: 'https://www.pinterest.com/pin/1/' },
    });
    await runCapture(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.capture.state).toBe('done');
    expect(await exists(path.join(ref.dir, 'thumb.webp'))).toBe(true);
  });

  test('signin from social → signin_needed, status stays pending', async () => {
    mock.captureSocial.mockResolvedValue({ signinNeeded: true, imageFiles: [] });
    const ref = await createRef({
      category: 'photography',
      source: { kind: 'link', platform: 'instagram', url: 'https://www.instagram.com/p/abc/' },
    });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('signin_needed');
    expect(saved.fm.status).toBe('pending');
    expect(await exists(path.join(ref.dir, 'thumb.webp'))).toBe(false);
  });

  test('a yt-dlp login wall on a video link is signin_needed too', async () => {
    mock.downloadVideo.mockRejectedValue(new CaptureError('signin', 'Sign in to confirm you are not a bot'));
    const ref = await createRef({
      category: 'videography',
      source: { kind: 'link', platform: 'youtube', url: 'https://youtu.be/abc' },
    });
    await runCapture(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.capture.state).toBe('signin_needed');
  });

  test('unavailable → capture_failed with the error message', async () => {
    mock.downloadVideo.mockRejectedValue(new CaptureError('unavailable', 'Video unavailable'));
    const ref = await createRef({
      category: 'videography',
      source: { kind: 'link', platform: 'youtube', url: 'https://youtu.be/gone' },
    });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('failed');
    expect(saved.fm.capture.error).toBe('Video unavailable');
    expect(saved.fm.status).toBe('capture_failed');
  });

  test('an unexpected crash in a strategy is a failure, not an escape', async () => {
    mock.captureWebsite.mockRejectedValue(new Error('browser exploded'));
    const ref = await linkRef('https://boom.test/');
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture).toMatchObject({ state: 'failed', error: 'browser exploded' });
  });

  test('edits made to the ref while it was capturing survive the final write', async () => {
    mock.captureWebsite.mockImplementation(async (_url: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      const fresh = await readRef(1);
      fresh.fm.tags = ['edited-by-user'];
      await writeRef(fresh);
      return { signinNeeded: false };
    });
    const ref = await linkRef('https://edit.test/');
    await runCapture(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.tags).toEqual(['edited-by-user']);
  });

  test('a ref that is neither an upload nor a link with a URL fails clearly', async () => {
    const ref = await createRef({ category: 'web', source: { kind: 'upload', platform: 'upload' } });
    await runCapture(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('failed');
    expect(saved.fm.capture.error).toMatch(/neither an uploaded file nor a link/);
  });
});

describe('timeouts', () => {
  const saved = { ...CAPTURE_TIMEOUTS };
  afterEach(() => {
    Object.assign(CAPTURE_TIMEOUTS, saved);
  });

  test('the overall guard is 20 minutes by default', () => {
    expect(saved.captureMs).toBe(20 * 60_000);
  });

  test('a hung capture goes to failed with "Capture timed out"', async () => {
    CAPTURE_TIMEOUTS.captureMs = 80;
    mock.captureWebsite.mockReturnValue(new Promise(() => undefined));
    const ref = await linkRef('https://hang.test/');
    await runCapture(ref.fm.id);
    const result = await readRef(ref.fm.id);
    expect(result.fm.capture).toMatchObject({ state: 'failed', error: 'Capture timed out' });
    expect(result.fm.status).toBe('capture_failed');
  });

  test('a hung capture does not block the next ref in the queue', async () => {
    CAPTURE_TIMEOUTS.captureMs = 80;
    mock.captureWebsite.mockImplementation((url: string) =>
      url.includes('hang') ? new Promise(() => undefined) : Promise.resolve({ signinNeeded: true }));
    const hung = await linkRef('https://hang.test/');
    const next = await linkRef('https://next.test/');
    const queue = new CaptureQueue();
    queue.enqueue(hung.fm.id);
    queue.enqueue(next.fm.id);
    await queue.whenIdle();
    expect((await readRef(hung.fm.id)).fm.capture.state).toBe('failed');
    expect((await readRef(next.fm.id)).fm.capture.state).toBe('signin_needed');
  });
});

describe('sign-in window sharing the browser profile', () => {
  test('a rejected capture stays queued, and is retried when the sign-in window closes', async () => {
    mock.captureWebsite
      .mockRejectedValueOnce(new ProfileBusyError())
      .mockImplementation(async (_url: string, refDir: string) => {
        await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
        await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
        return { signinNeeded: false };
      });
    const ref = await linkRef('https://busy.test/');
    const queue = new CaptureQueue();
    queue.enqueue(ref.fm.id);
    await queue.whenIdle();

    expect(mock.captureWebsite).toHaveBeenCalledTimes(1);
    let saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('queued');
    expect(saved.fm.capture.error).toBeUndefined();
    expect(saved.fm.status).toBe('pending');

    signInEvents.emit('closed'); // the user closes the sign-in window
    await queue.whenIdle();
    expect(mock.captureWebsite).toHaveBeenCalledTimes(2);
    saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('done');
  });

  test('runCapture tells onBusy and leaves the ref queued', async () => {
    mock.captureWebsite.mockRejectedValue(new ProfileBusyError());
    const ref = await linkRef('https://busy2.test/');
    const onBusy = vi.fn();
    await runCapture(ref.fm.id, { onBusy });
    expect(onBusy).toHaveBeenCalledWith(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.capture.state).toBe('queued');
  });
});

describe('CaptureQueue', () => {
  test('runs one capture at a time and emits changed after every state write', async () => {
    let active = 0;
    let peak = 0;
    mock.captureWebsite.mockImplementation(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--;
      return { signinNeeded: true };
    });
    const a = await linkRef('https://one.test/');
    const b = await linkRef('https://two.test/');
    const queue = new CaptureQueue();
    const changes: { id: number; state: string }[] = [];
    queue.on('changed', async (id: number) => {
      changes.push({ id, state: (await readRef(id)).fm.capture.state });
    });
    queue.enqueue(a.fm.id);
    queue.enqueue(b.fm.id);
    queue.enqueue(b.fm.id); // already waiting: no second run
    await queue.whenIdle();
    await vi.waitFor(() => expect(changes).toHaveLength(4));

    expect(peak).toBe(1);
    expect(mock.captureWebsite).toHaveBeenCalledTimes(2);
    expect(changes.filter(c => c.id === a.fm.id).map(c => c.state)).toEqual(['capturing', 'signin_needed']);
    expect(changes.filter(c => c.id === b.fm.id).map(c => c.state)).toEqual(['capturing', 'signin_needed']);
  });

  test('retry puts a failed ref back in line and it ends up done', async () => {
    mock.captureWebsite.mockRejectedValueOnce(new Error('flaky')).mockImplementation(async (_u: string, refDir: string) => {
      await fs.mkdir(path.join(refDir, 'capture'), { recursive: true });
      await fs.copyFile(png, path.join(refDir, 'capture', 'desktop.png'));
      return { signinNeeded: false };
    });
    const ref = await linkRef('https://flaky.test/');
    const queue = new CaptureQueue();
    const changed = vi.fn();
    queue.on('changed', changed);
    queue.enqueue(ref.fm.id);
    await queue.whenIdle();
    expect((await readRef(ref.fm.id)).fm.status).toBe('capture_failed');

    changed.mockClear();
    queue.retry(ref.fm.id);
    // The requeue write happens first, then the capture runs; wait for the end result.
    await vi.waitFor(async () => expect((await readRef(ref.fm.id)).fm.capture.state).toBe('done'));
    await queue.whenIdle();
    expect(changed).toHaveBeenCalledWith(ref.fm.id);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.status).toBe('pending');
    expect(saved.fm.capture.error).toBeUndefined();
  });

  test('retry and enqueue leave a running or waiting ref alone', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    mock.captureWebsite.mockImplementation(async () => {
      await gate;
      return { signinNeeded: true };
    });
    const a = await linkRef('https://run.test/');
    const b = await linkRef('https://wait.test/');
    const queue = new CaptureQueue();
    const states: Record<number, string[]> = { [a.fm.id]: [], [b.fm.id]: [] };
    const writes: Promise<void>[] = [];
    queue.on('changed', (id: number) => {
      writes.push(readRef(id).then(r => { states[id]!.push(r.fm.capture.state); }));
    });
    queue.enqueue(a.fm.id);
    queue.enqueue(b.fm.id);
    await vi.waitFor(() => expect(queue.running).toBe(a.fm.id));

    queue.retry(a.fm.id); // running: must not be put back to queued
    queue.enqueue(a.fm.id);
    queue.retry(b.fm.id); // waiting: no extra write, no second run
    await new Promise(resolve => setTimeout(resolve, 50));
    expect((await readRef(a.fm.id)).fm.capture.state).toBe('capturing');
    expect(queue.waiting).toEqual([b.fm.id]);

    release();
    await queue.whenIdle();
    await Promise.all(writes);
    expect(mock.captureWebsite).toHaveBeenCalledTimes(2);
    expect(states[a.fm.id]).toEqual(['capturing', 'signin_needed']);
    expect(states[b.fm.id]).toEqual(['capturing', 'signin_needed']);
  });

  test('a ref that cannot be read does not stop the queue', async () => {
    mock.captureWebsite.mockResolvedValue({ signinNeeded: true });
    const ok = await linkRef('https://ok.test/');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const queue = new CaptureQueue();
    queue.enqueue(999);
    queue.enqueue(ok.fm.id);
    await queue.whenIdle();
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
    expect((await readRef(ok.fm.id)).fm.capture.state).toBe('signin_needed');
  });

  test('resumeUnfinished enqueues refs left queued or capturing, and nothing else', async () => {
    mock.captureWebsite.mockResolvedValue({ signinNeeded: true });
    const states = ['queued', 'capturing', 'done', 'failed', 'signin_needed'] as const;
    const ids: number[] = [];
    for (const [i, state] of states.entries()) {
      const ref = await linkRef(`https://resume${i}.test/`);
      ref.fm.capture = { state, updated: new Date().toISOString() };
      await writeRef(ref);
      ids.push(ref.fm.id);
    }
    const queue = new CaptureQueue();
    await resumeUnfinished(queue);
    await queue.whenIdle();
    expect(mock.captureWebsite).toHaveBeenCalledTimes(2);
    expect(mock.captureWebsite.mock.calls.map(c => c[0]).sort()).toEqual(['https://resume0.test/', 'https://resume1.test/']);
    expect((await readRef(ids[0]!)).fm.capture.state).toBe('signin_needed');
    expect((await readRef(ids[2]!)).fm.capture.state).toBe('done');
  });
});

describe('attachFileToRef', () => {
  test('attachFileToRef rescues a failed ref', async () => {
    mock.downloadVideo.mockRejectedValue(new CaptureError('unavailable', 'Video unavailable'));
    const ref = await createRef({
      category: 'photography',
      source: { kind: 'link', platform: 'youtube', url: 'https://youtu.be/gone' },
    });
    const queue = new CaptureQueue();
    queue.enqueue(ref.fm.id);
    await queue.whenIdle();
    expect((await readRef(ref.fm.id)).fm.status).toBe('capture_failed');

    const changed = vi.fn();
    queue.on('changed', changed);
    await attachFileToRef(ref.fm.id, png, queue);
    const attached = await readRef(ref.fm.id);
    expect(attached.fm.source.file_name).toBe('shot.png');
    expect(attached.fm.status).toBe('pending');
    expect(attached.fm.capture.state).toBe('queued');
    expect(changed).toHaveBeenCalledWith(ref.fm.id);
    expect(await exists(path.join(ref.dir, 'source', 'shot.png'))).toBe(true);

    await queue.whenIdle();
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.capture.error).toBeUndefined();
    expect(saved.fm.status).toBe('pending');
    expect(saved.fm.source.url).toBe('https://youtu.be/gone'); // the link is kept
    expect(await exists(path.join(ref.dir, 'thumb.webp'))).toBe(true);
    expect(mock.downloadVideo).toHaveBeenCalledTimes(1); // the attached file was used, not the link
  });
});

describe('refs holding several items', () => {
  const desktopShot = async (_url: string, dir: string) => {
    await fs.mkdir(path.join(dir, 'capture'), { recursive: true });
    await fs.copyFile(png, path.join(dir, 'capture', 'desktop.png'));
    await fs.writeFile(path.join(dir, 'capture', 'page.md'), `# Page at ${_url}\n`);
    return { signinNeeded: false };
  };
  const page = (url: string) => ({ source: { kind: 'link', platform: 'website', url } as const });

  test('each item is captured into its own folder, and a page title names the item, not the ref', async () => {
    mock.captureWebsite.mockImplementation(desktopShot);
    const ref = await linkRef('https://site.test/', 'web', 'My site');
    await addRefItem(ref.fm.id, page('https://site.test/pricing'));
    await runCapture(ref.fm.id);

    expect(mock.captureWebsite.mock.calls.map(([url, dir]) => [url, dir])).toEqual([
      ['https://site.test/', ref.dir],
      ['https://site.test/pricing', path.join(ref.dir, 'items', '2')],
    ]);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.title).toBe('My site');
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.items![0]!.capture.state).toBe('done');
    expect(saved.fm.items![0]!.title).toBe('Page at https://site.test/pricing');
    expect(await exists(path.join(ref.dir, 'items', '2', 'thumb.webp'))).toBe(true);
  });

  test('an item added to a captured ref is captured alone; one that fails leaves the ref usable', async () => {
    mock.captureWebsite.mockImplementation(desktopShot);
    const ref = await linkRef('https://site.test/');
    await runCapture(ref.fm.id);
    mock.captureWebsite.mockReset();
    mock.captureWebsite.mockRejectedValue(new Error('page gone'));
    await addRefItem(ref.fm.id, page('https://site.test/gone'));
    await runCapture(ref.fm.id);

    expect(mock.captureWebsite).toHaveBeenCalledTimes(1);
    const saved = await readRef(ref.fm.id);
    expect(saved.fm.capture.state).toBe('done');
    expect(saved.fm.status).toBe('pending');
    expect(saved.fm.items![0]!.capture).toMatchObject({ state: 'failed', error: 'page gone' });
    expect(searchRefs({})[0]!.capture_state).toBe('failed');
  });

  test('an item removed while it waits is skipped', async () => {
    mock.captureWebsite.mockImplementation(desktopShot);
    const ref = await linkRef('https://site.test/');
    await addRefItem(ref.fm.id, page('https://site.test/a'));
    await removeRefItem(ref.fm.id, 2);
    await runCapture(ref.fm.id);
    expect(mock.captureWebsite).toHaveBeenCalledTimes(1);
  });

  test('an item added while its ref is capturing is captured in a second round', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    mock.captureWebsite.mockImplementationOnce(async (url: string, dir: string) => {
      await gate;
      return desktopShot(url, dir);
    }).mockImplementation(desktopShot);
    const ref = await linkRef('https://site.test/');
    const queue = new CaptureQueue();
    queue.enqueue(ref.fm.id);
    await vi.waitFor(() => expect(mock.captureWebsite).toHaveBeenCalledTimes(1));
    await addRefItem(ref.fm.id, page('https://site.test/late'));
    queue.enqueue(ref.fm.id);
    release();
    await queue.whenIdle();

    expect(mock.captureWebsite.mock.calls.map(([url]) => url)).toEqual(['https://site.test/', 'https://site.test/late']);
    expect((await readRef(ref.fm.id)).fm.items![0]!.capture.state).toBe('done');
  });

  test('retry captures only the failed items when the first one is done', async () => {
    mock.captureWebsite.mockImplementation(async (url: string, dir: string) => {
      if (url.endsWith('/flaky')) throw new Error('flaky');
      return desktopShot(url, dir);
    });
    const ref = await linkRef('https://site.test/');
    await addRefItem(ref.fm.id, page('https://site.test/flaky'));
    await addRefItem(ref.fm.id, page('https://site.test/fine'));
    await runCapture(ref.fm.id);
    expect((await readRef(ref.fm.id)).fm.items!.map(i => i.capture.state)).toEqual(['failed', 'done']);

    mock.captureWebsite.mockClear();
    mock.captureWebsite.mockImplementation(desktopShot);
    const queue = new CaptureQueue();
    queue.retry(ref.fm.id);
    await vi.waitFor(async () => {
      expect((await readRef(ref.fm.id)).fm.items!.map(i => i.capture.state)).toEqual(['done', 'done']);
    });
    await queue.whenIdle();

    expect(mock.captureWebsite.mock.calls.map(([url]) => url)).toEqual(['https://site.test/flaky']);
    expect((await readRef(ref.fm.id)).fm.capture.state).toBe('done');
  });

  test('resumeUnfinished picks up a ref whose only unfinished part is an item', async () => {
    mock.captureWebsite.mockImplementation(desktopShot);
    const ref = await linkRef('https://site.test/');
    await runCapture(ref.fm.id);
    await addRefItem(ref.fm.id, page('https://site.test/next'));
    const queue = new CaptureQueue();
    await resumeUnfinished(queue);
    await queue.whenIdle();
    expect((await readRef(ref.fm.id)).fm.items![0]!.capture.state).toBe('done');
  });

  test('an uploaded video added as an item gets its frames in its own folder', async () => {
    const ref = await uploadRef('videography', png);
    await addRefItem(
      ref.fm.id,
      { source: { kind: 'upload', platform: 'upload', file_name: 'clip.mp4' } },
      dir => fs.copyFile(clip, path.join(dir, 'clip.mp4')),
    );
    await runCapture(ref.fm.id);
    const manifest = JSON.parse(await fs.readFile(path.join(ref.dir, 'items', '2', 'frames', 'frames.json'), 'utf8'));
    expect(manifest.sparse[0].file).toMatch(/^frames\//);
    expect(await exists(path.join(ref.dir, 'items', '2', manifest.sparse[0].file))).toBe(true);
    expect(await exists(path.join(ref.dir, 'frames', 'frames.json'))).toBe(false);
  }, 30_000);
});
