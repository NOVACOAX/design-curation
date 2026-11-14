// One-time setup: checks the system tools, installs the capture browser, creates the library,
// builds the app and registers the MCP server with Claude Code at user scope.
// Run: pnpm install && pnpm run setup
//
// It never starts the server (the user runs `pnpm run server` themselves) and never touches existing refs.
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { HOST, PORT, REPO_ROOT, paths } from '../src/core/config.ts';

export const MCP_NAME = 'design-curation';

/** Runs a command to completion and returns its output; rejects on a non-zero exit or a missing binary. */
export type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

const execFileAsync = promisify(execFile);
const defaultExec: Exec = (cmd, args) => execFileAsync(cmd, args, { encoding: 'utf8' });

export type ToolCheck = { name: string; ok: boolean; fix?: string };

/** The binaries capture needs. yt-dlp honours DC_YTDLP, as `src/capture/video.ts` does. */
const TOOLS = (): { name: string; cmd: string; args: string[]; fix: string }[] => [
  { name: 'ffmpeg', cmd: 'ffmpeg', args: ['-version'], fix: 'brew install ffmpeg' },
  { name: 'ffprobe', cmd: 'ffprobe', args: ['-version'], fix: 'brew install ffmpeg' },
  { name: 'yt-dlp', cmd: process.env.DC_YTDLP || 'yt-dlp', args: ['--version'], fix: 'brew install yt-dlp' },
  // Ships with macOS; there is nothing to install.
  { name: 'sips', cmd: 'sips', args: ['--version'], fix: 'sips comes with macOS; run setup on a Mac' },
];

export async function checkTools(exec: Exec = defaultExec): Promise<ToolCheck[]> {
  const results: ToolCheck[] = [];
  for (const tool of TOOLS()) {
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

export function mcpAddArgs(repoRoot: string = REPO_ROOT, env: NodeJS.ProcessEnv = process.env): string[] {
  const passed = PASSED_ENV.filter(key => env[key]).flatMap(key => ['-e', `${key}=${env[key]}`]);
  return [
    'mcp', 'add', '--scope', 'user', MCP_NAME, ...passed, '--',
    'node', '--disable-warning=ExperimentalWarning', `${repoRoot}/src/mcp/main.ts`,
  ];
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
    const child = spawn(cmd, args, { cwd: REPO_ROOT, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`${label} failed (${cmd} exited ${code})`))));
  });
}

async function main(): Promise<void> {
  console.log('→ Checking system tools');
  const tools = await checkTools();
  for (const tool of tools) console.log(`  ${tool.ok ? '✓' : '✗'} ${tool.name}${tool.ok ? '' : ` — ${tool.fix}`}`);
  if (tools.some(tool => !tool.ok)) {
    console.error('\nInstall the missing tools above, then run `pnpm run setup` again.');
    process.exit(1);
  }

  await step('Installing the capture browser (Playwright Chromium)', 'pnpm', ['exec', 'playwright', 'install', 'chromium']);

  const { library, refs, families, trash } = paths();
  for (const dir of [refs, families, trash]) await fs.mkdir(dir, { recursive: true });
  console.log(`\n→ Library ready at ${path.relative(REPO_ROOT, library) || library}`);

  await step('Building the app', 'pnpm', ['exec', 'vite', 'build', 'web', '--logLevel', 'warn']);
  await step('Drawing the app icons', process.execPath, ['scripts/make-icons.ts']);

  console.log('\n→ Registering the MCP server with Claude Code (user scope)');
  try {
    if (await removeMcp()) console.log('  Replaced the earlier registration');
    await defaultExec('claude', mcpAddArgs());
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    console.error(missing
      ? '  The `claude` command was not found. Install Claude Code, then run `pnpm run setup` again.'
      : `  Couldn't register the MCP server: ${(error as Error).message}`);
    process.exit(1);
  }
  console.log(`  ✓ ${MCP_NAME}`);
  for (const key of PASSED_ENV) if (process.env[key]) console.log(`    with ${key}=${process.env[key]}`);

  console.log(`
Done.
  Run: pnpm run server
  Open http://${HOST}:${PORT} in Chrome → Install
  Then stop the server and run: pnpm run install-launcher
  In Claude Code: "analyse new refs"`);
}

if (import.meta.main) await main();
