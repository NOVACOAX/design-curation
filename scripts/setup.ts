// Setup: checks the system tools, installs the capture browser, creates the library and builds the app.
// `pnpm run install-local` runs the same steps, then installs the app on this computer and registers the
// MCP server with Claude Code. On a home server the MCP is reached over HTTP instead (`pnpm run register-mcp`).
// Run: pnpm install && pnpm run setup
//
// It never starts the server and never touches existing refs.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { PORT, REPO_ROOT, paths } from '../src/core/config.ts';
import { needsShell, shellArgs } from './platform.ts';

export const MCP_NAME = 'design-curation';

/** Runs a command to completion and returns its output; rejects on a non-zero exit or a missing binary. */
export type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);
export const defaultExec: Exec = (cmd, args) => execFileAsync(cmd, shellArgs(cmd, args), { encoding: 'utf8', shell: needsShell(cmd) });

export type ToolCheck = { name: string; ok: boolean; fix?: string };

/** How to install a missing tool here: Homebrew on macOS, winget on Windows. */
export function toolFix(tool: 'ffmpeg' | 'yt-dlp', platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return tool === 'ffmpeg' ? 'winget install --id Gyan.FFmpeg -e' : 'winget install --id yt-dlp.yt-dlp -e';
  if (platform === 'linux') return tool === 'ffmpeg' ? 'sudo apt install ffmpeg' : 'pipx install yt-dlp';
  return `brew install ${tool}`;
}

/** The binaries capture needs. yt-dlp honours DC_YTDLP, as `src/capture/video.ts` does. */
const TOOLS = (platform: NodeJS.Platform): { name: string; cmd: string; args: string[]; fix: string }[] => [
  { name: 'ffmpeg', cmd: 'ffmpeg', args: ['-version'], fix: toolFix('ffmpeg', platform) },
  { name: 'ffprobe', cmd: 'ffprobe', args: ['-version'], fix: toolFix('ffmpeg', platform) },
  { name: 'yt-dlp', cmd: process.env.DC_YTDLP || 'yt-dlp', args: ['--version'], fix: toolFix('yt-dlp', platform) },
];

export async function checkTools(exec: Exec = defaultExec, platform: NodeJS.Platform = process.platform): Promise<ToolCheck[]> {
  const results: ToolCheck[] = [];
  for (const tool of TOOLS(platform)) {
    try {
      await exec(tool.cmd, tool.args);
      results.push({ name: tool.name, ok: true });
    } catch {
      results.push({ name: tool.name, ok: false, fix: tool.fix });
    }
  }
  return results;
}

/** Settings the MCP server must share with the app server, or the two would see different libraries. */
const PASSED_ENV = ['DC_LIBRARY_DIR', 'DC_PROFILE_DIR', 'DC_YTDLP'] as const;

/** `claude mcp add` arguments for the stdio MCP server, which reads the library directly (no server needed). */
export function mcpAddArgs(repoRoot: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env, node = 'node'): string[] {
  const passed = PASSED_ENV.filter(key => env[key]).flatMap(key => ['-e', `${key}=${env[key]}`]);
  return [
    'mcp', 'add', '--scope', 'user', MCP_NAME, ...passed, '--',
    node, '--disable-warning=ExperimentalWarning', path.join(repoRoot, 'src', 'mcp', 'main.ts'),
  ];
}

/** Registers the local stdio MCP server at user scope, replacing an earlier registration. */
export async function registerLocalMcp(exec: Exec = defaultExec, node: string = process.execPath): Promise<void> {
  await removeMcp(exec);
  await exec('claude', mcpAddArgs(REPO_ROOT, process.env, node));
}

export function mcpRemoveArgs(): string[] {
  return ['mcp', 'remove', '--scope', 'user', MCP_NAME];
}

const isNotFound = (error: unknown): boolean => {
  const { stderr = '', stdout = '', message = '' } = error as { stderr?: string; stdout?: string; message?: string };
  return /no (user-scoped )?mcp server/i.test(`${stderr}\n${stdout}\n${message}`);
};

/** Removes the user-scope registration. Resolves false when there was none; other failures reject. */
export async function removeMcp(exec: Exec = defaultExec): Promise<boolean> {
  try {
    await exec('claude', mcpRemoveArgs());
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

/** Runs a long step with its output shown live. */
function step(label: string, cmd: string, args: string[]): Promise<void> {
  console.log(`\n→ ${label}`);
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, shellArgs(cmd, args), { cwd: REPO_ROOT, stdio: 'inherit', shell: needsShell(cmd) });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${label} failed (${cmd} exited ${code})`))));
  });
}

/** The shared setup steps. Rejects with the missing tools when capture can't work yet. */
export async function runSetup(again = 'pnpm run setup'): Promise<void> {
  console.log('→ Checking system tools');
  const tools = await checkTools();
  for (const tool of tools) console.log(`  ${tool.ok ? '✓' : '✗'} ${tool.name}${tool.ok ? '' : ` — ${tool.fix}`}`);
  if (tools.some(tool => !tool.ok)) {
    throw new Error(`Install the missing tools above, then run \`${again}\` again.`);
  }

  await step('Installing the capture browser (Playwright Chromium)', 'pnpm', ['exec', 'playwright', 'install', 'chromium']);

  const { library, refs, families, trash } = paths();
  for (const dir of [refs, families, trash]) await fs.mkdir(dir, { recursive: true });
  const shown = path.relative(REPO_ROOT, library);
  console.log(`\n→ Library ready at ${shown && !shown.startsWith('..') && !path.isAbsolute(shown) ? shown : library}`);

  await step('Building the app', 'pnpm', ['exec', 'vite', 'build', 'web', '--logLevel', 'warn']);
  await step('Drawing the app icons', process.execPath, ['scripts/make-icons.ts']);
}

async function main(): Promise<void> {
  try {
    await runSetup();
  } catch (error) {
    console.error(`\n${(error as Error).message}`);
    process.exit(1);
  }
  console.log(`
Done.
  Run: pnpm run server
  Open http://127.0.0.1:${PORT}`);
}

if (import.meta.main) await main();
