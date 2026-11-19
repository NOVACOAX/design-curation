import { describe, expect, test, vi } from 'vitest';
import { routeMessage } from '../../extension/src/background/router.ts';
import type { RouterDeps, Sender } from '../../extension/src/background/router.ts';
import type { RecordingResult } from '../../extension/src/shared/messages.ts';

const BASE = 'chrome-extension://abcdefghijklmnop/';

function deps(): RouterDeps & { [K in keyof RouterDeps]: ReturnType<typeof vi.fn> } {
  return {
    extensionUrl: vi.fn((path: string) => `${BASE}${path}`),
    openOptions: vi.fn(),
    registerPanel: vi.fn(async () => true),
    snapshot: vi.fn(async () => ({ ok: true as const, captureId: 'c', mime: 'image/png' as const, fileName: 'f.png' })),
    notify: vi.fn(),
    startRecording: vi.fn(async () => ({ ok: true as const })),
    stopRecording: vi.fn(async () => {}),
    recordingFinished: vi.fn(async () => {}),
    storeCarry: vi.fn(async () => {}),
    dropCarry: vi.fn(async () => {}),
    takePanelInit: vi.fn(async () => null),
    popupAction: vi.fn(),
    ensureOffscreen: vi.fn(async () => {}),
    logged: vi.fn(),
  } as never;
}

const tab = (extra: Partial<chrome.tabs.Tab> = {}) => ({ id: 7, url: 'https://example.com/', title: 'Example', windowId: 1, ...extra }) as chrome.tabs.Tab;
const contentScript: Sender = { tab: tab(), url: 'https://example.com/' };
const panel: Sender = { tab: tab(), url: `${BASE}panel.html#0b7c7f0e-6c2a-4c55-9f0e-3a1d2b4c5d6e` };
const offscreen: Sender = { url: `${BASE}offscreen.html` };
const popup: Sender = { url: `${BASE}popup.html` };
const otherExtension: Sender = { tab: tab(), url: 'chrome-extension://zzzzzzzzzzzzzzzz/panel.html#x' };
const noTabId: Sender = { tab: tab({ id: undefined }), url: 'https://example.com/' };

const result: RecordingResult = { ok: true, captureId: 'rec-1', mime: 'video/mp4', fileName: 'r.mp4', durationMs: 3000, reason: 'stop' };
const carry = { type: 'panel-carry' as const, for: 'image' as const, note: 'n', category: 'web' as const };
const recordStart = { type: 'record-start' as const, rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 100, height: 100 }, dpr: 1, host: 'example.com' };
const snapshot = { type: 'snapshot' as const, rect: { x: 0, y: 0, width: 10, height: 10 }, viewport: { width: 100, height: 100 } };

describe('routeMessage: who may send what', () => {
  test('panel-carry: only the panel page (this extension’s panel.html) framed in a tab', async () => {
    for (const sender of [contentScript, offscreen, popup, otherExtension, { url: panel.url }, { tab: tab({ id: undefined }), url: panel.url }]) {
      const d = deps();
      const respond = vi.fn();
      expect(routeMessage(carry, sender, respond, d), JSON.stringify(sender)).toBeUndefined();
      expect(d.storeCarry).not.toHaveBeenCalled();
      expect(respond).not.toHaveBeenCalled();
    }
    const d = deps();
    const respond = vi.fn();
    expect(routeMessage(carry, panel, respond, d)).toBe(true);
    expect(d.storeCarry).toHaveBeenCalledWith(7, { for: 'image', note: 'n', category: 'web' });
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ ok: true }));
  });

  test('record-finished: only the offscreen document', () => {
    for (const sender of [contentScript, panel, popup, { url: `${BASE}offscreen.html?x` }, {}]) {
      const d = deps();
      routeMessage({ type: 'record-finished', tabId: 7, result }, sender, vi.fn(), d);
      expect(d.recordingFinished, JSON.stringify(sender)).not.toHaveBeenCalled();
    }
    const d = deps();
    routeMessage({ type: 'record-finished', tabId: 7, result }, offscreen, vi.fn(), d);
    expect(d.recordingFinished).toHaveBeenCalledWith(7, result);
    expect(d.logged).toHaveBeenCalled();
  });

  test('record-start: only a sender in a tab, and only for that tab', async () => {
    for (const sender of [offscreen, popup, noTabId, {}]) {
      const d = deps();
      const respond = vi.fn();
      expect(routeMessage(recordStart, sender, respond, d)).toBeUndefined();
      expect(d.startRecording).not.toHaveBeenCalled();
    }
    const d = deps();
    const respond = vi.fn();
    expect(routeMessage(recordStart, contentScript, respond, d)).toBe(true);
    expect(d.startRecording).toHaveBeenCalledWith({ id: 7, url: 'https://example.com/', title: 'Example' }, recordStart);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ ok: true }));
  });

  test('snapshot: only a sender in a tab, of its own tab', async () => {
    for (const sender of [offscreen, popup, noTabId, {}]) {
      const d = deps();
      expect(routeMessage(snapshot, sender, vi.fn(), d)).toBeUndefined();
      expect(d.snapshot).not.toHaveBeenCalled();
    }
    const d = deps();
    const respond = vi.fn();
    expect(routeMessage(snapshot, contentScript, respond, d)).toBe(true);
    expect(d.snapshot).toHaveBeenCalledWith(contentScript.tab, snapshot.rect, snapshot.viewport);
    await vi.waitFor(() => expect(respond).toHaveBeenCalled());
  });

  test('record-stop, carry-drop, notify and panel-register: only a sender in a tab', () => {
    const tabless = [offscreen, popup, noTabId];
    for (const sender of tabless) {
      const d = deps();
      routeMessage({ type: 'record-stop', reason: 'stop' }, sender, vi.fn(), d);
      routeMessage({ type: 'carry-drop' }, sender, vi.fn(), d);
      expect(routeMessage({ type: 'panel-register', nonce: 'n', init: { kind: 'page', tabUrl: '', pageTitle: '' } }, sender, vi.fn(), d)).toBeUndefined();
      expect(d.stopRecording).not.toHaveBeenCalled();
      expect(d.dropCarry).not.toHaveBeenCalled();
      expect(d.registerPanel).not.toHaveBeenCalled();
    }
    for (const sender of [offscreen, popup]) {
      const d = deps();
      routeMessage({ type: 'notify', message: 'hi' }, sender, vi.fn(), d);
      expect(d.notify).not.toHaveBeenCalled();
    }
    const d = deps();
    routeMessage({ type: 'record-stop', reason: 'escape' }, contentScript, vi.fn(), d);
    routeMessage({ type: 'carry-drop' }, contentScript, vi.fn(), d);
    routeMessage({ type: 'notify', message: 'hi' }, contentScript, vi.fn(), d);
    expect(routeMessage({ type: 'panel-register', nonce: 'n', init: { kind: 'page', tabUrl: '', pageTitle: '' } }, contentScript, vi.fn(), d)).toBe(true);
    expect(d.stopRecording).toHaveBeenCalledWith(7, 'escape');
    expect(d.dropCarry).toHaveBeenCalledWith(7);
    expect(d.notify).toHaveBeenCalledWith('hi');
    expect(d.registerPanel).toHaveBeenCalledWith('n', { kind: 'page', tabUrl: '', pageTitle: '' }, 7);
  });

  test('messages for the offscreen document are left to it', () => {
    const d = deps();
    const respond = vi.fn();
    expect(routeMessage({ target: 'offscreen', type: 'record-status' } as never, contentScript, respond, d)).toBeUndefined();
    expect(respond).not.toHaveBeenCalled();
    for (const fn of Object.values(d)) if (fn !== d.extensionUrl) expect(fn).not.toHaveBeenCalled();
  });

  test('panel-init passes the sender’s tab (or none) through; popup-action and ensure-offscreen answer', async () => {
    const d = deps();
    const respond = vi.fn();
    expect(routeMessage({ type: 'panel-init', nonce: 'n' }, panel, respond, d)).toBe(true);
    expect(d.takePanelInit).toHaveBeenCalledWith('n', 7);
    await vi.waitFor(() => expect(respond).toHaveBeenCalledWith({ init: null }));
    routeMessage({ type: 'panel-init', nonce: 'n' }, popup, vi.fn(), d);
    expect(d.takePanelInit).toHaveBeenLastCalledWith('n', undefined);

    const popupRespond = vi.fn();
    expect(routeMessage({ type: 'popup-action', kind: 'page', tabId: 9 }, popup, popupRespond, d)).toBeUndefined();
    expect(d.popupAction).toHaveBeenCalledWith(9, 'page');
    expect(popupRespond).toHaveBeenCalledWith({ ok: true });

    const ensured = vi.fn();
    expect(routeMessage({ type: 'ensure-offscreen' }, panel, ensured, d)).toBe(true);
    await vi.waitFor(() => expect(ensured).toHaveBeenCalledWith({ ok: true }));
  });
});
