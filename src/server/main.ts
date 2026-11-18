import { serve } from '@hono/node-server';
import { PORT, assertSafeToStart, authToken, serverHost } from '../core/config.ts';
import { rebuildIndex } from '../core/searchIndex.ts';
import { captureQueue, resumeUnfinished } from '../capture/pipeline.ts';
import { importCookies } from '../capture/browser.ts';
import { createApp } from './app.ts';
import { EventHub, startLibraryWatcher } from './events.ts';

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

const server = serve({
  fetch: app.fetch,
  hostname: host,
  port: PORT,
}, () => {
  console.log(`Design Curation → http://${host}:${PORT} (auth ${token ? 'on' : 'off'})`);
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
