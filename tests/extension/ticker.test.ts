import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { runTicker, startTicks } from '../../extension/src/offscreen/ticker.ts';
import type { TickerScope, TickerWorker } from '../../extension/src/offscreen/ticker.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('runTicker (inside the worker)', () => {
  function scope() {
    const target = new EventTarget();
    const posted: unknown[] = [];
    const value = Object.assign(target, { postMessage: (message: unknown) => void posted.push(message) }) as unknown as TickerScope;
    return { target, posted, value };
  }

  test('posts a tick every interval once told to start, and stops when told', () => {
    const s = scope();
    runTicker(s.value);
    vi.advanceTimersByTime(500);
    expect(s.posted).toEqual([]); // nothing before start
    s.target.dispatchEvent(new MessageEvent('message', { data: { type: 'start', ms: 1000 / 30 } }));
    vi.advanceTimersByTime(1000);
    expect(s.posted.length).toBeGreaterThanOrEqual(29);
    expect(s.posted.every(m => m === 'tick')).toBe(true);
    s.target.dispatchEvent(new MessageEvent('message', { data: { type: 'stop' } }));
    const count = s.posted.length;
    vi.advanceTimersByTime(1000);
    expect(s.posted.length).toBe(count);
  });

  test('a second start does not run two timers', () => {
    const s = scope();
    runTicker(s.value);
    s.target.dispatchEvent(new MessageEvent('message', { data: { type: 'start', ms: 100 } }));
    s.target.dispatchEvent(new MessageEvent('message', { data: { type: 'start', ms: 100 } }));
    vi.advanceTimersByTime(1000);
    expect(s.posted).toHaveLength(10);
  });
});

describe('startTicks (the page side)', () => {
  function fakeWorker() {
    const target = new EventTarget();
    const worker = Object.assign(target, { postMessage: vi.fn(), terminate: vi.fn() });
    return worker as typeof worker & TickerWorker;
  }

  test('starts the worker at the interval and calls onTick for each tick it posts', () => {
    const worker = fakeWorker();
    const onTick = vi.fn();
    startTicks(() => worker, onTick, 1000 / 30);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'start', ms: 1000 / 30 });
    worker.dispatchEvent(new MessageEvent('message', { data: 'tick' }));
    worker.dispatchEvent(new MessageEvent('message', { data: 'tick' }));
    expect(onTick).toHaveBeenCalledTimes(2);
    // The page's own timers play no part: they are what gets throttled in a long-hidden document.
    vi.advanceTimersByTime(5000);
    expect(onTick).toHaveBeenCalledTimes(2);
  });

  test('stopping ends the worker, and a late tick draws nothing', () => {
    const worker = fakeWorker();
    const onTick = vi.fn();
    const stop = startTicks(() => worker, onTick, 33);
    stop();
    expect(worker.terminate).toHaveBeenCalled();
    worker.dispatchEvent(new MessageEvent('message', { data: 'tick' }));
    expect(onTick).not.toHaveBeenCalled();
  });

  test("a worker that can't be made, or fails to load, falls back to a page timer rather than a frozen clip", () => {
    const onTick = vi.fn();
    const stop = startTicks(() => {
      throw new Error('blocked by CSP');
    }, onTick, 100);
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(10);
    stop();
    vi.advanceTimersByTime(1000);
    expect(onTick).toHaveBeenCalledTimes(10);

    const worker = fakeWorker();
    const late = vi.fn();
    const stopLate = startTicks(() => worker, late, 100);
    worker.dispatchEvent(new Event('error'));
    expect(worker.terminate).toHaveBeenCalled();
    vi.advanceTimersByTime(500);
    expect(late).toHaveBeenCalledTimes(5);
    stopLate();
    vi.advanceTimersByTime(500);
    expect(late).toHaveBeenCalledTimes(5);
  });
});
