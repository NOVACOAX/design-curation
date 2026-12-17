// Measures one video's soundtrack, in a process of its own: a crash or memory spike in a model then
// costs a report, never the server. `measureSound` (sound.ts) starts it as
//   node soundWorker.ts <video> <item folder> <deadline, ms since 1970>
// The report is written after each stage, so whatever finished before the deadline is kept.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { SOUND_DIR, SOUND_FILE, SOUND_MAPS, clock } from '../core/sound.ts';
import type { SoundReport, Span, SpokenLine } from '../core/sound.ts';
import { describeError } from '../core/frontmatter.ts';
import { listenEnabled } from './sound.ts';
import type { FramesManifest } from './media.ts';
import {
  SAMPLE_RATE, cutsOnHits, envelopeDb, findHits, findSilences, mergeTags, parseLoudness, percentile, soundPicture, spectral, speechRegions, tempoOf,
} from './soundMath.ts';

/** Longer soundtracks are measured up to here, which keeps the samples in memory. */
const MAX_SECONDS = 2 * 60 * 60;
const SILENT_DB = -60;
const HITS_LISTED = 40;
const SHORT_VIDEO_SECONDS = 120;
const MIN_TEMPO_CONFIDENCE = 0.2;
const OPENING_SECONDS = 60;
/** One kind of sound is listed in pieces of at most 8 s, or a fortieth of a long video. */
const MIN_SECTION_LIMIT = 8;
const SECTIONS_WANTED = 40;

const round = (n: number, places = 1): number => Math.round(n * 10 ** places) / 10 ** places;

function collect(cmd: string, args: string[]): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', chunk => chunks.push(chunk));
    // ebur128 logs a line every 100 ms; only the end matters.
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-20_000); });
    child.on('error', reject);
    child.on('close', code => (code === 0
      ? resolve({ stdout: Buffer.concat(chunks), stderr })
      : reject(new Error(`${cmd} failed: ${stderr.trim().split('\n').slice(-3).join(' ')}`))));
  });
}

async function hasAudio(video: string): Promise<boolean> {
  const { stdout } = await collect('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', video]);
  return stdout.toString().trim() !== '';
}

async function decode(video: string): Promise<Float32Array> {
  const { stdout } = await collect('ffmpeg', [
    '-nostdin', '-v', 'error', '-t', String(MAX_SECONDS), '-i', video, '-map', '0:a:0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 'f32le', '-',
  ]);
  const samples = new Float32Array(Math.floor(stdout.length / 4));
  stdout.copy(Buffer.from(samples.buffer));
  return samples;
}

async function loudnessOf(video: string) {
  const { stderr } = await collect('ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-t', String(MAX_SECONDS), '-i', video, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-',
  ]);
  return parseLoudness(stderr);
}

async function readCuts(dir: string): Promise<number[]> {
  try {
    return (JSON.parse(await fs.readFile(path.join(dir, 'frames', 'frames.json'), 'utf8')) as FramesManifest).cuts ?? [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Picture of the sound
// ---------------------------------------------------------------------------

const MAP = { width: 1400, axis: 28, cuts: 18, wave: 170, spectrum: 300 };

/** Dark to bright, as `[share, red, green, blue]`. */
const HEAT: [number, number, number, number][] = [[0, 10, 8, 20], [0.35, 80, 18, 110], [0.6, 190, 55, 100], [0.8, 250, 130, 80], [1, 252, 250, 190]];

function heat(v: number): [number, number, number] {
  const i = Math.max(1, HEAT.findIndex(([at]) => v <= at));
  const [a, b] = [HEAT[i - 1]!, HEAT[i]!];
  const mix = (v - a[0]) / (b[0] - a[0]);
  return [1, 2, 3].map(k => Math.round(a[k]! + (b[k]! - a[k]!) * mix)) as [number, number, number];
}

/** Waveform over spectrogram with a time axis and a tick for every cut, so the sound can be read by eye. */
async function drawMap(pcm: Float32Array, out: string, span: Span, cuts: number[]): Promise<void> {
  const { width, axis, cuts: strip, wave, spectrum } = MAP;
  const length = span.end - span.start;
  const { peaks, cells } = soundPicture(pcm.subarray(Math.floor(span.start * SAMPLE_RATE), Math.ceil(span.end * SAMPLE_RATE)), width, spectrum);
  const spectrogram = Buffer.alloc(width * spectrum * 3);
  cells.forEach((v, i) => spectrogram.set(heat(v), i * 3));
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find(s => length / s <= 14) ?? 1200;
  const x = (t: number) => ((t - span.start) / length) * width;
  const height = axis + strip + wave + spectrum;
  const marks: string[] = [];
  for (let t = Math.ceil(span.start / step) * step; t < span.end; t += step) {
    marks.push(`<line x1="${x(t)}" x2="${x(t)}" y1="${axis - 6}" y2="${height}" stroke="#F3EEE6" stroke-opacity="0.25"/>`,
      `<text x="${x(t) + 4}" y="${axis - 10}" font-family="sans-serif" font-size="14" fill="#F3EEE6">${clock(t)}</text>`);
  }
  for (const t of cuts) {
    if (t >= span.start && t < span.end) marks.push(`<rect x="${x(t) - 1}" y="${axis}" width="2" height="${strip - 4}" fill="#FF7A4D"/>`);
  }
  const middle = axis + strip + wave / 2;
  const edge = (side: 1 | -1) => Array.from(peaks, (p, c) => `${c},${(middle + side * Math.max(0.5, (p * wave) / 2)).toFixed(1)}`);
  marks.push(`<polygon points="${[...edge(-1), ...edge(1).reverse()].join(' ')}" fill="#F3EEE6"/>`);
  const overlay = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${marks.join('')}</svg>`);
  await sharp({ create: { width, height, channels: 3, background: '#1B1712' } })
    .composite([
      { input: spectrogram, raw: { width, height: spectrum, channels: 3 }, left: 0, top: axis + strip + wave },
      { input: overlay, left: 0, top: 0 },
    ])
    .jpeg({ quality: 85 })
    .toFile(out);
}

// ---------------------------------------------------------------------------

/** Word, share and level figures for a transcript. */
function speechFigures(language: string, lines: SpokenLine[], db: Float32Array, duration: number): SoundReport['speech'] {
  if (!lines.length) return null;
  const talking = new Uint8Array(db.length);
  for (const { start, end } of lines) talking.fill(1, Math.floor(start * 100), Math.ceil(end * 100));
  const spoken = db.filter((_, i) => talking[i]);
  // A gap starts 0.2 s away from any line, past the tails of words.
  const gaps = db.filter((_, i) => ![i - 20, i, i + 20].some(k => talking[k]));
  const words = lines.reduce((n, line) => n + (line.text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu)?.length ?? 0), 0);
  return {
    language,
    words,
    share: round(spoken.length / (duration * 100), 2),
    wpm: Math.round(words / Math.max(spoken.length / 6000, 1 / 60)),
    level_db: round(percentile(spoken, 0.5)),
    gap_db: gaps.length >= 50 ? round(percentile(gaps, 0.5)) : null,
    lines,
  };
}

async function main(): Promise<void> {
  const [video, dir, until] = process.argv.slice(2) as [string, string, string];
  const deadline = Number(until);
  const folder = path.join(dir, SOUND_DIR);
  await fs.mkdir(folder, { recursive: true });
  const write = async (report: SoundReport) => {
    const temp = path.join(folder, `.${SOUND_FILE}-${process.pid}`);
    await fs.writeFile(temp, JSON.stringify(report, null, 1));
    await fs.rename(temp, path.join(folder, SOUND_FILE));
  };
  const base = { version: 1, measured: new Date().toISOString() } as const;

  if (!(await hasAudio(video))) {
    await write({ ...base, duration: 0, audible: false, listening: 'none' });
    return;
  }
  const pcm = await decode(video);
  const duration = round(pcm.length / SAMPLE_RATE, 2);
  const db = envelopeDb(pcm);
  if (percentile(db, 0.99) < SILENT_DB) {
    await write({ ...base, duration, audible: false, listening: 'none' });
    return;
  }

  const cuts = await readCuts(dir);
  const { onset, balance } = spectral(pcm);
  const sure = (tempo: ReturnType<typeof tempoOf>) => (tempo && tempo.confidence >= MIN_TEMPO_CONFIDENCE ? tempo : null);
  const report: SoundReport = {
    ...base,
    duration,
    audible: true,
    loudness: (await loudnessOf(video)) ?? undefined,
    levels: { median_db: round(percentile(db, 0.5)), quiet_db: round(percentile(db, 0.1)), loud_db: round(percentile(db, 0.9)) },
    balance,
    silences: findSilences(db),
    hits: findHits(onset, HITS_LISTED),
    sync: cutsOnHits(cuts, findHits(onset), duration),
    tempo: duration <= SHORT_VIDEO_SECONDS ? sure(tempoOf(onset)) : null,
    listening: 'none',
  };
  if (pcm.length >= MAX_SECONDS * SAMPLE_RATE) report.note = `Only the first ${MAX_SECONDS / 3600} hours were measured.`;
  await write(report);

  const maps: Span[] = [{ start: 0, end: duration }];
  if (duration > OPENING_SECONDS * 1.5) maps.push({ start: 0, end: OPENING_SECONDS });
  for (const [i, span] of maps.entries()) await drawMap(pcm, path.join(folder, SOUND_MAPS[i]!), span, cuts);

  const addNote = (note: string) => { report.note = [report.note, note].filter(Boolean).join(' '); };
  if (!listenEnabled()) {
    addNote('The listening models are turned off here, so there is no list of what plays and no transcript.');
    await write(report);
    return;
  }
  try {
    const { tagSound, transcribe } = await import('./listen.ts');
    const { windows, complete } = await tagSound(pcm, duration, deadline);
    const level = ({ start, end }: Span) => percentile(db.subarray(Math.floor(start * 100), Math.max(Math.floor(start * 100) + 1, Math.ceil(end * 100))), 0.5);
    report.sections = mergeTags(windows, level, Math.max(MIN_SECTION_LIMIT, duration / SECTIONS_WANTED)).map(section => {
      const tempo = /music/.test(section.kind) ? sure(tempoOf(onset.subarray(Math.floor(section.start * 100), Math.ceil(section.end * 100)))) : null;
      return tempo ? { ...section, tempo } : section;
    });
    report.listening = 'partial';
    await write(report);

    const regions = speechRegions(windows, db, duration);
    const script = regions.length ? await transcribe(pcm, regions, deadline) : { language: '', lines: [], complete: true };
    report.speech = speechFigures(script.language, script.lines, db, duration);
    if (complete && script.complete) {
      report.listening = 'done';
    } else {
      const reached = complete ? script.lines.at(-1)?.end ?? 0 : windows.at(-1)?.end ?? 0;
      addNote(`Listening ran out of time at ${clock(reached)}, so later speech${complete ? '' : ' and sounds'} are missing and the speech figures are low.`);
    }
  } catch (error) {
    addNote(`The listening models didn't run (${describeError(error).split('\n')[0]!.slice(0, 200)}), so ${report.sections ? 'there is no transcript' : 'there is no list of what plays and no transcript'}.`);
  }
  await write(report);
}

await main().then(() => process.exit(0), error => {
  console.error(describeError(error));
  process.exit(1);
});
