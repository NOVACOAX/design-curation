import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './server.ts';

// stdout carries the protocol only; anything else goes to stderr.
console.log = console.error;
console.info = console.error;

try {
  await createMcpServer().connect(new StdioServerTransport());
} catch (error) {
  console.error('design-curation MCP failed to start:', error);
  process.exit(1);
}
