// The recorder's frame clock (ruling R23). The offscreen document is a page that is never shown, and Chrome
// throttles a long-hidden page's timers hard (intensive throttling: about once a minute after 5 minutes hidden).
// The document lives on after the first save, so a recording made later would come out a near-frozen clip. A
// dedicated worker's timers aren't throttled that way, so the ticks come from one. Both sides are here so they
// can be tested; ticker.worker.ts is the worker's entry.

/** Page → worker: start ticking every `ms`, or stop. Worker → page: `'tick'`. */
export type TickerCommand = { type: 'start'; ms: number } | { type: 'stop' };

/** The slice of a worker's global scope the ticker uses. */
export type TickerScope = {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  postMessage(message: unknown): void;
};

/** Runs inside the worker: posts `'tick'` every interval between `start` and `stop`. */
export function runTicker(scope: TickerScope): void {
  let timer: ReturnType<typeof setInterval> | undefined;
  scope.addEventListener('message', event => {
    const command = event.data as TickerCommand;
    clearInterval(timer);
    timer = undefined;
    if (command?.type === 'start') timer = setInterval(() => scope.postMessage('tick'), command.ms);
  });
}

/** The slice of a Worker the page side uses. */
export type TickerWorker = {
  addEventListener(type: 'message' | 'error', listener: (event: Event) => void): void;
  postMessage(message: TickerCommand): void;
  terminate(): void;
};

/**
 * Calls `onTick` every `ms`, driven by the worker `createWorker` makes. A worker that can't be made or fails to
 * load falls back to a page timer: a clip that may stutter after a long idle beats no clip. Returns the stop.
 */
export function startTicks(createWorker: () => TickerWorker, onTick: () => void, ms: number): () => void {
  let stopped = false;
  let worker: TickerWorker | null = null;
  let fallback: ReturnType<typeof setInterval> | undefined;

  const useTimer = (error: unknown) => {
    console.error('Design Curation: the frame clock worker failed; using a page timer', error);
    worker?.terminate();
    worker = null;
    if (!stopped && fallback === undefined) fallback = setInterval(onTick, ms);
  };

  try {
    const made = createWorker();
    worker = made;
    made.addEventListener('message', () => {
      if (!stopped && worker === made) onTick();
    });
    made.addEventListener('error', useTimer);
    made.postMessage({ type: 'start', ms });
  } catch (error) {
    useTimer(error);
  }

  return () => {
    stopped = true;
    worker?.terminate();
    worker = null;
    clearInterval(fallback);
  };
}
