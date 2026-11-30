import { serve } from '@hono/node-server';
import { PORT, assertSafeToStart, authToken, serverHost } from '../core/config.ts';
import { rebuildIndex } from '../core/searchIndex.ts';
import { captureQueue, resumeUnfinished } from '../capture/pipeline.ts';
import { importCookies } from '../capture/browser.ts';
import { createApp } from './app.ts';
import { EventHub, startLibraryWatcher } from './events.ts';
import { startIdleStop } from './idleStop.ts';

// How long the server waits, with no window open and nothing capturing, before an on-demand server stops.
// DC_AUTO_STOP_GRACE_MS shortens it for testing.
const AUTO_STOP_GRACE_MS = Number(process.env.DC_AUTO_STOP_GRACE_MS) || 2 * 60_000;

const host = serverHost();
const token = authToken();
try {
  assertSafeToStart(host, token);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}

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

const app = createApp({ queue: captureQueue, events, importCookies });

// Set when the server is started on demand (`pnpm run start`, or opening the installed app on this computer):
// stop once no app window or tab is open and nothing is being captured. Started with `pnpm run server`,
// or on a home server, it runs until stopped.
const idle = process.env.DC_AUTO_STOP === '1'
  ? startIdleStop({
      isBusy: () => events.size > 0 || captureQueue.running !== null || captureQueue.waiting.length > 0,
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
    // A health check (the starter waiting for the server, a monitor) isn't someone using the library.
    if (idle && new URL(request.url).pathname !== '/healthz') idle.touch();
    return app.fetch(request, env);
  },
  hostname: host,
  port: PORT,
}, () => {
  console.log(`Design Curation → http://${host}:${PORT} (auth ${token ? 'on' : 'off'}${idle ? ', stops when idle' : ''})`);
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
