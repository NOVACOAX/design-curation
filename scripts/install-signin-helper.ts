// Installs "/Applications/Design Curation Sign-In.app", an AppleScript applet that receives
// design-curation-signin:// links (macOS delivers them as an Apple Event, which a shell script can't read)
// and runs scripts/signin-helper.ts with the link, in the background.
//
// Run: pnpm run install-signin-helper            (again after moving the repo or changing Node)
//      pnpm run install-signin-helper --remove   (moves the app to the Trash; the config and profile stay)
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { REPO_ROOT } from '../src/core/config.ts';
import type { Exec } from './setup.ts';
import { CONFIG_FILE, SCHEME, promptConfig, readConfig } from './signin-helper.ts';

export const HELPER_ID = 'local.design-curation.signin';
export const HELPER_NAME = 'Design Curation Sign-In';
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export interface HelperPaths {
  app: string;
  log: string;
  trash: string;
}

export function helperPaths(home: string = os.homedir(), appsDir = '/Applications'): HelperPaths {
  return {
    app: path.join(appsDir, `${HELPER_NAME}.app`),
    log: path.join(home, 'Library', 'Logs', 'Design Curation', 'signin.log'),
    trash: path.join(home, '.Trash'),
  };
}

/** Single-quotes `value` for /bin/sh. */
export const shQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

const appleString = (text: string): string => `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;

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
    `\tdisplay dialog ${appleString('Design Curation opens this app when you click "Sign in on your Mac" on a ref that needs a sign-in. There is nothing to do here.')} buttons {"OK"} default button 1 with title ${appleString(HELPER_NAME)}`,
    'end run',
    '',
  ].join('\n');
}

/** Where the applet is built before it's swapped in. osacompile picks the output type from the extension. */
export const stagingPath = (paths: HelperPaths): string =>
  path.join(path.dirname(paths.app), `.${HELPER_NAME}.staging.app`);

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

async function bundleId(app: string): Promise<string | null> {
  try {
    const xml = await fs.readFile(path.join(app, 'Contents', 'Info.plist'), 'utf8');
    return /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1] ?? null;
  } catch {
    return null;
  }
}

const quiet = async (exec: Exec, cmd: string, args: string[]): Promise<void> => {
  await exec(cmd, args).catch(() => undefined);
};

export async function installHelper({ paths, node, repo, exec }: {
  paths: HelperPaths; node: string; repo: string; exec: Exec;
}): Promise<void> {
  if ((await exists(paths.app)) && (await bundleId(paths.app)) !== HELPER_ID) {
    throw new Error(`${paths.app} exists and is not the Design Curation Sign-In helper; move it away first.`);
  }
  await fs.mkdir(path.dirname(paths.log), { recursive: true });

  // Built beside the target, then swapped in, so a failure never leaves half an app.
  const staging = stagingPath(paths);
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-signin-applet-'));
  try {
    await fs.rm(staging, { recursive: true, force: true });
    const source = path.join(scratch, 'helper.applescript');
    await fs.writeFile(source, appletSource({ node, repo, log: paths.log }));
    await exec('osacompile', ['-o', staging, source]);

    const plist = path.join(staging, 'Contents', 'Info.plist');
    const urlTypes = [{ CFBundleURLName: HELPER_NAME, CFBundleURLSchemes: [SCHEME] }];
    await exec('plutil', ['-replace', 'CFBundleIdentifier', '-string', HELPER_ID, plist]);
    await exec('plutil', ['-replace', 'CFBundleURLTypes', '-json', JSON.stringify(urlTypes), plist]);
    await exec('plutil', ['-replace', 'LSUIElement', '-bool', 'YES', plist]);
    // Editing Info.plist breaks osacompile's signature; an ad-hoc one keeps Launch Services happy.
    await quiet(exec, 'codesign', ['--force', '--sign', '-', staging]);

    await fs.rm(paths.app, { recursive: true, force: true });
    await fs.rename(staging, paths.app);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(scratch, { recursive: true, force: true });
  }
  await quiet(exec, LSREGISTER, ['-f', paths.app]);
}

/** Moves the helper to the Trash. Resolves false when there was no helper to remove. */
export async function removeHelper({ paths, exec }: { paths: HelperPaths; exec: Exec }): Promise<boolean> {
  if ((await bundleId(paths.app)) !== HELPER_ID) return false;
  await quiet(exec, LSREGISTER, ['-u', paths.app]);
  await fs.mkdir(paths.trash, { recursive: true });
  let target = path.join(paths.trash, path.basename(paths.app));
  if (await exists(target)) target = path.join(paths.trash, `${HELPER_NAME} ${Date.now()}.app`);
  await fs.rename(paths.app, target);
  return true;
}

async function main(): Promise<void> {
  const execFileAsync = promisify(execFile);
  const exec: Exec = (cmd, args) => execFileAsync(cmd, args, { encoding: 'utf8' });
  const paths = helperPaths();
  try {
    if (process.argv.includes('--remove')) {
      const removed = await removeHelper({ paths, exec });
      console.log(removed
        ? `Moved ${paths.app} to the Trash. The config (${CONFIG_FILE}) and the sign-in profile stay.`
        : `No Design Curation Sign-In helper at ${paths.app}.`);
      return;
    }
    await installHelper({ paths, node: process.execPath, repo: REPO_ROOT, exec });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  console.log(`✓ ${paths.app}
  It opens ${SCHEME}:// links from the app's "Sign in on your Mac" button.
  Log: ${paths.log}`);
  if (!(await readConfig().then(() => true, () => false))) {
    console.log('\nNo server and token saved yet.');
    await promptConfig();
  }
}

if (import.meta.main) await main();
