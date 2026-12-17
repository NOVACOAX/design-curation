import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  addCuts,
  extractFrames,
  makeThumb,
  heicCommand,
  normalizeUpload,
  probe,
  sha256File,
  sliceTall,
  toModelJpeg,
} from '../../src/capture/media.ts';

const run = promisify(execFile);
const SLOW = 60_000;

let work: string;
let video150: string;
let video20: string;
let audioOnly: string;

async function makeVideo(file: string, seconds: number, rate: number): Promise<void> {
  await run('ffmpeg', [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=320x180:rate=${rate}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', file,
  ]);
}

async function freshDir(name: string): Promise<string> {
  const dir = path.join(work, name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-media-'));
  video150 = path.join(work, 'v150.mp4');
  video20 = path.join(work, 'v20.mp4');
  audioOnly = path.join(work, 'tone.wav');
  await Promise.all([
    makeVideo(video150, 150, 10),
    makeVideo(video20, 20, 25),
    run('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'sine=duration=2', audioOnly,
    ]),
  ]);
}, SLOW);

afterAll(async () => {
  await fs.rm(work, { recursive: true, force: true });
});

describe('probe', () => {
  test('reads duration, fps and size from a video', async () => {
    const p = await probe(video20);
    expect(p.hasVideo).toBe(true);
    expect(p.duration).toBeCloseTo(20, 0);
    expect(p.fps).toBeCloseTo(25, 1);
    expect(p.width).toBe(320);
    expect(p.height).toBe(180);
  });

  test('reports hasVideo false for audio-only files', async () => {
    const p = await probe(audioOnly);
    expect(p.hasVideo).toBe(false);
    expect(p.duration).toBeGreaterThan(1);
  });

  test('throws a clear error for a missing file', async () => {
    await expect(probe(path.join(work, 'nope.mp4'))).rejects.toThrow(/ffprobe/);
  });
});

describe('extractFrames', () => {
  test('sparse frames are capped at 24 and are in time order', async () => {
    const dir = await freshDir('sparse');
    const m = await extractFrames(video150, dir, { dense: false });
    expect(m.sparse.length).toBeGreaterThan(0);
    expect(m.sparse.length).toBeLessThanOrEqual(24);
    const ts = m.sparse.map(f => f.t);
    expect([...ts].sort((a, b) => a - b)).toEqual(ts);
    for (let i = 1; i < ts.length; i++) expect(ts[i]! - ts[i - 1]!).toBeGreaterThanOrEqual(0.5);
    expect(m.sparse[0]!.file).toBe('frames/sparse_001.jpg');
    for (const f of m.sparse) await fs.access(path.join(dir, f.file));
    expect(m.dense).toBeUndefined();
    expect(m.dense_range).toBeUndefined();
    // sheets are built from sparse frames when not dense
    expect(m.sheets.length).toBe(Math.ceil(m.sparse.length / 16));
    expect(m.sheets[0]!.cells).toEqual(m.sparse.slice(0, 16).map(f => f.t));
  }, SLOW);

  test('long video without range gets dense frames for the first 90s only', async () => {
    const dir = await freshDir('dense');
    const m = await extractFrames(video150, dir, { dense: true });
    expect(m.dense_range).toEqual({ start: 0, end: 90 });
    expect(m.dense!.length).toBe(180);
    expect(m.dense![0]).toEqual({ file: 'frames/dense_0001.jpg', t: 0 });
    expect(m.dense![179]!.t).toBe(89.5);
    await fs.access(path.join(dir, 'frames/dense_0180.jpg'));
    const onDisk = (await fs.readdir(path.join(dir, 'frames'))).filter(f => f.startsWith('dense_'));
    expect(onDisk.length).toBe(180);
  }, SLOW);

  test('range is clipped to 90s', async () => {
    const dir = await freshDir('range');
    const m = await extractFrames(video150, dir, { dense: true, range: { start: 10, end: 200 } });
    expect(m.dense_range).toEqual({ start: 10, end: 100 });
    expect(m.dense!.length).toBe(180);
    expect(m.dense![0]!.t).toBe(10);
    expect(m.dense![1]!.t).toBe(10.5);
  }, SLOW);

  test('range past the end of the video is clipped to the duration', async () => {
    const dir = await freshDir('range-end');
    const m = await extractFrames(video20, dir, { dense: true, range: { start: 15, end: 60 } });
    expect(m.dense_range!.start).toBe(15);
    expect(m.dense_range!.end).toBeCloseTo(20, 0);
    expect(m.dense!.length).toBe(Math.floor((m.dense_range!.end - 15) * 2));
  }, SLOW);

  test('contact sheets hold 16 cells with timestamps', async () => {
    const dir = await freshDir('sheets');
    const m = await extractFrames(video20, dir, { dense: true });
    // 20s at 2fps = 40 dense frames -> sheets of 16, 16, 8
    expect(m.sheets.map(s => s.cells.length)).toEqual([16, 16, 8]);
    expect(m.sheets[0]!.file).toBe('frames/contact_sheet_1.jpg');
    expect(m.sheets[2]!.file).toBe('frames/contact_sheet_3.jpg');
    expect(m.sheets[0]!.cells[1]! - m.sheets[0]!.cells[0]!).toBe(0.5);
    expect(m.sheets[1]!.cells[0]).toBe(8);
    for (const s of m.sheets) {
      const meta = await sharp(path.join(dir, s.file)).metadata();
      expect(meta.width).toBe(1280);
      expect(meta.format).toBe('jpeg');
    }
  }, SLOW);

  test('frames.json matches the returned manifest and uses refDir-relative paths', async () => {
    const dir = await freshDir('manifest');
    const m = await extractFrames(video20, dir, { dense: false });
    const onDisk = JSON.parse(await fs.readFile(path.join(dir, 'frames', 'frames.json'), 'utf8'));
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(m)));
    expect(m.duration).toBeCloseTo(20, 0);
    expect(m.fps).toBeCloseTo(25, 1);
    expect([m.width, m.height]).toEqual([320, 180]);
    for (const f of m.sparse) expect(path.isAbsolute(f.file)).toBe(false);
  }, SLOW);

  test('keeps every cut, and adds whole-runtime sheets to videos longer than the dense frames reach', async () => {
    const dir = await freshDir('cuts');
    const cutVideo = path.join(work, 'cuts.mp4');
    // Four flat colours, cut at 40, 70 and 100 s.
    const parts = [['red', 40], ['blue', 30], ['white', 30], ['green', 20]] as const;
    await run('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      ...parts.flatMap(([c, d]) => ['-f', 'lavfi', '-i', `color=${c}:size=320x180:rate=10:duration=${d}`]),
      '-filter_complex', 'concat=n=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', cutVideo,
    ]);
    const m = await extractFrames(cutVideo, dir, { dense: true });
    expect(m.cuts).toEqual([40, 70, 100]);
    // Few cuts: 24 even frames stand in for one per shot.
    expect(m.overview!.map(s => s.cells.length)).toEqual([16, 8]);
    expect(m.overview!.at(-1)!.cells.at(-1)).toBeGreaterThan(110);
    for (const s of m.overview!) await fs.access(path.join(dir, s.file));
    expect((await fs.readdir(path.join(dir, 'frames'))).filter(f => f.startsWith('overview_stage'))).toEqual([]);

    // A ref captured before cuts were kept gets them without losing its frames.
    const { cuts: _cuts, overview: _overview, ...old } = m;
    await fs.writeFile(path.join(dir, 'frames', 'frames.json'), JSON.stringify(old));
    expect(await addCuts(cutVideo, dir)).toBe(true);
    const again = JSON.parse(await fs.readFile(path.join(dir, 'frames', 'frames.json'), 'utf8'));
    expect(again).toEqual(JSON.parse(JSON.stringify(m)));
    expect(await addCuts(cutVideo, dir)).toBe(false);
    expect(await addCuts(cutVideo, await freshDir('no-frames'))).toBe(false);

    const short = await extractFrames(video20, await freshDir('no-overview'), { dense: true });
    expect(short.overview).toBeUndefined();
  }, SLOW);

  test('re-running replaces stale frames', async () => {
    const dir = await freshDir('rerun');
    await extractFrames(video20, dir, { dense: true });
    await extractFrames(video20, dir, { dense: false });
    const files = await fs.readdir(path.join(dir, 'frames'));
    expect(files.some(f => f.startsWith('dense_'))).toBe(false);
    expect(files.filter(f => f.startsWith('contact_sheet_')).length).toBeLessThanOrEqual(2);
  }, SLOW);

  test('rejects a file with no video stream', async () => {
    const dir = await freshDir('novideo');
    await expect(extractFrames(audioOnly, dir, { dense: false })).rejects.toThrow(/no video/i);
  });
});

describe('image helpers', () => {
  async function png(file: string, width: number, height: number): Promise<string> {
    await sharp({ create: { width, height, channels: 3, background: '#c2512e' } }).png().toFile(file);
    return file;
  }

  test('makeThumb writes a 640px-wide webp', async () => {
    const src = await png(path.join(work, 'big.png'), 2000, 1000);
    const out = path.join(work, 'thumb.webp');
    await makeThumb(src, out);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(320);
  });

  test('toModelJpeg bounds the long edge', async () => {
    const src = await png(path.join(work, 'wide.png'), 4000, 1000);
    const buf = await toModelJpeg(src);
    const meta = await sharp(buf).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(1568);
    expect(meta.height).toBe(392);
  });

  test('toModelJpeg does not upscale small images', async () => {
    const src = await png(path.join(work, 'small.png'), 400, 300);
    const meta = await sharp(await toModelJpeg(src)).metadata();
    expect([meta.width, meta.height]).toEqual([400, 300]);
  });

  test('sliceTall returns at most 4 slices', async () => {
    const src = await png(path.join(work, 'tall.png'), 1440, 9000);
    const slices = await sliceTall(src);
    expect(slices.length).toBe(4);
    for (const s of slices) {
      const meta = await sharp(s).metadata();
      expect(meta.format).toBe('jpeg');
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1568);
    }
  });

  test('sliceTall splits by slice height and keeps the remainder', async () => {
    const src = await png(path.join(work, 'tall2.png'), 800, 3500);
    const slices = await sliceTall(src, 1600, 4);
    expect(slices.length).toBe(3);
    const last = await sharp(slices[2]!).metadata();
    expect(last.height).toBe(300);
  });

  test('sliceTall returns a single image when the page is short', async () => {
    const src = await png(path.join(work, 'short.png'), 800, 1200);
    expect((await sliceTall(src)).length).toBe(1);
  });
});

describe('normalizeUpload', () => {
  test('passes non-HEIC files through unchanged', async () => {
    const f = path.join(work, 'plain.png');
    await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toFile(f);
    expect(await normalizeUpload(f)).toBe(f);
  });

  test('remuxes a video with no duration so it has one', async () => {
    // Encoding to a pipe leaves the WebM header without a duration, like MediaRecorder output.
    const { stdout } = await run(
      'ffmpeg',
      [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=d=2:s=160x120:r=10',
        '-f', 'lavfi', '-i', 'sine=d=2',
        '-c:v', 'libvpx', '-c:a', 'libopus', '-f', 'webm', 'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 },
    );
    const rec = path.join(await freshDir('norec'), 'rec.webm');
    await fs.writeFile(rec, stdout);
    expect((await probe(rec)).duration).toBe(0);

    const out = await normalizeUpload(rec);
    expect(out).not.toBe(rec);
    expect(path.dirname(out)).toBe(path.dirname(rec));
    const info = await probe(out);
    expect(info.duration).toBeGreaterThan(1.8);
    expect(info.duration).toBeLessThan(2.2);
    const streams = await run('ffprobe', [
      '-v', 'error', '-print_format', 'json', '-show_streams', out,
    ]);
    const types = (JSON.parse(String(streams.stdout)) as { streams: { codec_type: string }[] }).streams.map(
      s => s.codec_type,
    );
    expect(types).toContain('audio');
    expect(types).toContain('video');
  }, SLOW);

  test('leaves a video with a duration alone', async () => {
    const f = path.join(await freshDir('hasdur'), 'clip.mp4');
    await makeVideo(f, 1, 10);
    expect((await probe(f)).duration).toBeGreaterThan(0);
    expect(await normalizeUpload(f)).toBe(f);
  }, SLOW);

  test.skipIf(process.platform !== 'darwin')('converts HEIC to a sibling JPEG via sips', async () => {
    const src = path.join(work, 'photo.png');
    await sharp({ create: { width: 64, height: 48, channels: 3, background: '#336699' } }).png().toFile(src);
    const heic = path.join(work, 'photo.HEIC');
    await run('sips', ['-s', 'format', 'heic', src, '--out', heic]);
    const out = await normalizeUpload(heic);
    expect(out).toBe(path.join(work, 'photo.jpg'));
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect([meta.width, meta.height]).toEqual([64, 48]);
  });
});

test('heicCommand picks sips on darwin and heif-convert elsewhere', () => {
  expect(heicCommand('/l/a.heic', '/l/a.jpg', 'darwin')).toEqual(['/usr/bin/sips', ['-s', 'format', 'jpeg', '/l/a.heic', '--out', '/l/a.jpg']]);
  expect(heicCommand('/l/a.heic', '/l/a.jpg', 'linux')).toEqual(['heif-convert', ['-q', '92', '/l/a.heic', '/l/a.jpg']]);
  expect(heicCommand('C:\\l\\a.heic', 'C:\\l\\a.jpg', 'win32')[0]).toBe('ffmpeg');
  expect(heicCommand('/l/a.heic', '/l/a.jpg')[0]).toBe(process.platform === 'darwin' ? '/usr/bin/sips' : process.platform === 'win32' ? 'ffmpeg' : 'heif-convert');
});

describe('sha256File', () => {
  test('hashes file contents', async () => {
    const f = path.join(work, 'hello.txt');
    await fs.writeFile(f, 'hello');
    expect(await sha256File(f)).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });
});
