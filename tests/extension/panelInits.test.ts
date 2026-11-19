import { describe, expect, test } from 'vitest';
import { registerPanelInit, takePanelInit } from '../../extension/src/background/panelInits.ts';
import type { SessionArea } from '../../extension/src/background/panelInits.ts';
import type { PanelInit } from '../../extension/src/shared/messages.ts';

function fakeArea(): SessionArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get(key) {
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

const NONCE = '0b7c7f0e-6c2a-4c55-9f0e-3a1d2b4c5d6e';
const init: PanelInit = { kind: 'page', tabUrl: 'https://example.com/', pageTitle: 'Example', url: 'https://example.com/' };

describe('panel inits', () => {
  test('hands an init out once, to the tab that registered it', async () => {
    const area = fakeArea();
    expect(await registerPanelInit(area, NONCE, init, 7)).toBe(true);
    expect(await takePanelInit(area, NONCE, 7)).toEqual(init);
    expect(await takePanelInit(area, NONCE, 7)).toBeNull();
    expect(area.data.size).toBe(0);
  });

  test('refuses another tab, an unknown nonce, and a nonce too short to be ours', async () => {
    const area = fakeArea();
    await registerPanelInit(area, NONCE, init, 7);
    expect(await takePanelInit(area, NONCE, 8)).toBeNull();
    // The attempt used it up.
    expect(await takePanelInit(area, NONCE, 7)).toBeNull();
    expect(await takePanelInit(area, 'f'.repeat(36), 7)).toBeNull();
    expect(await registerPanelInit(area, 'short', init, 7)).toBe(false);
    expect(await takePanelInit(area, undefined, 7)).toBeNull();
  });
});
