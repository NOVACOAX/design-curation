import { afterEach, expect, test, vi } from 'vitest';
import { eventsUrl } from '../../web/src/api.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

const stubDisplayMode = (standalone: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }));

test('the installed app window says so, so it keeps an auto-stopping server up', () => {
  stubDisplayMode(true);
  expect(eventsUrl()).toBe('/api/events?app=1');
});

test('a browser tab or preview pane does not', () => {
  stubDisplayMode(false);
  expect(eventsUrl()).toBe('/api/events');
});
