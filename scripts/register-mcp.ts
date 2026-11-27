// Registers the server's MCP with Claude Code on this machine (user scope, so every project sees it),
// replacing any earlier design-curation registration. Asks for the token; DC_TOKEN skips the question.
// The address is DC_PUBLIC_URL from the environment or deploy/server.env, else http://127.0.0.1:4637.
//
// Run: pnpm run register-mcp
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mcpAddHttpArgs, readServerEnv } from './deploy.ts';
import { removeMcp } from './setup.ts';
import { ask } from './shell.ts';
import { DEFAULT_SERVER } from './signin-helper.ts';

function serverUrl(): string {
  if (process.env.DC_PUBLIC_URL?.trim()) return process.env.DC_PUBLIC_URL.trim().replace(/\/+$/, '');
  try {
    return readServerEnv().publicUrl;
  } catch {
    return DEFAULT_SERVER;
  }
}

async function main(): Promise<void> {
  const url = serverUrl();
  console.log(`Registering ${url}/mcp with Claude Code (user scope).`);
  const token = process.env.DC_TOKEN?.trim() || (await ask('Token (not shown): ', { hidden: true }));
  if (!token) throw new Error('No token given; nothing changed.');

  const exec = promisify(execFile);
  await removeMcp();
  await exec('claude', mcpAddHttpArgs(url, token), { encoding: 'utf8' });
  console.log('✓ Registered. Check it with: claude mcp list');
}

if (import.meta.main) {
  await main().catch(error => {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    console.error(missing ? 'The `claude` command was not found.' : (error as Error).message);
    process.exit(1);
  });
}
