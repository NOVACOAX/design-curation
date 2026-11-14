// Removes the design-curation MCP registration from Claude Code (user scope).
// Run: pnpm run uninstall-mcp
//
// It never touches library/: refs, families and trash stay as they are.
import { MCP_NAME, removeMcp } from './setup.ts';

try {
  console.log(await removeMcp()
    ? `Removed the ${MCP_NAME} MCP server from Claude Code. Your library is untouched.`
    : `${MCP_NAME} wasn't registered with Claude Code. Nothing to remove.`);
} catch (error) {
  const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
  console.error(missing ? 'The `claude` command was not found.' : `Couldn't remove it: ${(error as Error).message}`);
  process.exit(1);
}
