import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { startIdleStop } from '../../src/server/idleStop.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const GRACE = 120_000;
const CHECK = 5_000;

test('stops once nothing has been busy for the whole grace period', () => {
  const onIdle = vi.fn();
  startIdleStop({ isBusy: () => false, graceMs: GRACE, checkMs: CHECK, onIdle });
  vi.advanceTimersByTime(GRACE - CHECK);
  expect(onIdle).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CHECK);
  expect(onIdle).toHaveBeenCalledTimes(1);
  // Never fires twice.
  vi.advanceTimersByTime(GRACE * 2);
  expect(onIdle).toHaveBeenCalledTimes(1);
});

test('a busy moment restarts the grace period', () => {
  let busy = false;
  const onIdle = vi.fn();
  startIdleStop({ isBusy: () => busy, graceMs: GRACE, checkMs: CHECK, onIdle });
  vi.advanceTimersByTime(GRACE - CHECK);
  busy = true;
  vi.advanceTimersByTime(CHECK);
  busy = false;
  vi.advanceTimersByTime(GRACE - CHECK);
  expect(onIdle).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CHECK);
  expect(onIdle).toHaveBeenCalledTimes(1);
});

test('never stops while busy', () => {
  const onIdle = vi.fn();
  startIdleStop({ isBusy: () => true, graceMs: GRACE, checkMs: CHECK, onIdle });
  vi.advanceTimersByTime(GRACE * 10);
  expect(onIdle).not.toHaveBeenCalled();
});

test('touch (any request) restarts the grace period', () => {
  const onIdle = vi.fn();
  const idle = startIdleStop({ isBusy: () => false, graceMs: GRACE, checkMs: CHECK, onIdle });
  vi.advanceTimersByTime(GRACE - CHECK);
  idle.touch();
  vi.advanceTimersByTime(GRACE - CHECK);
  expect(onIdle).not.toHaveBeenCalled();
  vi.advanceTimersByTime(CHECK);
  expect(onIdle).toHaveBeenCalledTimes(1);
});

test('stop cancels it', () => {
  const onIdle = vi.fn();
  const idle = startIdleStop({ isBusy: () => false, graceMs: GRACE, checkMs: CHECK, onIdle });
  idle.stop();
  vi.advanceTimersByTime(GRACE * 2);
  expect(onIdle).not.toHaveBeenCalled();
});
