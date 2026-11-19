import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { BgToContent, ContentToBg } from '../../extension/src/shared/messages.ts';

// The panel never opens: whatever the save, opening it fails.
vi.mock('../../extension/src/content/panelHost.ts', () => ({
  openPanel: vi.fn(async () => {
    throw new Error('the panel frame never loaded');
  }),
  focusPanel: vi.fn(),
  isPanelOpen: vi.fn(() => false),
}));

type Listener = (message: BgToContent, sender: unknown, sendResponse: (reply: unknown) => void) => void;

const sent: ContentToBg[] = [];
let listener: Listener;

beforeAll(async () => {
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage: vi.fn(async (message: ContentToBg) => {
        sent.push(message);
      }),
      onMessage: { addListener: (fn: Listener) => (listener = fn) },
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await import('../../extension/src/content/main.ts');
});

describe('content script', () => {
  test('a panel that fails to open is shown to the user as a notification, and the tab is freed', async () => {
    const replies: unknown[] = [];
    listener({ type: 'start', kind: 'page' }, {}, reply => replies.push(reply));
    expect(replies).toEqual([{ ok: true }]);
    await vi.waitFor(() => expect(sent.filter(m => m.type === 'notify')).toHaveLength(1));
    expect(sent.find(m => m.type === 'notify')).toEqual({ type: 'notify', message: expect.stringMatching(/couldn't open the save panel/i) });

    // Freed: the next save tries again rather than being swallowed by a stuck session.
    listener({ type: 'start', kind: 'link', linkUrl: 'https://example.com/' }, {}, () => {});
    await vi.waitFor(() => expect(sent.filter(m => m.type === 'notify')).toHaveLength(2));
  });
});
