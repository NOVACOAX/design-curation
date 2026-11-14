// The "Design Curation" app in /Applications. Opening it starts the server if it isn't running
// (with auto-stop on), then opens the installed Chrome app. Chrome's own app is moved into a
// `.noindex` folder so Spotlight and Launchpad show only this one.
//
// Run: pnpm run install-launcher            (again after moving the repo or changing Node)
//      pnpm run install-launcher --remove   (puts Chrome's app back)
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { HOST, PORT, REPO_ROOT } from '../src/core/config.ts';
import type { Exec } from './setup.ts';

export const LAUNCHER_ID = 'local.design-curation.launcher';
export const APP_NAME = 'Design Curation';
const APP_URL = `http://${HOST}:${PORT}/`;
const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export interface LauncherPaths {
  launcher: string;
  /** Where Chrome puts its app for the PWA. */
  strayShim: string;
  /** Where it lives once hidden: Spotlight skips any folder ending in `.noindex`. */
  hiddenShim: string;
  log: string;
  trash: string;
}

export function launcherPaths(home: string = os.homedir(), appsDir = '/Applications'): LauncherPaths {
  return {
    launcher: path.join(appsDir, `${APP_NAME}.app`),
    strayShim: path.join(home, 'Applications', 'Chrome Apps.localized', `${APP_NAME}.app`),
    hiddenShim: path.join(home, 'Library', 'Application Support', APP_NAME, 'Chrome App.noindex', `${APP_NAME}.app`),
    log: path.join(home, 'Library', 'Logs', APP_NAME, 'server.log'),
    trash: path.join(home, '.Trash'),
  };
}

export const shQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** Opened from Finder, an app gets a bare PATH; capture needs ffmpeg and yt-dlp, so the shell's PATH is kept. */
const BAKED_ENV = ['PATH', 'DC_LIBRARY_DIR', 'DC_PROFILE_DIR', 'DC_YTDLP'] as const;

/** Drops the entries `pnpm run` adds for the duration of a script, and repeats. */
export function cleanPath(value: string): string {
  const keep = value.split(':').filter(dir => dir && !dir.endsWith('node_modules/.bin') && !dir.includes('node-gyp-bin'));
  return [...new Set(keep)].join(':');
}

export function launcherScript({ node, repo, env }: { node: string; repo: string; env: NodeJS.ProcessEnv }): string {
  const value = (key: string) => (key === 'PATH' ? cleanPath(env[key]!) : env[key]!);
  const exports = BAKED_ENV.filter(key => env[key]).map(key => `export ${key}=${shQuote(value(key))}`);
  return [
    '#!/bin/sh',
    `# Written by \`pnpm run install-launcher\`. Runs ${repo}/scripts/launch.ts.`,
    ...exports,
    `exec ${shQuote(node)} --disable-warning=ExperimentalWarning ${shQuote(path.join(repo, 'scripts', 'launch.ts'))}`,
    '',
  ].join('\n');
}

export function infoPlist(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key>
  <string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${LAUNCHER_ID}</string>
  <key>CFBundleExecutable</key>
  <string>launch</string>
  <key>CFBundleIconFile</key>
  <string>app.icns</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
`;
}

const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

async function plistString(bundle: string, key: string): Promise<string | null> {
  try {
    const xml = await fs.readFile(path.join(bundle, 'Contents', 'Info.plist'), 'utf8');
    return new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** True when `bundle` is Chrome's app for this server. */
const isOurShim = async (bundle: string): Promise<boolean> => (await plistString(bundle, 'CrAppModeShortcutURL')) === APP_URL;

/**
 * Moves Chrome's app into the hidden folder. Chrome may write a fresh copy back to Chrome Apps
 * (after an update or a reinstall), so the launcher calls this on every open.
 * Resolves true when something was moved.
 */
export async function hideShim(paths: LauncherPaths): Promise<boolean> {
  if (!(await isOurShim(paths.strayShim))) return false;
  // The older hidden copy is Chrome-generated and superseded by the one Chrome just wrote.
  await fs.rm(paths.hiddenShim, { recursive: true, force: true });
  await fs.mkdir(path.dirname(paths.hiddenShim), { recursive: true });
  await fs.rename(paths.strayShim, paths.hiddenShim);
  return true;
}

async function moveToTrash(file: string, trash: string): Promise<void> {
  await fs.mkdir(trash, { recursive: true });
  let target = path.join(trash, path.basename(file));
  if (await exists(target)) target = path.join(trash, `${path.basename(file, '.app')} ${Date.now()}.app`);
  await fs.rename(file, target);
}

const quiet = async (exec: Exec, cmd: string, args: string[]): Promise<void> => {
  await exec(cmd, args).catch(() => undefined);
};

export async function installLauncher({ paths, node, repo, env, exec }: {
  paths: LauncherPaths; node: string; repo: string; env: NodeJS.ProcessEnv; exec: Exec;
}): Promise<void> {
  const shim = (await isOurShim(paths.strayShim)) ? paths.strayShim : (await isOurShim(paths.hiddenShim)) ? paths.hiddenShim : null;
  if (!shim) {
    throw new Error(`Chrome's app for ${APP_URL} was not found. Install the app from Chrome first (open ${APP_URL} → Install), then run this again.`);
  }
  if ((await exists(paths.launcher)) && (await plistString(paths.launcher, 'CFBundleIdentifier')) !== LAUNCHER_ID) {
    throw new Error(`${paths.launcher} exists and is not the Design Curation launcher; move it away first.`);
  }

  // Built beside the target, then swapped in, so a failure never leaves half an app.
  const staging = `${paths.launcher}.new`;
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(path.join(staging, 'Contents', 'MacOS'), { recursive: true });
  await fs.mkdir(path.join(staging, 'Contents', 'Resources'), { recursive: true });
  await fs.writeFile(path.join(staging, 'Contents', 'Info.plist'), infoPlist());
  await fs.writeFile(path.join(staging, 'Contents', 'MacOS', 'launch'), launcherScript({ node, repo, env }), { mode: 0o755 });
  await fs.copyFile(path.join(shim, 'Contents', 'Resources', 'app.icns'), path.join(staging, 'Contents', 'Resources', 'app.icns'));
  await fs.rm(paths.launcher, { recursive: true, force: true });
  await fs.rename(staging, paths.launcher);

  await hideShim(paths);

  // An ad-hoc signature keeps Gatekeeper and Launch Services happy with a locally built app.
  await quiet(exec, 'codesign', ['--force', '--sign', '-', paths.launcher]);
  await quiet(exec, LSREGISTER, ['-f', paths.launcher]);
  await quiet(exec, LSREGISTER, ['-f', paths.hiddenShim]);
  await quiet(exec, 'mdimport', [paths.launcher]);
}

export async function removeLauncher({ paths, exec }: { paths: LauncherPaths; exec: Exec }): Promise<void> {
  if ((await plistString(paths.launcher, 'CFBundleIdentifier')) === LAUNCHER_ID) {
    await quiet(exec, LSREGISTER, ['-u', paths.launcher]);
    await moveToTrash(paths.launcher, paths.trash);
  }
  if ((await isOurShim(paths.hiddenShim)) && !(await exists(paths.strayShim))) {
    await fs.mkdir(path.dirname(paths.strayShim), { recursive: true });
    await fs.rename(paths.hiddenShim, paths.strayShim);
    await quiet(exec, LSREGISTER, ['-f', paths.strayShim]);
  }
}

async function main(): Promise<void> {
  const execFileAsync = promisify(execFile);
  const exec: Exec = (cmd, args) => execFileAsync(cmd, args, { encoding: 'utf8' });
  const paths = launcherPaths();
  try {
    if (process.argv.includes('--remove')) {
      await removeLauncher({ paths, exec });
      console.log(`Removed ${paths.launcher} (it's in the Trash) and put Chrome's app back in Chrome Apps.`);
      return;
    }
    await installLauncher({ paths, node: process.execPath, repo: REPO_ROOT, env: process.env, exec });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
  console.log(`✓ ${paths.launcher}
  Opening it starts the server if needed, then opens the app.
  The server stops itself 2 minutes after the last app window closes, unless a capture is running.
  Chrome's own app now lives in ${path.dirname(paths.hiddenShim)}, out of Spotlight.
  Server log: ${paths.log}`);
}

if (import.meta.main) await main();
