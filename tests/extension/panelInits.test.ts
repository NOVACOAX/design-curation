import { describe, expect, test } from 'vitest';
import { dropCarry, registerPanelInit, storeCarry, takeCarry, takePanelInit, takeSaveInit, withCarry } from '../../extension/src/background/panelInits.ts';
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

describe('carried notes (a panel replaced by a snapshot or recording)', () => {
  const imageInit: PanelInit = { kind: 'image', tabUrl: 'https://example.com/', pageTitle: 'Example', captureId: 'snap-1', mime: 'image/png' };
  const carry = { note: 'the hover state', category: 'app' as const, for: 'image' as const };

  test("the tab's next panel of the replacement kind gets the notes and category, once", async () => {
    const area = fakeArea();
    await storeCarry(area, 7, carry);
    await registerPanelInit(area, NONCE, imageInit, 7);
    expect(await takePanelInit(area, NONCE, 7)).toEqual({ ...imageInit, carry: { note: 'the hover state', category: 'app' } });
    const next = '1b7c7f0e-6c2a-4c55-9f0e-3a1d2b4c5d6e';
    await registerPanelInit(area, next, imageInit, 7);
    expect(await takePanelInit(area, next, 7)).toEqual(imageInit);
  });

  test('another tab, or a panel of another kind, does not get it; the other kind uses it up', async () => {
    const area = fakeArea();
    await storeCarry(area, 7, carry);
    await registerPanelInit(area, NONCE, imageInit, 8);
    expect(await takePanelInit(area, NONCE, 8)).toEqual(imageInit);

    await registerPanelInit(area, NONCE, init, 7);
    expect(await takePanelInit(area, NONCE, 7)).toEqual(init);
    expect(await takeCarry(area, 7)).toBeNull();
  });

  test('a replacement that fails drops it', async () => {
    const area = fakeArea();
    await storeCarry(area, 7, carry);
    await dropCarry(area, 7);
    await registerPanelInit(area, NONCE, imageInit, 7);
    expect(await takePanelInit(area, NONCE, 7)).toEqual(imageInit);
  });

  test('notes kept more than 3 minutes ago are stale: ignored and thrown away', async () => {
    const area = fakeArea();
    await storeCarry(area, 7, carry, 0);
    expect(await takeCarry(area, 7, 3 * 60_000 - 1)).toEqual(carry);
    await storeCarry(area, 7, carry, 0);
    expect(await takeCarry(area, 7, 3 * 60_000 + 1)).toBeNull();
    expect(area.data.has('carry:7')).toBe(false);
    // One kept without a time can't be dated, so it is stale too.
    area.data.set('carry:7', carry);
    expect(await takeCarry(area, 7, 1)).toBeNull();
  });

  test('withCarry merges only into the kind the carry was for', () => {
    expect(withCarry(imageInit, null)).toBe(imageInit);
    expect(withCarry(imageInit, { ...carry, for: 'recording' })).toBe(imageInit);
    expect(withCarry({ ...imageInit, kind: 'recording' }, { ...carry, for: 'recording' }).carry).toEqual({ note: 'the hover state', category: 'app' });
  });
});

describe('save.html inits', () => {
  test('are handed out once by capture ID', async () => {
    const area = fakeArea();
    const recording: PanelInit = { kind: 'recording', tabUrl: 'https://example.com/', pageTitle: 'E', captureId: 'rec-1', mime: 'video/mp4' };
    await area.set({ 'save:rec-1': recording });
    expect(await takeSaveInit(area, 'rec-1')).toEqual(recording);
    expect(await takeSaveInit(area, 'rec-1')).toBeNull();
    expect(await takeSaveInit(area, '')).toBeNull();
  });
});
