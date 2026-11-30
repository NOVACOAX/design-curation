import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

type RunResult = { stdout: string; stderr: string };

function tail(text: string, lines = 12): string {
  return text.trim().split('\n').slice(-lines).join('\n');
}

/** Runs a binary with an argument array (never a shell). Failures carry the stderr tail. */
function run(cmd: string, args: string[]): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = tail(String(stderr || err.message));
        reject(new Error(`${cmd} failed: ${detail}`, { cause: err }));
        return;
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function ffmpeg(args: string[]): Promise<RunResult> {
  return run('ffmpeg', ['-nostdin', '-hide_banner', '-y', ...args]);
}

// ---------------------------------------------------------------------------
// probe
// ---------------------------------------------------------------------------

export type ProbeResult = {
  duration: number;
  fps: number;
  width: number;
  height: number;
  hasVideo: boolean;
};

type FfprobeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
};

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [n, d] = rate.split('/').map(Number);
  if (!n || !d) return 0;
  return n / d;
}

export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file,
  ]);
  const data = JSON.parse(stdout) as { streams?: FfprobeStream[]; format?: { duration?: string } };
  const video = (data.streams ?? []).find(
    s => s.codec_type === 'video' && !s.disposition?.attached_pic,
  );
  const duration = Number(video?.duration ?? data.format?.duration ?? 0);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    fps: video ? parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate) : 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    hasVideo: Boolean(video),
  };
}

// ---------------------------------------------------------------------------
// extractFrames
// ---------------------------------------------------------------------------

export type FrameRef = { file: string; t: number };
export type FramesManifest = {
  duration: number;
  fps: number;
  width: number;
  height: number;
  sparse: FrameRef[];
  dense?: FrameRef[];
  dense_range?: { start: number; end: number };
  sheets: { file: string; cells: number[] }[];
};

const MAX_SPARSE = 24;
const EVEN_SPARSE = 12;
const MIN_GAP = 0.5;
const DENSE_FPS = 2;
const MAX_DENSE_SPAN = 90;
const SHEET_COLS = 4;
const SHEET_CELLS = 16;
const SHEET_WIDTH = 1280;
const FRAME_MAX_WIDTH = 1280;
const SCALE_FILTER = `scale=w='min(${FRAME_MAX_WIDTH},iw)':h=-2`;

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

async function sceneChangeTimes(video: string): Promise<number[]> {
  const { stderr } = await ffmpeg([
    '-i', video, '-an', '-vf', `scale=320:-2,select='gt(scene,0.3)',showinfo`, '-f', 'null', '-',
  ]);
  const times: number[] = [];
  for (const m of stderr.matchAll(/pts_time:\s*([0-9.]+)/g)) times.push(Number(m[1]));
  return times;
}

/** Scene changes merged with evenly spaced times: min gap 0.5s (scene changes win), time ordered, at most 24. */
function chooseSparseTimes(scene: number[], duration: number): number[] {
  type Candidate = { t: number; scene: boolean };
  const candidates: Candidate[] = [
    ...scene.map(t => ({ t: round3(t), scene: true })),
    ...Array.from({ length: EVEN_SPARSE }, (_, i) => ({
      t: round3(((i + 0.5) / EVEN_SPARSE) * duration),
      scene: false,
    })),
  ].sort((a, b) => a.t - b.t);

  const kept: Candidate[] = [];
  for (const c of candidates) {
    const last = kept[kept.length - 1];
    if (!last || c.t - last.t >= MIN_GAP) kept.push(c);
    else if (c.scene && !last.scene) kept[kept.length - 1] = c;
  }
  let times = kept.map(c => c.t);
  if (times.length > MAX_SPARSE) {
    times = Array.from(
      { length: MAX_SPARSE },
      (_, i) => times[Math.round((i * (times.length - 1)) / (MAX_SPARSE - 1))]!,
    );
  }
  return times;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function exists(file: string): Promise<boolean> {
  return fs.access(file).then(() => true, () => false);
}

async function extractSparse(video: string, framesDir: string, times: number[]): Promise<FrameRef[]> {
  const stage = (i: number) => path.join(framesDir, `sparse_stage_${i}.jpg`);
  await mapLimit(times, 4, async (t, i) => {
    await ffmpeg([
      '-loglevel', 'error', '-ss', String(t), '-i', video,
      '-frames:v', '1', '-an', '-vf', SCALE_FILTER, '-q:v', '3', stage(i),
    ]);
  });
  // A seek right at the end can yield no frame; drop those and number what is left.
  const frames: FrameRef[] = [];
  for (const [i, t] of times.entries()) {
    if (!(await exists(stage(i)))) continue;
    const name = `sparse_${String(frames.length + 1).padStart(3, '0')}.jpg`;
    await fs.rename(stage(i), path.join(framesDir, name));
    frames.push({ file: `frames/${name}`, t });
  }
  return frames;
}

async function extractDense(
  video: string,
  framesDir: string,
  range: { start: number; end: number },
): Promise<FrameRef[]> {
  const span = range.end - range.start;
  const wanted = Math.floor(span * DENSE_FPS);
  await ffmpeg([
    '-loglevel', 'error', '-ss', String(range.start), '-t', String(span), '-i', video,
    '-an', '-vf', `fps=${DENSE_FPS},${SCALE_FILTER}`, '-frames:v', String(wanted),
    '-q:v', '3', '-start_number', '1', path.join(framesDir, 'dense_%04d.jpg'),
  ]);
  const written = (await fs.readdir(framesDir)).filter(f => /^dense_\d{4}\.jpg$/.test(f)).sort();
  return written.map((name, i) => ({
    file: `frames/${name}`,
    t: round3(range.start + i / DENSE_FPS),
  }));
}

async function makeContactSheets(refDir: string, frames: FrameRef[]): Promise<FramesManifest['sheets']> {
  const sheets: FramesManifest['sheets'] = [];
  if (frames.length === 0) return sheets;
  const cellW = SHEET_WIDTH / SHEET_COLS;
  const first = await sharp(path.join(refDir, frames[0]!.file)).metadata();
  const cellH = Math.round((cellW * (first.height ?? 9)) / (first.width ?? 16));

  for (let start = 0; start < frames.length; start += SHEET_CELLS) {
    const chunk = frames.slice(start, start + SHEET_CELLS);
    const rows = Math.ceil(chunk.length / SHEET_COLS);
    const composites = await Promise.all(
      chunk.map(async (f, i) => ({
        input: await sharp(path.join(refDir, f.file))
          .resize(cellW, cellH, { fit: 'cover' })
          .toBuffer(),
        left: (i % SHEET_COLS) * cellW,
        top: Math.floor(i / SHEET_COLS) * cellH,
      })),
    );
    const file = `frames/contact_sheet_${sheets.length + 1}.jpg`;
    await sharp({
      create: { width: SHEET_WIDTH, height: rows * cellH, channels: 3, background: '#1B1712' },
    })
      .composite(composites)
      .jpeg({ quality: 82 })
      .toFile(path.join(refDir, file));
    sheets.push({ file, cells: chunk.map(f => f.t) });
  }
  return sheets;
}

async function clearOldFrames(framesDir: string): Promise<void> {
  const stale = /^(sparse_|dense_|contact_sheet_).*\.jpg$|^frames\.json$/;
  for (const name of await fs.readdir(framesDir)) {
    if (stale.test(name)) await fs.rm(path.join(framesDir, name), { force: true });
  }
}

export async function extractFrames(
  video: string,
  refDir: string,
  opts: { dense: boolean; range?: { start: number; end: number } },
): Promise<FramesManifest> {
  const info = await probe(video);
  if (!info.hasVideo) throw new Error(`No video stream in ${path.basename(video)}`);

  const framesDir = path.join(refDir, 'frames');
  await fs.mkdir(framesDir, { recursive: true });
  await clearOldFrames(framesDir);

  const duration = round3(info.duration);
  const sceneTimes = await sceneChangeTimes(video);
  const sparse = await extractSparse(video, framesDir, chooseSparseTimes(sceneTimes, duration));

  const manifest: FramesManifest = {
    duration,
    fps: info.fps,
    width: info.width,
    height: info.height,
    sparse,
    sheets: [],
  };

  if (opts.dense) {
    const start = Math.max(0, opts.range?.start ?? 0);
    const end = round3(Math.min(opts.range?.end ?? Infinity, start + MAX_DENSE_SPAN, duration));
    if (end - start < 1 / DENSE_FPS) {
      throw new Error(`Dense range ${start}-${end}s is empty for a ${duration}s video`);
    }
    manifest.dense_range = { start, end };
    manifest.dense = await extractDense(video, framesDir, manifest.dense_range);
  }

  manifest.sheets = await makeContactSheets(refDir, manifest.dense ?? sparse);
  await fs.writeFile(path.join(framesDir, 'frames.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export async function makeThumb(srcImage: string, outFile: string): Promise<void> {
  await sharp(srcImage).rotate().resize({ width: 640 }).webp({ quality: 80 }).toFile(outFile);
}

function encodeModelJpeg(input: string | Buffer, maxEdge: number): Promise<Buffer> {
  return sharp(input)
    .rotate()
    .flatten({ background: '#ffffff' })
    .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();
}

export function toModelJpeg(file: string, maxEdge = 1568): Promise<Buffer> {
  return encodeModelJpeg(file, maxEdge);
}

/** Cuts a full-page screenshot into at most `max` vertical slices of `sliceHeight` px, each model-sized. */
export async function sliceTall(file: string, sliceHeight = 1600, max = 4): Promise<Buffer[]> {
  const { width, height } = await sharp(file).metadata();
  if (!width || !height) throw new Error(`Cannot read image size of ${path.basename(file)}`);
  const count = Math.min(max, Math.ceil(height / sliceHeight));
  const slices: Buffer[] = [];
  for (let i = 0; i < count; i++) {
    const top = i * sliceHeight;
    const piece = await sharp(file)
      .extract({ left: 0, top, width, height: Math.min(sliceHeight, height - top) })
      .png()
      .toBuffer();
    slices.push(await encodeModelJpeg(piece, 1568));
  }
  return slices;
}

/**
 * How to turn a HEIC into a JPEG here: sips on macOS, ffmpeg on Windows (7.1 or later reads HEIC; untested),
 * libheif's heif-convert elsewhere (the server image).
 */
export function heicCommand(file: string, out: string, platform: NodeJS.Platform = process.platform): [string, string[]] {
  if (platform === 'darwin') return ['/usr/bin/sips', ['-s', 'format', 'jpeg', file, '--out', out]];
  if (platform === 'win32') return ['ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-frames:v', '1', '-q:v', '2', out]];
  return ['heif-convert', ['-q', '92', file, out]];
}

/**
 * Browser recorders (MediaRecorder) write WebM with no duration in the header, so probe reads 0 s and
 * frame extraction fails. Remux with a stream copy (audio kept) so the container gets a duration; if that
 * fails or still reads 0, re-encode to H.264/AAC MP4. Returns the file to use.
 */
async function fixMissingDuration(file: string): Promise<string> {
  const ext = path.extname(file);
  const base = file.slice(0, -ext.length);
  const copied = `${base}.fixed${ext}`;
  try {
    await ffmpeg(['-loglevel', 'error', '-i', file, '-c', 'copy', copied]);
    if ((await probe(copied)).duration > 0) return copied;
  } catch {
    // fall through to the re-encode
  }
  await fs.rm(copied, { force: true });
  const encoded = `${base}.fixed.mp4`;
  await ffmpeg([
    '-loglevel', 'error', '-i', file,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-movflags', '+faststart', encoded,
  ]);
  return encoded;
}

/** HEIC/HEIF uploads become a sibling .jpg; videos with no duration are remuxed; everything else passes through. */
export async function normalizeUpload(file: string): Promise<string> {
  if (/\.(heic|heif)$/i.test(file)) {
    const out = file.replace(/\.(heic|heif)$/i, '.jpg');
    await run(...heicCommand(file, out));
    return out;
  }
  if (/\.(webm|mp4|mov)$/i.test(file)) {
    // An unreadable file passes through; the capture pipeline reports it with its own error.
    const info = await probe(file).catch(() => undefined);
    if (info?.hasVideo && info.duration === 0) return fixMissingDuration(file);
  }
  return file;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('error', reject)
      .on('data', chunk => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

// ---------------------------------------------------------------------------
// Screen recordings
// ---------------------------------------------------------------------------

/** Converts a Playwright .webm recording to an H.264 .mp4, optionally dropping the first `trimStart` seconds. */
export async function webmToMp4(src: string, outFile: string, opts: { trimStart?: number } = {}): Promise<void> {
  const seek = opts.trimStart && opts.trimStart > 0 ? ['-ss', opts.trimStart.toFixed(2)] : [];
  await ffmpeg([
    '-loglevel', 'error', '-i', src, ...seek,
    '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outFile,
  ]);
}
