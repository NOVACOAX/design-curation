// Catches up on refs captured before sound was measured (or whose listening couldn't run), when they
// are opened for analysis. Works in whichever process serves the MCP; nothing about it is stored on the ref.
import fs from 'node:fs/promises';
import path from 'node:path';
import { isVideoCategory } from '../core/categories.ts';
import { itemDir } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import { addCuts } from './media.ts';
import { listenEnabled, measureSound, readSound } from './sound.ts';

const VIDEO_FILE = /\.(mp4|mov|m4v|webm|mkv)$/i;

export type SoundState = { state: 'ready' } | { state: 'measuring' } | { state: 'failed'; reason: string };

/** Work under way, and what failed, by item folder. A failed or wordless item is tried once per run of the server. */
const running = new Map<string, Promise<void>>();
const failed = new Map<string, string>();
const tried = new Set<string>();

/** The item's video: a remuxed upload (`.fixed.`) over the file it came from, as capture chose. */
async function videoIn(dir: string, fileName: string | undefined): Promise<string | undefined> {
  const names = (await fs.readdir(path.join(dir, 'source')).catch(() => [] as string[])).filter(name => VIDEO_FILE.test(name)).sort();
  const name = names.find(n => n.includes('.fixed.')) ?? names.find(n => n === fileName) ?? names[0];
  return name ? path.join(dir, 'source', name) : undefined;
}

/** Whether an item's sound still has to be measured, or its report finished. */
export async function needsMeasuring(dir: string): Promise<boolean> {
  const report = await readSound(dir);
  if (!report) return !failed.has(dir);
  if (!report.audible || report.listening === 'done' || !listenEnabled() || tried.has(dir)) return false;
  // Every finished report that is partial says why. One that doesn't was cut off, by a restart for example.
  return report.listening === 'none' || !/listening/i.test(report.note ?? '');
}

async function measure(dir: string, video: string): Promise<void> {
  tried.add(dir);
  try {
    // The cuts come first: the report says how they fall on the sound.
    await addCuts(video, dir);
    await measureSound(video, dir);
  } catch (error) {
    failed.set(dir, (error instanceof Error ? error.message : String(error)).split('\n')[0]!);
  } finally {
    running.delete(dir);
  }
}

/**
 * Makes sure every video in the ref has its sound measured, starting what is missing and waiting up to
 * `waitMs` for it. Measuring goes on in the background after that.
 */
export async function soundReady(ref: Ref, waitMs: number): Promise<SoundState> {
  if (!isVideoCategory(ref.fm.category)) return { state: 'ready' };
  const items = [{ n: 1, source: ref.fm.source, capture: ref.fm.capture }, ...(ref.fm.items ?? [])];
  const jobs: Promise<void>[] = [];
  const dirs: string[] = [];
  for (const item of items) {
    // A capture still going measures the sound itself.
    if (item.capture.state !== 'done') continue;
    const dir = itemDir(ref, item.n);
    dirs.push(dir);
    if (!running.has(dir) && await needsMeasuring(dir)) {
      const video = await videoIn(dir, item.source.file_name);
      if (video && !running.has(dir)) running.set(dir, measure(dir, video));
    }
    const job = running.get(dir);
    if (job) jobs.push(job);
  }
  if (jobs.length) {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), waitMs); });
    const result = await Promise.race([Promise.all(jobs), waited]);
    clearTimeout(timer);
    if (result === 'late') return { state: 'measuring' };
  }
  const reason = dirs.map(dir => failed.get(dir)).find(r => r !== undefined);
  return reason === undefined ? { state: 'ready' } : { state: 'failed', reason };
}
