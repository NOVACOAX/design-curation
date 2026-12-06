// Kept apart from schema.ts so the web app can use these without bundling zod.
import type { CaptureState, RefFrontMatter } from './schema.ts';

const BUSY_FIRST: CaptureState['state'][] = ['capturing', 'queued', 'signin_needed', 'failed', 'done'];

/** The ref's capture as a whole: the busiest state among its items, with that item's error. */
export function overallCapture(fm: Pick<RefFrontMatter, 'capture' | 'items'>): CaptureState {
  const all = [fm.capture, ...(fm.items ?? []).map(item => item.capture)];
  for (const state of BUSY_FIRST) {
    const found = all.find(c => c.state === state);
    if (found) return found;
  }
  return fm.capture;
}

/** Nothing in the ref is waiting to be captured or signed in to, and its first item was captured. */
export function captureSettled(fm: Pick<RefFrontMatter, 'capture' | 'items'>): boolean {
  if (fm.capture.state !== 'done') return false;
  return (fm.items ?? []).every(item => item.capture.state === 'done' || item.capture.state === 'failed');
}
