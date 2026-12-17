import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { extractFrames } from '../../src/capture/media.ts';
import { needsMeasuring, soundReady } from '../../src/capture/measure.ts';
import { measureSound, readSound } from '../../src/capture/sound.ts';
import { tagWindows } from '../../src/capture/listen.ts';
import { minimalRef } from '../helpers.ts';
import type { Ref } from '../../src/core/refStore.ts';

const run = promisify(execFile);
const SLOW = 60_000;
let work: string;
let beeps: string;
let mute: string;
let silent: string;

const PICTURE = ['-f', 'lavfi', '-i', 'color=red:size=160x90:rate=10:duration=4', '-f', 'lavfi', '-i', 'color=blue:size=160x90:rate=10:duration=4'];
const ENCODE = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];

async function make(name: string, sound: string | null): Promise<string> {
  const file = path.join(work, name);
  await run('ffmpeg', [
    '-nostdin', '-loglevel', 'error', '-y', ...PICTURE, ...(sound ? ['-f', 'lavfi', '-i', sound] : []),
    '-filter_complex', '[0:v][1:v]concat=n=2[v]', '-map', '[v]', ...(sound ? ['-map', '2:a'] : []), ...ENCODE, '-shortest', file,
  ]);
  return file;
}

/** A ref folder holding one video in `source/`, with its frames. */
async function refWith(video: string, name: string, frames = true): Promise<Ref> {
  const dir = path.join(work, name);
  await fs.mkdir(path.join(dir, 'source'), { recursive: true });
  await fs.copyFile(video, path.join(dir, 'source', 'video.mp4'));
  if (frames) await extractFrames(video, dir, { dense: true });
  return { dir, fm: minimalRef({ category: 'motion', capture: { state: 'done', updated: '2026-12-17T00:00:00.000Z' } }) } as Ref;
}

beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-sound-'));
  // A 1 kHz beep of 50 ms every half second: 120 BPM, with one landing on the cut at 4 s.
  beeps = await make('beeps.mp4', "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,0.5),0.05)':d=8:s=44100");
  mute = await make('mute.mp4', null);
  silent = await make('silent.mp4', 'anullsrc=d=8');
}, SLOW);

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await fs.rm(work, { recursive: true, force: true });
});

test('measures levels, beat and how the cut falls on it, and draws the sound', async () => {
  const { dir } = await refWith(beeps, 'beeps');
  const report = await measureSound(beeps, dir);
  expect(report.audible).toBe(true);
  expect(report.duration).toBeCloseTo(8, 0);
  expect(report.loudness!.integrated_lufs).toBeLessThan(-10);
  expect(report.tempo!.bpm).toBeGreaterThanOrEqual(118);
  expect(report.tempo!.bpm).toBeLessThanOrEqual(122);
  expect(report.sync).toMatchObject({ cuts: 1, on_hit: 1 });
  expect(report.silences!.length).toBeGreaterThan(10);
  // Listening is off in tests, and the report says so rather than claiming there was nothing to hear.
  expect(report.listening).toBe('none');
  expect(report.note).toMatch(/turned off/);
  expect(report.speech).toBeUndefined();
  const map = await sharp(path.join(dir, 'sound', 'map.jpg')).metadata();
  expect(map.width).toBe(1400);
  expect(await fs.readdir(path.join(dir, 'sound'))).toEqual(['map.jpg', 'sound.json']);
}, SLOW);

test('a video without sound, or with a silent track, says so', async () => {
  for (const [name, video] of [['mute', mute], ['silent', silent]] as const) {
    const { dir } = await refWith(video, name, false);
    expect(await measureSound(video, dir)).toMatchObject({ audible: false, listening: 'none' });
  }
}, SLOW);

test('a file that is not a video rejects and leaves no report', async () => {
  const dir = path.join(work, 'broken');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'x.mp4'), 'not a video');
  await expect(measureSound(path.join(dir, 'x.mp4'), dir)).rejects.toThrow(/sound couldn't be measured/);
  expect(await readSound(dir)).toBeNull();
}, SLOW);

test('soundReady measures what is missing once, and says when it needs longer', async () => {
  const ref = await refWith(beeps, 'old');
  const manifest = path.join(ref.dir, 'frames', 'frames.json');
  const { cuts: _cuts, ...old } = JSON.parse(await fs.readFile(manifest, 'utf8'));
  await fs.writeFile(manifest, JSON.stringify(old));

  expect(await soundReady(ref, 0)).toEqual({ state: 'measuring' });
  expect(await soundReady(ref, SLOW)).toEqual({ state: 'ready' });
  const first = (await readSound(ref.dir))!;
  // The cuts were found first, so the report could use them.
  expect(first.sync).toMatchObject({ cuts: 1 });
  expect(await soundReady(ref, SLOW)).toEqual({ state: 'ready' });
  expect((await readSound(ref.dir))!.measured).toBe(first.measured);
}, SLOW);

test('a report that a restart cut off is finished later, but not one that ran out of time', async () => {
  const dir = path.join(work, 'cut-off');
  await fs.mkdir(path.join(dir, 'sound'), { recursive: true });
  const write = (report: object) => fs.writeFile(path.join(dir, 'sound', 'sound.json'), JSON.stringify({ version: 1, duration: 8, audible: true, ...report }));
  vi.stubEnv('DC_SOUND_LISTEN', 'on');
  try {
    await write({ listening: 'partial' });
    expect(await needsMeasuring(dir)).toBe(true);
    await write({ listening: 'partial', note: 'Listening ran out of time at 0:04, so later speech is missing.' });
    expect(await needsMeasuring(dir)).toBe(false);
    await write({ listening: 'none' });
    expect(await needsMeasuring(dir)).toBe(true);
    await write({ listening: 'done' });
    expect(await needsMeasuring(dir)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
  // With listening off there is nothing to finish.
  await write({ listening: 'partial' });
  expect(await needsMeasuring(dir)).toBe(false);
});

test('soundReady reports a failure once instead of trying for ever, and leaves other refs alone', async () => {
  const ref = await refWith(beeps, 'bad');
  await fs.writeFile(path.join(ref.dir, 'source', 'video.mp4'), 'not a video');
  expect(await soundReady(ref, SLOW)).toMatchObject({ state: 'failed' });
  const before = Date.now();
  expect(await soundReady(ref, SLOW)).toMatchObject({ state: 'failed' });
  expect(Date.now() - before).toBeLessThan(50);

  const web = await refWith(beeps, 'web', false);
  web.fm.category = 'web';
  expect(await soundReady(web, SLOW)).toEqual({ state: 'ready' });
  expect(await readSound(web.dir)).toBeNull();
}, SLOW);

test('tagWindows covers the whole video, in finer steps for a short one', () => {
  expect(tagWindows(9)).toEqual([{ start: 0, end: 4 }, { start: 2, end: 6 }, { start: 4, end: 8 }, { start: 6, end: 9 }]);
  expect(tagWindows(0.5)).toEqual([{ start: 0, end: 0.5 }]);
  expect(tagWindows(1308).length).toBe(131);
  expect(tagWindows(1308).at(-1)!.end).toBe(1308);
  expect(tagWindows(7200).length).toBeLessThanOrEqual(360);
});
