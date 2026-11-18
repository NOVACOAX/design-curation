import { serve } from '@hono/node-server';
import { PORT, serverHost } from '../core/config.ts';
import { rebuildIndex } from '../core/searchIndex.ts';
import { captureQueue, resumeUnfinished } from '../capture/pipeline.ts';
import { openSignIn } from '../capture/browser.ts';
import { createApp } from './app.ts';
import { EventHub, startLibraryWatcher } from './events.ts';
import { startIdleStop } from './idleStop.ts';

// DC_AUTO_STOP_GRACE_MS shortens it for testing.
const AUTO_STOP_GRACE_MS = Number(process.env.DC_AUTO_STOP_GRACE_MS) || 2 * 60_000;

try {
  const { count, errors } = await rebuildIndex();
  console.log(`Indexed ${count} refs`);
  for (const { dir, message } of errors) console.error(`Unreadable ref ${dir}: ${message}`);
} catch (error) {
  console.error('Could not rebuild the search index (run `pnpm run reindex`):', error);
}

const events = new EventHub();
captureQueue.on('changed', (id: number) => {
  events.emit({ type: 'ref', id });
  events.emit({ type: 'counts' });
});

// A sign-in window can outlive the app window, and its capture runs once it closes.
let signInsOpen = 0;
const trackedSignIn = async (url: string): Promise<void> => {
  signInsOpen += 1;
  try {
    await openSignIn(url);
  } finally {
    signInsOpen -= 1;
  }
};

const app = createApp({ queue: captureQueue, events, openSignIn: trackedSignIn });

// Set by the launcher app: stop once no app window is open and nothing is being captured.
// Browser tabs and preview panes don't count, so a forgotten one can't keep the server up.
// Started by hand (`pnpm run server`), the server runs until stopped.
const idle = process.env.DC_AUTO_STOP === '1'
  ? startIdleStop({
      isBusy: () => events.appWindows > 0 || captureQueue.running !== null || captureQueue.waiting.length > 0 || signInsOpen > 0,
      graceMs: AUTO_STOP_GRACE_MS,
      checkMs: 5_000,
      onIdle: () => {
        console.log(`${new Date().toISOString()} Nothing open or capturing for ${AUTO_STOP_GRACE_MS / 1000}s; stopping`);
        server.close(() => process.exit(0));
        // Don't wait on a stuck keep-alive connection.
        setTimeout(() => process.exit(0), 10_000).unref();
      },
    })
  : null;

const server = serve({
  fetch: (request, env) => {
    idle?.touch();
    return app.fetch(request, env);
  },
  hostname: serverHost(),
  port: PORT,
}, () => {
  console.log(`Design Curation → http://${serverHost()}:${PORT}`);
  // Only once the port is ours: a second instance must not start captures before it finds out it can't serve.
  startLibraryWatcher(events);
  resumeUnfinished(captureQueue).catch(error => console.error('Could not resume unfinished captures:', error));
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use — is the server already running?`);
    process.exit(1);
  }
  throw error;
});
