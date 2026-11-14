import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../core/config.ts';

export type LibraryEvent = { type: 'ref' | 'family' | 'counts'; id?: number };

/** Fan-out of library changes to the open SSE connections. */
export class EventHub {
  private listeners = new Set<(evt: LibraryEvent) => void>();
  private appListeners = new Set<(evt: LibraryEvent) => void>();

  /** Open subscriptions: every page holds one SSE stream. */
  get size(): number {
    return this.listeners.size;
  }

  /**
   * Subscriptions from the installed app's own window. Only these keep an auto-stopping server up:
   * a forgotten browser tab or a hidden preview pane must not.
   */
  get appWindows(): number {
    return this.appListeners.size;
  }

  subscribe(cb: (evt: LibraryEvent) => void, { appWindow = false }: { appWindow?: boolean } = {}): () => void {
    this.listeners.add(cb);
    if (appWindow) this.appListeners.add(cb);
    return () => {
      this.listeners.delete(cb);
      this.appListeners.delete(cb);
    };
  }

  emit(evt: LibraryEvent): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(evt);
      } catch (error) {
        console.error('Event listener failed:', error);
      }
    }
  }
}

const DEBOUNCE_MS = 300;
const REF_DIR = /^(\d+)-/;

/**
 * Watches the library so writes from the MCP process, and edits by hand, show up live.
 * Returns a function that stops watching.
 */
export function startLibraryWatcher(hub: EventHub): () => void {
  const { library } = paths();
  fs.mkdirSync(library, { recursive: true });

  const refIds = new Set<number>();
  let family = false;
  let timer: NodeJS.Timeout | null = null;

  const flush = (): void => {
    timer = null;
    const ids = [...refIds];
    const familyChanged = family;
    refIds.clear();
    family = false;
    for (const id of ids) hub.emit({ type: 'ref', id });
    if (familyChanged) hub.emit({ type: 'family' });
    hub.emit({ type: 'counts' });
  };

  const watcher = fs.watch(library, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const parts = String(filename).split(path.sep);
    // The index is rewritten on every save; reacting to it would loop.
    if (parts[0]?.startsWith('index.sqlite')) return;
    if (parts[0] === 'refs' && parts[1]) {
      const id = REF_DIR.exec(parts[1])?.[1];
      if (id) refIds.add(Number(id));
    } else if (parts[0] === 'families') {
      family = true;
    }
    timer ??= setTimeout(flush, DEBOUNCE_MS);
  });
  watcher.on('error', error => console.error('Library watcher error:', error));

  return () => {
    watcher.close();
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
