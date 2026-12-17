import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CAPTURE_TIMEOUTS } from '../core/config.ts';
import { SOUND_DIR, SOUND_FILE } from '../core/sound.ts';
import type { SoundReport } from '../core/sound.ts';

/** `DC_SOUND_LISTEN=off` skips the listening models: levels, hits and tempo are still measured. */
export const listenEnabled = (): boolean => (process.env.DC_SOUND_LISTEN ?? '').trim().toLowerCase() !== 'off';

const WORKER = path.join(import.meta.dirname, 'soundWorker.ts');
/** Past the deadline the worker finishes the piece it is on; after this it is stopped. */
const GRACE_MS = 90_000;

/** An item's sound report, or `null` when its sound hasn't been measured. */
export async function readSound(dir: string): Promise<SoundReport | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, SOUND_DIR, SOUND_FILE), 'utf8')) as SoundReport;
  } catch {
    return null;
  }
}

/** Sounds are measured one at a time: two sets of models at once could use more memory than a home server gives. */
let line: Promise<unknown> = Promise.resolve();

/**
 * Measures `video`'s soundtrack into `<dir>/sound/`. Runs as a separate, low-priority process. Rejects
 * when not even the measurements could be taken; a report without the listening part still counts.
 */
export function measureSound(video: string, dir: string, timeoutMs = CAPTURE_TIMEOUTS.soundMs): Promise<SoundReport> {
  const turn = line.then(() => runWorker(video, dir, timeoutMs));
  line = turn.catch(() => undefined);
  return turn;
}

async function runWorker(video: string, dir: string, timeoutMs: number): Promise<SoundReport> {
  await fs.rm(path.join(dir, SOUND_DIR), { recursive: true, force: true });
  const failure = await new Promise<string | null>(resolve => {
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', WORKER, video, dir, String(Date.now() + timeoutMs)],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );
    let stderr = '';
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs + GRACE_MS);
    child.on('error', error => { clearTimeout(timer); resolve(error.message); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(code === 0 ? null : stderr.trim().split('\n').at(-1) || `stopped (${signal ?? code})`);
    });
  });
  const report = await readSound(dir);
  if (!report) throw new Error(`The sound couldn't be measured: ${failure ?? 'no report was written'}`);
  if (failure && report.audible && report.listening !== 'done') {
    // Killed part-way: say so in what it had already written, so it doesn't read as a finished report.
    report.note = [report.note, `Listening stopped early (${failure.slice(0, 200)}).`].filter(Boolean).join(' ');
    await fs.writeFile(path.join(dir, SOUND_DIR, SOUND_FILE), JSON.stringify(report, null, 1));
  }
  return report;
}
