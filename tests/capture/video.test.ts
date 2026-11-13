import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

type Callback = (err: Error | null, stdout: string, stderr: string) => void;
type ExecImpl = (cmd: string, args: string[], cb: Callback) => void;

const mock = vi.hoisted(() => ({ impl: null as unknown, calls: [] as { cmd: string; args: string[]; opts: { timeout?: number } }[] }));

vi.mock('node:child_process', () => ({
  execFile: (cmd: string, args: string[], opts: { timeout?: number }, cb: Callback) => {
    mock.calls.push({ cmd, args, opts });
    (mock.impl as ExecImpl)(cmd, args, cb);
  },
}));

const { CaptureError, downloadVideo } = await import('../../src/capture/video.ts');
const { CAPTURE_TIMEOUTS } = await import('../../src/core/config.ts');

let refDir: string;

function outTemplate(args: string[]): string {
  return args[args.indexOf('-o') + 1]!;
}

beforeEach(async () => {
  refDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-video-'));
  mock.calls.length = 0;
  delete process.env.DC_YTDLP;
});

afterEach(async () => {
  await fs.rm(refDir, { recursive: true, force: true });
});

/** Pretends to be yt-dlp: writes the merged video and info json where `-o` points. */
function fakeSuccess(): void {
  mock.impl = ((_cmd, args, cb) => {
    const base = path.dirname(outTemplate(args));
    void Promise.all([
      fs.writeFile(path.join(base, 'video.mp4'), 'x'),
      fs.writeFile(path.join(base, 'video.f137.mp4'), 'x'),
      fs.writeFile(path.join(base, 'video.mp4.part'), 'x'),
      fs.writeFile(
        path.join(base, 'video.info.json'),
        JSON.stringify({ title: 'T', uploader: 'U', webpage_url: 'https://y/t', duration: 12.5, other: 1 }),
      ),
    ]).then(() => cb(null, '', ''));
  }) satisfies ExecImpl;
}

describe('downloadVideo', () => {
  test('runs yt-dlp with the capped format and returns the file and info', async () => {
    fakeSuccess();
    const result = await downloadVideo('https://youtu.be/abc', refDir, {});
    const { cmd, args } = mock.calls[0]!;
    expect(cmd).toBe('yt-dlp');
    expect(args).toEqual([
      '-f', 'bv*[height<=1080]+ba/b[height<=1080]',
      '--merge-output-format', 'mp4',
      '--write-info-json',
      '--no-playlist',
      '-o', path.join(refDir, 'source', 'video.%(ext)s'),
      'https://youtu.be/abc',
    ]);
    expect(result.file).toBe(path.join(refDir, 'source', 'video.mp4'));
    expect(result.info).toEqual({ title: 'T', uploader: 'U', webpage_url: 'https://y/t', duration: 12.5 });
  });

  test('passes cookies and a download section when asked', async () => {
    fakeSuccess();
    await downloadVideo('https://youtu.be/abc', refDir, {
      cookiesFile: '/tmp/cookies.txt',
      range: { start: 10, end: 25.5 },
    });
    const { args } = mock.calls[0]!;
    expect(args).toContain('--cookies');
    expect(args[args.indexOf('--cookies') + 1]).toBe('/tmp/cookies.txt');
    expect(args[args.indexOf('--download-sections') + 1]).toBe('*10-25.5');
    expect(args.at(-1)).toBe('https://youtu.be/abc');
  });

  test('DC_YTDLP overrides the binary', async () => {
    fakeSuccess();
    process.env.DC_YTDLP = '/opt/yt-dlp';
    await downloadVideo('https://youtu.be/abc', refDir, {});
    expect(mock.calls[0]!.cmd).toBe('/opt/yt-dlp');
  });

  test('a login wall becomes a signin CaptureError', async () => {
    mock.impl = ((_cmd, _args, cb) =>
      cb(new Error('exit 1'), '', 'ERROR: [Instagram] x: rate-limit reached or login required. Use --cookies')) satisfies ExecImpl;
    const error = await downloadVideo('https://www.instagram.com/p/x/', refDir, {}).catch(e => e);
    expect(error).toBeInstanceOf(CaptureError);
    expect(error.kind).toBe('signin');
    expect(error.message).toMatch(/login required/);
  });

  test('a missing yt-dlp is reported as other', async () => {
    mock.impl = ((_cmd, _args, cb) =>
      cb(Object.assign(new Error('spawn yt-dlp ENOENT'), { code: 'ENOENT' }), '', '')) satisfies ExecImpl;
    const error = await downloadVideo('https://youtu.be/abc', refDir, {}).catch(e => e);
    expect(error.kind).toBe('other');
    expect(error.message).toMatch(/not found/);
  });

  test('no output file is no_video', async () => {
    mock.impl = ((_cmd, args, cb) => {
      void fs.writeFile(path.join(path.dirname(outTemplate(args)), 'video.mp4.part'), 'x').then(() => cb(null, '', ''));
    }) satisfies ExecImpl;
    const error = await downloadVideo('https://youtu.be/abc', refDir, {}).catch(e => e);
    expect(error.kind).toBe('no_video');
  });

  test('yt-dlp gets a timeout: the configured default, or the option', async () => {
    fakeSuccess();
    await downloadVideo('https://youtu.be/abc', refDir, {});
    expect(mock.calls[0]!.opts.timeout).toBe(CAPTURE_TIMEOUTS.ytDlpMs);
    expect(CAPTURE_TIMEOUTS.ytDlpMs).toBe(15 * 60_000);
    await downloadVideo('https://youtu.be/abc', refDir, { timeout: 1234 });
    expect(mock.calls[1]!.opts.timeout).toBe(1234);
  });

  test('a killed (timed out) yt-dlp becomes CaptureError other: yt-dlp timed out', async () => {
    mock.impl = ((_cmd, _args, cb) =>
      cb(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }), '', 'partial output')) satisfies ExecImpl;
    const error = await downloadVideo('https://youtu.be/abc', refDir, {}).catch(e => e);
    expect(error).toBeInstanceOf(CaptureError);
    expect(error.kind).toBe('other');
    expect(error.message).toBe('yt-dlp timed out');
  });

  test('a kill that was not the timeout is not reported as one', async () => {
    // maxBuffer overflow: execFile kills the child with SIGTERM too, but the error code says why.
    mock.impl = ((_cmd, _args, cb) =>
      cb(Object.assign(new Error('stdout maxBuffer length exceeded'), {
        killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
      }), '', 'lots of output')) satisfies ExecImpl;
    const overflow = await downloadVideo('https://youtu.be/abc', refDir, {}).catch(e => e);
    expect(overflow.message).not.toMatch(/timed out/);

    // Killed by some other signal, or not killed at all.
    mock.impl = ((_cmd, _args, cb) =>
      cb(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL' }), '', 'ERROR: boom')) satisfies ExecImpl;
    const other = await downloadVideo('https://youtu.be/abc', refDir, {}).catch(e => e);
    expect(other.message).not.toMatch(/timed out/);
    expect(other.message).toMatch(/boom/);
  });
});
