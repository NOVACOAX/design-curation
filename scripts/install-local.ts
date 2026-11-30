// Installs Design Curation on this computer (macOS or Windows): the capture browser, the library, the app,
// the starter that runs the server when the app opens, the sign-in helper, and the MCP server for Claude Code.
// Then it starts the server and opens the app in the browser, ready to be installed as an app.
// INSTALL.md walks through everything around it (Node, pnpm, ffmpeg, yt-dlp, a browser).
//
// Run: pnpm run install-local            (again any time; it repairs what's missing)
//      node scripts/install-local.ts     (the same, without pnpm)
//      pnpm run install-local --check    (reports what's installed, changes nothing)
//      pnpm run install-local --no-open  (doesn't open the browser at the end)
//      pnpm run install-local --remove   (removes the starter, the sign-in helper and the MCP registration;
//                                         never the library)
//
// On Windows, inside the Claude desktop app's package, it reruns itself outside the package (see
// windowsPackage in platform.ts) and shows that run's output here.
//
// Windows support is new and hasn't been tested on a real Windows machine yet; feedback and PRs are welcome.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, paths } from '../src/core/config.ts';
import { HELPER_NAME, helperPaths, installHelper, removeHelper } from './install-signin-helper.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { APP_NAME, APP_URL, RERUN_EXIT_MARK, appDirs, findBrowser, rerunScript, windowsPackage } from './platform.ts';
import type { Browser } from './platform.ts';
import {
  EXTENSION_DIR, MCP_NAME, buildExtension, checkTools, claudeConfigFile, defaultExec, mcpInConfig, registerLocalMcp, runSetup,
  unregisterLocalMcp,
} from './setup.ts';
import type { Exec } from './setup.ts';
import { CONFIG_FILE, readConfig, writeConfig } from './signin-helper.ts';
import { ensureServer, isServerUp, openApp, serverLog } from './start.ts';
import { STARTER_NAME, installStarter, removeStarter, starterPaths } from './starter.ts';

const LOCAL_SERVER = APP_URL.replace(/\/$/, '');
const exists = (file: string): Promise<boolean> => fs.access(file).then(() => true, () => false);

/** Where Chromium browsers put an installed web app's launcher, so we can tell whether the app was installed. */
export function installedAppCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  if (platform === 'darwin') {
    return ['Chrome Apps.localized', 'Edge Apps.localized', 'Brave Browser Apps.localized']
      .map(dir => path.join(home, 'Applications', dir, `${APP_NAME}.app`));
  }
  if (platform === 'win32') {
    const programs = path.win32.join(env.APPDATA || path.win32.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    return [
      path.win32.join(programs, 'Chrome Apps', `${APP_NAME}.lnk`),
      path.win32.join(programs, `${APP_NAME}.lnk`),
      path.win32.join(programs, 'Brave Apps', `${APP_NAME}.lnk`),
    ];
  }
  return [];
}

async function appInstalled(): Promise<boolean> {
  for (const file of installedAppCandidates()) if (await exists(file)) return true;
  return false;
}

async function mcpRegistered(exec: Exec): Promise<boolean> {
  if (await mcpInConfig()) return true;
  return exec('claude', ['mcp', 'get', MCP_NAME]).then(() => true, () => false);
}

/** The folders Chrome, Edge and Brave keep their profiles in. */
export function browserDataDirs(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  if (platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support');
    return [['Google', 'Chrome'], ['Microsoft Edge'], ['BraveSoftware', 'Brave-Browser']].map(parts => path.join(support, ...parts));
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local');
    return [['Google', 'Chrome'], ['Microsoft', 'Edge'], ['BraveSoftware', 'Brave-Browser']]
      .map(parts => path.win32.join(local, ...parts, 'User Data'));
  }
  return [];
}

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string) => p.replace(/[\\/]+$/, '').replaceAll('\\', '/');
  return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

/** Whether any browser profile has the unpacked extension at `dir` loaded. A best guess: profiles can be locked or elsewhere. */
export async function extensionLoaded(dir: string = EXTENSION_DIR, roots: string[] = browserDataDirs()): Promise<boolean> {
  for (const root of roots) {
    const profiles = await fs.readdir(root).catch(() => [] as string[]);
    for (const profile of profiles) {
      for (const file of ['Secure Preferences', 'Preferences']) {
        const text = await fs.readFile(path.join(root, profile, file), 'utf8').catch(() => null);
        if (!text?.includes('extension')) continue;
        try {
          const settings = (JSON.parse(text) as { extensions?: { settings?: Record<string, { path?: unknown }> } }).extensions?.settings ?? {};
          if (Object.values(settings).some(ext => typeof ext?.path === 'string' && samePath(ext.path, dir))) return true;
        } catch {
          // A profile being written right now; try the others.
        }
      }
    }
  }
  return false;
}

/** The browser's own extensions page. */
export function extensionsPage(browser: Browser | null): string {
  if (browser?.name === 'Microsoft Edge') return 'edge://extensions';
  if (browser?.name.startsWith('Brave')) return 'brave://extensions';
  return 'chrome://extensions';
}

/** The sign-in helper talks to the server on this computer unless it was already set up for another one. */
async function configureSignIn(): Promise<string> {
  const current = await readConfig().catch(() => null);
  if (current && current.server !== LOCAL_SERVER) return `kept: it already points at ${current.server} (${CONFIG_FILE})`;
  await writeConfig({ server: LOCAL_SERVER, token: '' });
  return `talks to ${LOCAL_SERVER}`;
}

export function nextSteps(platform: NodeJS.Platform, browser: Browser | null, extensionDir: string = EXTENSION_DIR): string {
  const where = platform === 'darwin' ? 'Launchpad, Spotlight or the Dock' : 'the Start menu';
  const name = browser?.name ?? null;
  const picker = platform === 'darwin'
    ? 'In the folder picker, press ⌘⇧G, paste the path, press Return, then click Select.'
    : 'In the folder picker, paste the path into the address bar at the top, press Enter, then click Select Folder.';
  return `
What you need to do now
───────────────────────
1. Install the app. ${name ? `In the ${name} window that just opened, click` : `Open ${APP_URL} in Google Chrome or Microsoft Edge, then click`}
   the install icon at the right end of the address bar (a screen with a small arrow), then Install.
   If you don't see it: ${name === 'Microsoft Edge' ? 'the … menu → Apps → Install this site as an app' : 'the ⋮ menu → Cast, save and share → Install page as app'}.
   (After you've used the page for a bit, an "Install app" button also shows at the top of the page.)

2. Add the extension, to save pages, images, videos and parts of the screen while you browse.
   a. Open a new tab, type ${extensionsPage(browser)} in the address bar and press ${platform === 'darwin' ? 'Return' : 'Enter'}.
   b. Turn on "Developer mode" (a switch on that page).
   c. Click "Load unpacked" and choose this folder:
        ${extensionDir}
      ${picker}
   d. The extension's settings open. Keep the address it shows, leave the token empty and click Save.
      It says "Connected" when it works. Pin it from the puzzle-piece icon in the toolbar if you like.

3. From now on, open "${APP_NAME}" from ${where}. When the library isn't running yet, the app starts it.
   The first time, the browser asks whether to open "${STARTER_NAME}":
   tick "Always allow", then click Open. The library appears a few seconds later.
   It stops by itself 2 minutes after you close the app. Open the app before saving with the extension.

4. Restart Claude Code (quit and open it again) so it picks up the library's tools.
   Then, in any project, say "analyse new refs" after adding refs.
${platform === 'win32' ? '\nWindows support is new and untested. If something doesn\'t work, please open an issue or a pull request:\nhttps://github.com/NOVACOAX/design-curation/issues\n' : ''}`;
}

async function check(exec: Exec): Promise<boolean> {
  const tools = await checkTools();
  const rows: [string, boolean, string][] = [
    ...tools.map(tool => [tool.name, tool.ok, tool.fix ?? ''] as [string, boolean, string]),
    ['library folder', await exists(paths().refs), 'pnpm run install-local'],
    ['app build', await exists(path.join(REPO_ROOT, 'web', 'dist', 'index.html')), 'pnpm run install-local'],
    ['browser for the app', (await findBrowser()) !== null, process.platform === 'win32' ? 'winget install --id Google.Chrome -e' : 'brew install --cask google-chrome'],
    [STARTER_NAME, process.platform === 'win32'
      ? await exec('reg', ['query', 'HKCU\\Software\\Classes\\design-curation-start']).then(() => true, () => false)
      : await exists(starterPaths().app), 'pnpm run install-local'],
    [HELPER_NAME, process.platform === 'win32'
      ? await exec('reg', ['query', 'HKCU\\Software\\Classes\\design-curation-signin']).then(() => true, () => false)
      : await exists(helperPaths().app), 'pnpm run install-local'],
    ['Claude Code MCP', await mcpRegistered(exec), 'pnpm run install-local'],
    ['extension built', await exists(path.join(EXTENSION_DIR, 'manifest.json')), 'pnpm run install-local'],
    ['server running now', await isServerUp(), 'optional: opening the app starts it'],
    ['app installed in the browser', await appInstalled(), 'manual: click "Install app" on the page'],
    ['extension loaded in the browser', await extensionLoaded(), `manual: "Load unpacked" at chrome://extensions, folder ${EXTENSION_DIR}`],
  ];
  for (const [name, ok, fix] of rows) console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${fix}`}`);
  return rows.filter(([name]) => name !== 'server running now').every(([, ok]) => ok);
}

async function remove(exec: Exec): Promise<void> {
  const platform = process.platform;
  console.log(await removeStarter({ paths: starterPaths(), exec }) ? `✓ Removed ${STARTER_NAME}` : `  ${STARTER_NAME} wasn't installed`);
  console.log(await removeHelper({ paths: helperPaths(), exec }) ? `✓ Removed ${HELPER_NAME}` : `  ${HELPER_NAME} wasn't installed`);
  try {
    console.log(await unregisterLocalMcp(exec) ? `✓ Removed the ${MCP_NAME} MCP server from Claude Code` : `  ${MCP_NAME} wasn't registered with Claude Code`);
  } catch (error) {
    console.log(`  Couldn't remove the MCP server (${(error as Error).message}). Remove "${MCP_NAME}" from mcpServers in ${claudeConfigFile()}.`);
  }
  console.log(`
Your library is untouched: ${paths().library}
To remove the extension, click Remove on its card at chrome://extensions.
To remove the app itself, ${platform === 'darwin'
    ? `open it, then choose "Uninstall ${APP_NAME}" from its ⋮ menu (or drag it from ~/Applications to the Trash).`
    : `right-click it in the Start menu and choose Uninstall.`}`);
}

async function install(exec: Exec): Promise<void> {
  const platform = process.platform;
  console.log(`Installing ${APP_NAME} on this computer (${platform === 'darwin' ? 'macOS' : 'Windows'}) from ${REPO_ROOT}\n`);

  await runSetup('pnpm run install-local');

  console.log(`\n→ Installing ${STARTER_NAME} (starts the library when you open the app)`);
  await installStarter({ paths: starterPaths(), node: process.execPath, exec });
  console.log('  ✓ design-curation-start:// links now start the library');

  console.log(`\n→ Installing ${HELPER_NAME} (for sites that need you to sign in)`);
  await installHelper({ paths: helperPaths(), node: process.execPath, repo: REPO_ROOT, exec });
  console.log(`  ✓ installed; it ${await configureSignIn()}`);

  console.log('\n→ Registering the library with Claude Code');
  let mcpNote = '';
  try {
    const how = await registerLocalMcp(exec);
    console.log(`  ✓ ${MCP_NAME} (user scope: every project can use it)${how === 'config-file' ? `, written to ${claudeConfigFile()} (no claude command here)` : ''}`);
  } catch (error) {
    mcpNote = `Couldn't register the MCP server: ${(error as Error).message}`;
    console.log(`  ✗ ${mcpNote}`);
  }

  await buildExtension();
  console.log(`  ✓ built to ${EXTENSION_DIR}`);

  console.log('\n→ Starting the library');
  if (!(await ensureServer())) throw new Error(`The library didn't start. Its log is ${serverLog()}`);
  console.log(`  ✓ running at ${APP_URL} (log: ${serverLog()})`);

  const browser = await findBrowser();
  if (!process.argv.includes('--no-open')) await openApp(`${APP_URL}?install=1`);
  if (!browser) {
    console.log(`  ✗ No Chrome, Edge or Brave was found. Install Google Chrome (${platform === 'win32' ? 'winget install --id Google.Chrome -e' : 'brew install --cask google-chrome'}), then open ${APP_URL}.`);
  }

  console.log(nextSteps(platform, browser));
  if (mcpNote) console.log(`Also: ${mcpNote}\n`);
  console.log(`Logs: ${appDirs().logs}`);
}

/** Flags a rerun outside the package passes on; `--outside-package` stops it from rerunning again. */
const RERUN_FLAGS = ['--check', '--remove', '--no-open'];
const OUTSIDE = '--outside-package';

/**
 * Runs this script again outside the app package, through explorer.exe, and shows its output as it comes.
 * Resolves its exit code.
 */
async function rerunOutsidePackage(name: string, exec: Exec): Promise<number> {
  const script = path.join(REPO_ROOT, 'scripts', 'install-local.ts');
  const cmd = path.join(REPO_ROOT, '.install-local.cmd');
  const log = path.join(REPO_ROOT, '.install-local.log');
  const args = [OUTSIDE, ...process.argv.slice(2).filter(arg => RERUN_FLAGS.includes(arg))];
  const byHand = `Ask the person to open PowerShell (Start menu → type PowerShell → Enter), paste this line and press Enter:\n  & "${process.execPath}" "${script}" ${args.join(' ')}`;

  console.log(`This is running inside an app package (${name}), probably the Claude desktop app. Windows keeps`);
  console.log('what it installs from there out of sight of the browser, so it runs again outside the package now.');
  console.log('A console window opens and closes by itself; its output follows here.\n');
  await fs.rm(log, { force: true });
  await fs.writeFile(cmd, rerunScript({ node: process.execPath, script, args, env: process.env, log }));
  // explorer.exe exits 1 even when it opened the file.
  await exec('explorer.exe', [cmd]).catch(() => undefined);

  const started = Date.now();
  let shown = 0;
  for (;;) {
    const text = await fs.readFile(log, 'utf8').catch(() => null);
    if (text === null && Date.now() - started > 60_000) throw new Error(`The installer didn't start outside the package.\n${byHand}`);
    if (text !== null) {
      const mark = text.indexOf(RERUN_EXIT_MARK);
      // Only whole lines, so a half-written line (or the exit mark) is never shown in pieces.
      const end = mark === -1 ? text.lastIndexOf('\n') + 1 : mark;
      if (end > shown) process.stdout.write(text.slice(shown, end));
      shown = Math.max(shown, end);
      if (mark !== -1) {
        await fs.rm(cmd, { force: true });
        return Number(/-?\d+/.exec(text.slice(mark + RERUN_EXIT_MARK.length))?.[0] ?? 1);
      }
    }
    if (Date.now() - started > 30 * 60_000) throw new Error(`The installer outside the package is taking over 30 minutes. Its log is ${log}.\n${byHand}`);
    await delay(500);
  }
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    console.error('The one-step local install supports macOS and Windows. On Linux, run `pnpm run setup` and `pnpm run server`, or use Docker (see README).');
    process.exit(1);
  }
  try {
    if (process.platform === 'win32' && !process.argv.includes(OUTSIDE)) {
      const name = await windowsPackage({ exec: defaultExec });
      if (name) {
        process.exitCode = await rerunOutsidePackage(name, defaultExec);
        return;
      }
    }
    if (process.argv.includes('--check')) {
      process.exitCode = (await check(defaultExec)) ? 0 : 1;
      return;
    }
    if (process.argv.includes('--remove')) {
      await remove(defaultExec);
      return;
    }
    await install(defaultExec);
  } catch (error) {
    console.error(`\n✗ ${(error as Error).message}`);
    process.exit(1);
  }
}

if (import.meta.main) await main();
