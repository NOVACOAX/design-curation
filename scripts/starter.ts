// The "Design Curation Starter": what opens design-curation-start:// links. The installed app follows one
// when it opens and finds no server (see web/src/components/ServerDown.tsx), and the starter runs
// scripts/start.ts, which starts the server with auto-stop on.
//
// macOS: an applet in ~/Library/Application Support/Design Curation (out of the way; opening it by hand
// starts the server and opens the app). Windows: a per-user registry entry and a hidden VBScript.
// Installed by `pnpm run install-local`.
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../src/core/config.ts';
import {
  appDirs, appleString, backgroundCommand, installApplet, registerSchemeCalls, removeApplet, unregisterSchemeCall, vbsLauncher,
} from './platform.ts';
import type { AppDirs } from './platform.ts';
import type { Exec } from './setup.ts';

export const START_SCHEME = 'design-curation-start';
export const STARTER_ID = 'local.design-curation.starter';
export const STARTER_NAME = 'Design Curation Starter';

export type StarterPaths = { app: string; vbs: string; log: string };

export function starterPaths(dirs: AppDirs = appDirs(), platform: NodeJS.Platform = process.platform): StarterPaths {
  const join = platform === 'win32' ? path.win32.join : path.join;
  return {
    app: join(dirs.support, `${STARTER_NAME}.app`),
    vbs: join(dirs.support, 'start.vbs'),
    log: join(dirs.logs, 'starter.log'),
  };
}

/** The applet's AppleScript. Both handlers return at once; the start script runs in the background. */
export function starterAppletSource({ node, repo, env, log }: { node: string; repo: string; env: NodeJS.ProcessEnv; log: string }): string {
  const script = path.join(repo, 'scripts', 'start.ts');
  const onLink = backgroundCommand({ node, script, env, log });
  const onOpen = backgroundCommand({ node, script, args: ['--open'], env, log });
  return [
    'on open location theURL',
    `\tdo shell script ${appleString(onLink)}`,
    'end open location',
    '',
    'on run',
    `\tdo shell script ${appleString(onOpen)}`,
    'end run',
    '',
  ].join('\n');
}

export async function installStarter({ paths, node, repo = REPO_ROOT, env = process.env, exec, platform = process.platform }: {
  paths: StarterPaths; node: string; repo?: string; env?: NodeJS.ProcessEnv; exec: Exec; platform?: NodeJS.Platform;
}): Promise<void> {
  await fs.mkdir(path.dirname(paths.log), { recursive: true });
  if (platform === 'darwin') {
    await installApplet({
      app: paths.app, id: STARTER_ID, name: STARTER_NAME, scheme: START_SCHEME,
      source: starterAppletSource({ node, repo, env, log: paths.log }),
    }, exec);
    return;
  }
  if (platform === 'win32') {
    await fs.mkdir(path.win32.dirname(paths.vbs), { recursive: true });
    const script = path.win32.join(repo, 'scripts', 'start.ts');
    await fs.writeFile(paths.vbs, vbsLauncher({ node, script, env, log: paths.log }));
    for (const args of registerSchemeCalls({ scheme: START_SCHEME, label: STARTER_NAME, vbs: paths.vbs })) await exec('reg', args);
    return;
  }
  throw new Error('The local install supports macOS and Windows. On Linux, run `pnpm run start` yourself or use Docker.');
}

/** Resolves false when there was nothing to remove. */
export async function removeStarter({ paths, exec, platform = process.platform, trash }: {
  paths: StarterPaths; exec: Exec; platform?: NodeJS.Platform; trash?: string;
}): Promise<boolean> {
  if (platform === 'darwin') return removeApplet({ app: paths.app, id: STARTER_ID }, exec, trash);
  if (platform === 'win32') {
    const removed = await exec('reg', unregisterSchemeCall(START_SCHEME)).then(() => true, () => false);
    await fs.rm(paths.vbs, { force: true });
    return removed;
  }
  return false;
}
