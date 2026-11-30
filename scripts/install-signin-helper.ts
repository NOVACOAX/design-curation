// Installs what opens design-curation-signin:// links (the app's "Sign in" button) and runs
// scripts/signin-helper.ts with the link, in the background.
//   macOS: "/Applications/Design Curation Sign-In.app", an AppleScript applet (links arrive as an Apple Event,
//          which a shell script can't read).
//   Windows: a per-user registry entry and a hidden VBScript (new, and not yet tested on a real Windows machine).
//
// Run: pnpm run install-signin-helper            (again after moving the repo or changing Node)
//      pnpm run install-signin-helper --remove   (removes it; the config and profile stay)
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { REPO_ROOT } from '../src/core/config.ts';
import {
  appDirs, appleString, appletStaging, installApplet, registerSchemeCalls, removeApplet, unregisterSchemeCall, vbsLauncher,
} from './platform.ts';
import type { Exec } from './setup.ts';
import { shQuote } from './shell.ts';
import { CONFIG_FILE, SCHEME, promptConfig, readConfig } from './signin-helper.ts';

export { shQuote };

export const HELPER_ID = 'local.design-curation.signin';
export const HELPER_NAME = 'Design Curation Sign-In';

export interface HelperPaths {
  app: string;
  /** Windows only: the script the registry entry runs. */
  vbs: string;
  log: string;
  trash: string;
}

export function helperPaths(home: string = os.homedir(), appsDir = '/Applications', platform: NodeJS.Platform = process.platform): HelperPaths {
  if (platform === 'win32') {
    const dirs = appDirs('win32', process.env, home);
    return { app: '', vbs: path.win32.join(dirs.support, 'signin.vbs'), log: path.win32.join(dirs.logs, 'signin.log'), trash: '' };
  }
  return {
    app: path.join(appsDir, `${HELPER_NAME}.app`),
    vbs: '',
    log: path.join(home, 'Library', 'Logs', 'Design Curation', 'signin.log'),
    trash: path.join(home, '.Trash'),
  };
}

/**
 * The applet's AppleScript. The helper runs in the background (`&`, output to the log), so the applet
 * quits at once instead of sitting in the Dock until the sign-in window closes.
 */
export function appletSource({ node, repo, log }: { node: string; repo: string; log: string }): string {
  const command = `${shQuote(node)} --disable-warning=ExperimentalWarning ${shQuote(path.join(repo, 'scripts', 'signin-helper.ts'))} `;
  const tail = ` >> ${shQuote(log)} 2>&1 &`;
  return [
    'on open location theURL',
    `\tdo shell script ${appleString(command)} & quoted form of theURL & ${appleString(tail)}`,
    'end open location',
    '',
    'on run',
    `\tdisplay dialog ${appleString('Design Curation opens this app when you click "Sign in" on a ref that needs a sign-in. There is nothing to do here.')} buttons {"OK"} default button 1 with title ${appleString(HELPER_NAME)}`,
    'end run',
    '',
  ].join('\n');
}

/** Where the applet is built before it's swapped in. */
export const stagingPath = (paths: HelperPaths): string => appletStaging(paths.app);

export async function installHelper({ paths, node, repo, exec, env = process.env, platform = process.platform }: {
  paths: HelperPaths; node: string; repo: string; exec: Exec; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform;
}): Promise<void> {
  if (platform === 'win32') {
    await fs.mkdir(path.win32.dirname(paths.log), { recursive: true });
    await fs.mkdir(path.win32.dirname(paths.vbs), { recursive: true });
    const script = path.win32.join(repo, 'scripts', 'signin-helper.ts');
    await fs.writeFile(paths.vbs, vbsLauncher({ node, script, env, log: paths.log, passLink: true }));
    for (const args of registerSchemeCalls({ scheme: SCHEME, label: HELPER_NAME, vbs: paths.vbs })) await exec('reg', args);
    return;
  }
  await fs.mkdir(path.dirname(paths.log), { recursive: true });
  await installApplet({ app: paths.app, id: HELPER_ID, name: HELPER_NAME, scheme: SCHEME, source: appletSource({ node, repo, log: paths.log }) }, exec);
}

/** Removes the helper (macOS: to the Trash). Resolves false when there was no helper to remove. */
export async function removeHelper({ paths, exec, platform = process.platform }: { paths: HelperPaths; exec: Exec; platform?: NodeJS.Platform }): Promise<boolean> {
  if (platform === 'win32') {
    const removed = await exec('reg', unregisterSchemeCall(SCHEME)).then(() => true, () => false);
    await fs.rm(paths.vbs, { force: true });
    return removed;
  }
  return removeApplet({ app: paths.app, id: HELPER_ID }, exec, paths.trash);
}

async function main(): Promise<void> {
  const execFileAsync = promisify(execFile);
  // `reg` is a real program; it gets its arguments as they are.
  const exec: Exec = (cmd, args) => execFileAsync(cmd, args, { encoding: 'utf8' });
  const paths = helperPaths();
  const where = process.platform === 'win32' ? `the ${SCHEME}:// link handler` : paths.app;
  try {
    if (process.argv.includes('--remove')) {
      const removed = await removeHelper({ paths, exec });
      console.log(removed
        ? `Removed ${where}. The config (${CONFIG_FILE}) and the sign-in profile stay.`
        : `No Design Curation Sign-In helper was installed.`);
      return;
    }
    await installHelper({ paths, node: process.execPath, repo: REPO_ROOT, exec });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  console.log(`✓ ${where}
  It opens ${SCHEME}:// links from the app's "Sign in" button.
  Log: ${paths.log}`);
  if (!(await readConfig().then(() => true, () => false))) {
    console.log('\nNo server and token saved yet.');
    await promptConfig();
  }
}

if (import.meta.main) await main();
