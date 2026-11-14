// What the "Design Curation" app in /Applications runs (see scripts/launcher.ts).
// Starts the server if it isn't up, with auto-stop on, then opens Chrome's app for it.
// A server the user started by hand is left as it is.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { HOST, PORT, REPO_ROOT } from '../src/core/config.ts';
import { hideShim, launcherPaths } from './launcher.ts';
import type { LauncherPaths } from './launcher.ts';

const execFileAsync = promisify(execFile);
const START_TIMEOUT_MS = 60_000;
const LOG_LIMIT_BYTES = 5 * 1024 * 1024;

export async function isServerUp(): Promise<boolean> {
  try {
    const res = await fetch(`http://${HOST}:${PORT}/api/stats`, { signal: AbortSignal.timeout(1000) });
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
  fs.writeSync(fd, `\n--- ${new Date().toISOString()} started by the Design Curation app ---\n`);
  return fd;
}

/** Builds `web/` (as `pnpm run server` does), then starts the server detached, so it outlives this script. */
async function startServer(paths: LauncherPaths): Promise<void> {
  const log = openLog(paths.log);
  try {
    const vite = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
    const build = await execFileAsync(process.execPath, [vite, 'build', 'web', '--logLevel', 'warn'], { cwd: REPO_ROOT, encoding: 'utf8' });
    if (build.stdout || build.stderr) fs.writeSync(log, build.stdout + build.stderr);
  } catch (error) {
    const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
    fs.writeSync(log, `Build failed:\n${stdout}${stderr}\n`);
    fs.closeSync(log);
    throw new Error('Building the app failed.');
  }
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', path.join(REPO_ROOT, 'src', 'server', 'main.ts')],
    { cwd: REPO_ROOT, detached: true, stdio: ['ignore', log, log], env: { ...process.env, DC_AUTO_STOP: '1' } },
  );
  child.unref();
  fs.closeSync(log);
}

async function alert(message: string): Promise<void> {
  const script = `display alert "Design Curation" message ${JSON.stringify(message)} as critical`;
  await execFileAsync('osascript', ['-e', script]).catch(() => undefined);
}

async function main(): Promise<void> {
  const paths = launcherPaths();
  // Chrome may have written its app back to Chrome Apps; hide it again.
  await hideShim(paths).catch(error => console.error('Could not hide the Chrome app:', error));

  if (!(await isServerUp())) {
    try {
      await startServer(paths);
    } catch (error) {
      await alert(`${(error as Error).message} See ${paths.log}`);
      process.exit(1);
    }
    if (!(await waitFor(isServerUp, START_TIMEOUT_MS))) {
      await alert(`The server didn't start. See ${paths.log}`);
      process.exit(1);
    }
  }

  if (!fs.existsSync(paths.hiddenShim)) {
    await alert(`Chrome's app for Design Curation is missing. Open http://${HOST}:${PORT} in Chrome → Install, then run \`pnpm run install-launcher\`.`);
    process.exit(1);
  }
  await execFileAsync('open', [paths.hiddenShim]);
}

if (import.meta.main) await main();
