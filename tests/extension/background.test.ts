import { describe, expect, test, vi } from 'vitest';

const sweepMedia = vi.fn(async () => {});
vi.mock('../../extension/src/shared/mediaStore.ts', () => ({ sweepMedia }));

const event = () => ({ addListener: vi.fn() });

describe('service worker', () => {
  test('sweeps leftover media whenever it loads, not only on install or browser start', async () => {
    vi.stubGlobal('chrome', {
      runtime: { onInstalled: event(), onStartup: event(), onMessage: event(), getURL: (p: string) => p },
      contextMenus: { onClicked: event() },
      commands: { onCommand: event() },
      tabs: { onRemoved: event(), onUpdated: event() },
      storage: { session: {} },
    });
    await import('../../extension/src/background/main.ts');
    // Chrome on a Mac runs for weeks: the worker module loading again is the moment that recurs.
    expect(sweepMedia).toHaveBeenCalledTimes(1);
  });
});
