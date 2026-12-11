import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ensureServer, isServerUp } from '../../scripts/start.ts';
import { createMcpServer } from './server.ts';
import { indexIsEmpty, rebuildIndex } from '../core/searchIndex.ts';

// stdout carries the protocol only; anything else goes to stderr.
console.log = console.error;
console.info = console.error;

try {
  // An index made by an older version comes back empty; fill it before the first search.
  if (indexIsEmpty()) await rebuildIndex();
  // This is the MCP of a library on this computer. Its media links point at the local server, which stops
  // itself when idle, so each tool call makes sure it's up (a second at most when it is; a few when it isn't).
  const beforeTool = async (): Promise<void> => {
    if (!(await isServerUp())) await ensureServer();
  };
  await createMcpServer({ beforeTool }).connect(new StdioServerTransport());
} catch (error) {
  console.error('design-curation MCP failed to start:', error);
  process.exit(1);
}
