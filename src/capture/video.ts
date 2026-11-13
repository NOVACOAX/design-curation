import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_TIMEOUTS } from '../core/config.ts';

export type CaptureErrorKind = 'signin' | 'no_video' | 'unavailable' | 'other';

export class CaptureError extends Error {
  kind: CaptureErrorKind;
  constructor(kind: CaptureErrorKind, message: string) {
    super(message);
    this.name = 'CaptureError';
    this.kind = kind;
  }
}

const SIGNIN = [/login required/i, /Sign in to confirm/i, /rate-limit reached or login/i, /use --cookies/i];
const NO_VIDEO = [/No video formats found/i, /There's no video in this/i];
const UNAVAILABLE = [/Video unavailable/i, /HTTP Error 404/i, /This post is unavailable/i];

export function classifyYtDlpError(stderr: string): CaptureErrorKind {
  if (SIGNIN.some(re => re.test(stderr))) return 'signin';
  if (NO_VIDEO.some(re => re.test(stderr))) return 'no_video';
  if (UNAVAILABLE.some(re => re.test(stderr))) return 'unavailable';
  return 'other';
}

export type VideoInfo = { title?: string; uploader?: string; webpage_url?: string; duration?: number };

export type DownloadOptions = {
  cookiesFile?: string;
  range?: { start: number; end: number };
  /** Kill yt-dlp after this many ms. Default `CAPTURE_TIMEOUTS.ytDlpMs`. */
  timeout?: number;
};

function ytDlpBinary(): string {
  return process.env.DC_YTDLP || 'yt-dlp';
}

function tail(text: string, lines = 8): string {
  return text.trim().split('\n').slice(-lines).join('\n');
}

function runYtDlp(args: string[], timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(ytDlpBinary(), args, { maxBuffer: 64 * 1024 * 1024, timeout }, (err, _stdout, stderr) => {
      if (!err) {
        resolve();
        return;
      }
      const text = String(stderr || '');
      // execFile kills the child with SIGTERM when `timeout` passes; a maxBuffer overflow also kills it, but is not a timeout.
      const { killed, signal, code } = err as { killed?: boolean; signal?: string | null; code?: unknown };
      if (killed && signal === 'SIGTERM' && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        reject(new CaptureError('other', 'yt-dlp timed out'));
        return;
      }
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new CaptureError('other', `yt-dlp was not found (${ytDlpBinary()}). Install it or set DC_YTDLP.`));
        return;
      }
      reject(new CaptureError(classifyYtDlpError(text), tail(text || err.message)));
    });
  });
}

const SKIP_SUFFIX = /\.(info\.json|part|ytdl|temp)$/i;

/** The merged output is `video.<ext>`; leftovers such as `video.f137.mp4` or `.part` files are not it. */
async function findOutput(sourceDir: string): Promise<string | undefined> {
  const names = (await fs.readdir(sourceDir)).filter(n => n.startsWith('video.') && !SKIP_SUFFIX.test(n));
  const merged = names.filter(n => /^video\.[a-z0-9]+$/i.test(n));
  const pick = merged.find(n => n === 'video.mp4') ?? merged[0];
  return pick ? path.join(sourceDir, pick) : undefined;
}

export async function downloadVideo(
  url: string,
  refDir: string,
  opts: DownloadOptions = {},
): Promise<{ file: string; info: VideoInfo }> {
  const sourceDir = path.join(refDir, 'source');
  await fs.mkdir(sourceDir, { recursive: true });

  const args = [
    '-f', 'bv*[height<=1080]+ba/b[height<=1080]',
    '--merge-output-format', 'mp4',
    '--write-info-json',
    '--no-playlist',
    '-o', path.join(sourceDir, 'video.%(ext)s'),
  ];
  if (opts.cookiesFile) args.push('--cookies', opts.cookiesFile);
  if (opts.range) args.push('--download-sections', `*${opts.range.start}-${opts.range.end}`);
  args.push(url);

  await runYtDlp(args, opts.timeout ?? CAPTURE_TIMEOUTS.ytDlpMs);

  const file = await findOutput(sourceDir);
  if (!file) throw new CaptureError('no_video', 'yt-dlp finished but wrote no video file');

  let info: VideoInfo = {};
  try {
    const raw = JSON.parse(await fs.readFile(path.join(sourceDir, 'video.info.json'), 'utf8')) as Record<string, unknown>;
    info = {
      title: typeof raw.title === 'string' ? raw.title : undefined,
      uploader: typeof raw.uploader === 'string' ? raw.uploader : undefined,
      webpage_url: typeof raw.webpage_url === 'string' ? raw.webpage_url : undefined,
      duration: typeof raw.duration === 'number' ? raw.duration : undefined,
    };
  } catch {
    // The info file is a nicety; the video is what matters.
  }
  return { file, info };
}
