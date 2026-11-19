// The frame clock's worker (see ticker.ts). Vite builds it as its own file from recorder.ts's `new Worker(new URL(…))`.
import { runTicker } from './ticker.ts';
import type { TickerScope } from './ticker.ts';

runTicker(self as unknown as TickerScope);
