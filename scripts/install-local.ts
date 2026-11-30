// Installs Design Curation on this computer (macOS or Windows): the capture browser, the library, the app,
// the starter that runs the server when the app opens, the sign-in helper, and the MCP server for Claude Code.
// Then it starts the server and opens the app in the browser, ready to be installed as an app.
// INSTALL.md walks through everything around it (Node, pnpm, ffmpeg, yt-dlp, a browser).
//
// Run: pnpm run install-local            (again any time; it repairs what's missing)
//      pnpm run install-local --check    (reports what's installed, changes nothing)
//      pnpm run install-local --no-open  (doesn't open the browser at the end)
//      pnpm run install-local --remove   (removes the starter, the sign-in helper and the MCP registration;
//                                         never the library)
//
// Windows support is new and hasn't been tested on a real Windows machine yet; feedback and PRs are welcome.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, paths } from '../src/core/config.ts';
import { HELPER_NAME, helperPaths, installHelper, removeHelper } from './install-signin-helper.ts';
import { APP_NAME, APP_URL, appDirs, findBrowser } from './platform.ts';
import { MCP_NAME, checkTools, defaultExec, registerLocalMcp, removeMcp, runSetup } from './setup.ts';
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
  return exec('claude', ['mcp', 'get', MCP_NAME]).then(() => true, () => false);
}

/** The sign-in helper talks to the server on this computer unless it was already set up for another one. */
async function configureSignIn(): Promise<string> {
  const current = await readConfig().catch(() => null);
  if (current && current.server !== LOCAL_SERVER) return `kept: it already points at ${current.server} (${CONFIG_FILE})`;
  await writeConfig({ server: LOCAL_SERVER, token: '' });
  return `talks to ${LOCAL_SERVER}`;
}

function nextSteps(platform: NodeJS.Platform, browser: string | null): string {
  const where = platform === 'darwin' ? 'Launchpad, Spotlight or the Dock' : 'the Start menu';
  return `
What you need to do now
───────────────────────
1. Install the app. ${browser ? `In the ${browser} window that just opened, click` : `Open ${APP_URL} in Google Chrome or Microsoft Edge, then click`}
   the install icon at the right end of the address bar (a screen with a small arrow), then Install.
   If you don't see it: ${browser === 'Microsoft Edge' ? 'the … menu → Apps → Install this site as an app' : 'the ⋮ menu → Cast, save and share → Install page as app'}.
   (After you've used the page for a bit, an "Install app" button also shows at the top of the page.)

2. From now on, open "${APP_NAME}" from ${where}. When the library isn't running yet, the app starts it.
   The first time, the browser asks whether to open "${STARTER_NAME}":
   tick "Always allow", then click Open. The library appears a few seconds later.
   It stops by itself 2 minutes after you close the app.

3. Restart Claude Code (quit and open it again) so it picks up the library's tools.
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
    ['Claude Code MCP', await mcpRegistered(exec), 'pnpm run install-local (needs the claude command)'],
    ['server running now', await isServerUp(), 'optional: opening the app starts it'],
    ['app installed in the browser', await appInstalled(), 'manual: click "Install app" on the page'],
  ];
  for (const [name, ok, fix] of rows) console.log(`  ${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — ${fix}`}`);
  return rows.filter(([name]) => name !== 'server running now').every(([, ok]) => ok);
}

async function remove(exec: Exec): Promise<void> {
  const platform = process.platform;
  console.log(await removeStarter({ paths: starterPaths(), exec }) ? `✓ Removed ${STARTER_NAME}` : `  ${STARTER_NAME} wasn't installed`);
  console.log(await removeHelper({ paths: helperPaths(), exec }) ? `✓ Removed ${HELPER_NAME}` : `  ${HELPER_NAME} wasn't installed`);
  try {
    console.log(await removeMcp(exec) ? `✓ Removed the ${MCP_NAME} MCP server from Claude Code` : `  ${MCP_NAME} wasn't registered with Claude Code`);
  } catch {
    console.log('  Couldn\'t reach the claude command; run `claude mcp remove --scope user design-curation` yourself.');
  }
  console.log(`
Your library is untouched: ${paths().library}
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
    await registerLocalMcp(exec);
    console.log(`  ✓ ${MCP_NAME} (user scope: every project can use it)`);
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT' || /not (found|recognized)/i.test((error as Error).message);
    mcpNote = missing
      ? 'The `claude` command was not found, so the library is not registered with Claude Code yet. Install Claude Code, then run `pnpm run install-local` again.'
      : `Couldn't register the MCP server: ${(error as Error).message}`;
    console.log(`  ✗ ${mcpNote}`);
  }

  console.log('\n→ Starting the library');
  if (!(await ensureServer())) throw new Error(`The library didn't start. Its log is ${serverLog()}`);
  console.log(`  ✓ running at ${APP_URL} (log: ${serverLog()})`);

  const browser = await findBrowser();
  if (!process.argv.includes('--no-open')) await openApp(`${APP_URL}?install=1`);
  if (!browser) {
    console.log(`  ✗ No Chrome, Edge or Brave was found. Install Google Chrome (${platform === 'win32' ? 'winget install --id Google.Chrome -e' : 'brew install --cask google-chrome'}), then open ${APP_URL}.`);
  }

  console.log(nextSteps(platform, browser?.name ?? null));
  if (mcpNote) console.log(`Also: ${mcpNote}\n`);
  console.log(`Logs: ${appDirs().logs}`);
}

async function main(): Promise<void> {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    console.error('The one-step local install supports macOS and Windows. On Linux, run `pnpm run setup` and `pnpm run server`, or use Docker (see README).');
    process.exit(1);
  }
  try {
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
