import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { closeIndex } from '../../src/core/searchIndex.ts';
import { createApp } from '../../src/server/app.ts';
import { EventHub } from '../../src/server/events.ts';
import type { CaptureQueue } from '../../src/capture/pipeline.ts';

let tmp: string;
let app: ReturnType<typeof createApp>;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-mcphttp-'));
  process.env.DC_LIBRARY_DIR = tmp;
  const queue = { enqueue: () => {}, retry: () => {}, emit: () => {} };
  app = createApp({
    queue: queue as unknown as CaptureQueue,
    events: new EventHub(),
    importCookies: async () => undefined,
    webDir: tmp,
    token: () => 'secret',
  });
});
afterEach(async () => {
  closeIndex();
  delete process.env.DC_LIBRARY_DIR;
  await fs.rm(tmp, { recursive: true, force: true });
});

test('an SDK client lists tools over /mcp with a Bearer token', async () => {
  const withAuth: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer secret');
    return Promise.resolve(app.fetch(new Request(input, { ...init, headers })));
  };
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('http://home.test/mcp'), { fetch: withAuth }));
  try {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);
    expect(names).toContain('search_refs');
    expect(names).toContain('get_ref');
  } finally {
    await client.close();
  }
});

test('/mcp without Bearer is 401', async () => {
  const res = await app.fetch(new Request('http://home.test/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  }));
  expect(res.status).toBe(401);
});

test('GET and DELETE /mcp are 405 with Allow: POST, even when authed', async () => {
  for (const method of ['GET', 'DELETE']) {
    const res = await app.fetch(new Request('http://home.test/mcp', {
      method,
      headers: { Authorization: 'Bearer secret', accept: 'text/event-stream' },
    }));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('POST');
    expect((await res.json()).error.code).toBe(-32000);
  }
});
