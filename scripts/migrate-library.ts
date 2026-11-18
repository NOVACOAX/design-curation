// Copies the Mac's library/ to the server, then checks that both sides have the same number of refs.
// The search index isn't copied: the server rebuilds it when it starts.
// Stop the container first (ssh <server> docker stop design-curation), so nothing writes while it copies.
//
// Run: pnpm run migrate-library
import fs from 'node:fs/promises';
import path from 'node:path';
import { paths } from '../src/core/config.ts';
import { CONTAINER, askServer, countRefMd, dockerCommand, onServer, readServerEnv, rsyncLibraryArgs } from './deploy.ts';
import { run, shQuote } from './shell.ts';

/** Refs in a local library: folders under refs/ that hold a ref.md. */
async function countLocalRefs(library: string): Promise<number> {
  const refs = path.join(library, 'refs');
  const dirs = await fs.readdir(refs).catch(() => [] as string[]);
  const found = await Promise.all(dirs.map(dir => fs.access(path.join(refs, dir, 'ref.md')).then(() => 1, () => 0)));
  return found.reduce<number>((sum, n) => sum + n, 0);
}

async function main(): Promise<void> {
  const env = readServerEnv();
  const state = (await askServer(env, `docker inspect --format '{{.State.Running}}' ${shQuote(CONTAINER)}`).catch(() => 'missing')).trim();
  if (state === 'true') {
    throw new Error(`The ${CONTAINER} container is running. Stop it first: ssh ${env.ssh} ${dockerCommand(['stop', CONTAINER])}`);
  }

  const library = paths().library;
  const local = await countLocalRefs(library);
  console.log(`→ Copying ${library} (${local} refs) to ${env.ssh}:${env.remoteDir}/library/`);
  await onServer(env, `mkdir -p ${shQuote(`${env.remoteDir}/library`)}`);
  await run('rsync', rsyncLibraryArgs(env, library), { live: true });

  const listing = await onServer(env, `ls -1 ${shQuote(`${env.remoteDir}/library/refs`)}/*/ref.md 2>/dev/null || true`);
  const remote = countRefMd(listing);
  if (remote !== local) throw new Error(`The counts differ: ${local} refs here, ${remote} on the server.`);
  console.log(`✓ ${remote} refs on both sides. Start the container: ssh ${env.ssh} ${dockerCommand(['start', CONTAINER])}`);
}

if (import.meta.main) {
  await main().catch(error => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
