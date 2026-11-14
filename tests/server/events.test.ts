import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventHub, startLibraryWatcher } from '../../src/server/events.ts';
import type { LibraryEvent } from '../../src/server/events.ts';

let tmp: string;
let stop: (() => void) | undefined;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-watch-'));
  process.env.DC_LIBRARY_DIR = tmp;
});
afterEach(async () => {
  stop?.();
  stop = undefined;
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

function collect(hub: EventHub): { events: LibraryEvent[]; next: (match: (e: LibraryEvent) => boolean, ms?: number) => Promise<LibraryEvent> } {
  const events: LibraryEvent[] = [];
  const waiters: { match: (e: LibraryEvent) => boolean; resolve: (e: LibraryEvent) => void }[] = [];
  hub.subscribe(evt => {
    events.push(evt);
    for (const w of [...waiters]) if (w.match(evt)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(evt); }
  });
  return {
    events,
    next: (match, ms = 2000) => new Promise((resolve, reject) => {
      const found = events.find(match);
      if (found) return resolve(found);
      waiters.push({ match, resolve });
      setTimeout(() => reject(new Error(`No matching event in ${ms}ms; saw ${JSON.stringify(events)}`)), ms).unref();
    }),
  };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 150));

test('a ref file written in the library produces a ref event, then counts', async () => {
  await fs.mkdir(path.join(tmp, 'refs', '0007-pause-film'), { recursive: true });
  const hub = new EventHub();
  const seen = collect(hub);
  stop = startLibraryWatcher(hub);
  await settle();
  await fs.writeFile(path.join(tmp, 'refs', '0007-pause-film', 'ref.md'), '---\n---\n');
  expect(await seen.next(e => e.type === 'ref')).toEqual({ type: 'ref', id: 7 });
  await seen.next(e => e.type === 'counts');
});

test('family changes emit family; index.sqlite writes are ignored', async () => {
  await fs.mkdir(path.join(tmp, 'families'), { recursive: true });
  const hub = new EventHub();
  const seen = collect(hub);
  stop = startLibraryWatcher(hub);
  // FSEvents can replay the mkdir above just after start; let that pass before the real check.
  await new Promise(resolve => setTimeout(resolve, 700));
  seen.events.length = 0;
  await fs.writeFile(path.join(tmp, 'index.sqlite'), 'x');
  await fs.writeFile(path.join(tmp, 'index.sqlite-wal'), 'x');
  await new Promise(resolve => setTimeout(resolve, 700));
  expect(seen.events).toEqual([]);
  await fs.writeFile(path.join(tmp, 'families', 'warm.md'), 'x');
  expect(await seen.next(e => e.type === 'family')).toEqual({ type: 'family' });
});

test('stopping the watcher ends the events', async () => {
  await fs.mkdir(path.join(tmp, 'refs', '0001-a'), { recursive: true });
  const hub = new EventHub();
  const seen = collect(hub);
  const off = startLibraryWatcher(hub);
  await settle();
  off();
  await fs.writeFile(path.join(tmp, 'refs', '0001-a', 'ref.md'), 'x');
  await new Promise(resolve => setTimeout(resolve, 700));
  expect(seen.events).toEqual([]);
});

test('EventHub counts its open subscriptions', () => {
  const hub = new EventHub();
  expect(hub.size).toBe(0);
  const off = hub.subscribe(() => {});
  hub.subscribe(() => {});
  expect(hub.size).toBe(2);
  off();
  expect(hub.size).toBe(1);
});

test('EventHub counts app windows apart from other pages', () => {
  const hub = new EventHub();
  const offTab = hub.subscribe(() => {});
  const offApp = hub.subscribe(() => {}, { appWindow: true });
  expect(hub.size).toBe(2);
  expect(hub.appWindows).toBe(1);
  offTab();
  expect(hub.appWindows).toBe(1);
  offApp();
  expect(hub.appWindows).toBe(0);
});
