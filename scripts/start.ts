// Starts the library server on this computer if it isn't running, with auto-stop on, and waits until it answers.
// The installed app runs this (through a design-curation-start:// link) when it opens and finds no server;
// the server then stops itself 2 minutes after the last Design Curation window or tab closes.
//
// Run: pnpm run start           (starts it if needed)
//      pnpm run start --open    (and opens the app in the browser)
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { PORT, REPO_ROOT } from '../src/core/config.ts';
import { APP_URL, appDirs, findBrowser, openUrlCommand } from './platform.ts';

const execFileAsync = promisify(execFile);
const START_TIMEOUT_MS = 90_000;
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;

export const serverLog = (): string => path.join(appDirs().logs, 'server.log');

export async function isServerUp(port: number = PORT): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Polls `check` until it resolves true or `timeoutMs` passes. */
export async function waitFor(check: () => Promise<boolean>, timeoutMs: number, intervalMs = 250): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  return check();
}

function openLog(file: string): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    if (fs.statSync(file).size > LOG_LIMIT_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    // No log yet.
  }
  const fd = fs.openSync(file, 'a');
  fs.writeSync(fd, `\n--- ${new Date().toISOString()} starting the server ---\n`);
  return fd;
}

/** Builds `web/` once; install-local and setup build it, so this only runs when it's missing. */
async function ensureWebBuilt(log: number): Promise<void> {
  if (fs.existsSync(path.join(REPO_ROOT, 'web', 'dist', 'index.html'))) return;
  const vite = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  try {
    const build = await execFileAsync(process.execPath, [vite, 'build', 'web', '--logLevel', 'warn'], { cwd: REPO_ROOT, encoding: 'utf8' });
    if (build.stdout || build.stderr) fs.writeSync(log, build.stdout + build.stderr);
  } catch (error) {
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    fs.writeSync(log, `Build failed:\n${stdout}${stderr}\n`);
    throw new Error('Building the app failed.');
  }
}

/** Starts the server detached, so it outlives this script. */
export async function startServer(logFile: string = serverLog()): Promise<void> {
  const log = openLog(logFile);
  try {
    await ensureWebBuilt(log);
    const child = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', path.join(REPO_ROOT, 'src', 'server', 'main.ts')],
      { cwd: REPO_ROOT, detached: true, windowsHide: true, stdio: ['ignore', log, log], env: { ...process.env, DC_AUTO_STOP: '1' } },
    );
    child.unref();
  } finally {
    fs.closeSync(log);
  }
}

export async function openApp(url: string = APP_URL): Promise<void> {
  const [cmd, args] = openUrlCommand(url, await findBrowser());
  spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

/** Makes sure the server is up. Resolves false (and says why) when it couldn't start. */
export async function ensureServer(): Promise<boolean> {
  if (await isServerUp()) return true;
  try {
    await startServer();
  } catch (error) {
    console.error(`${(error as Error).message} See ${serverLog()}`);
    return false;
  }
  if (await waitFor(isServerUp, START_TIMEOUT_MS)) return true;
  console.error(`The server didn't start. See ${serverLog()}`);
  return false;
}

async function main(): Promise<void> {
  const wasUp = await isServerUp();
  if (!(await ensureServer())) process.exit(1);
  console.log(`${new Date().toISOString()} ${wasUp ? 'Already running' : 'Started'}: ${APP_URL}`);
  if (process.argv.includes('--open')) await openApp();
}

if (import.meta.main) await main();
