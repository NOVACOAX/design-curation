import { afterEach, beforeEach, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import {
  countRefMd, fillCompose, generateToken, mcpAddHttpArgs, readServerEnv, rsyncLibraryArgs, rsyncSourceArgs,
  runArgsFromInspect,
} from '../../scripts/deploy.ts';
import type { ContainerInspect, ServerEnv } from '../../scripts/deploy.ts';
import { shQuote } from '../../scripts/shell.ts';

const ENV: ServerEnv = {
  ssh: 'my-server',
  lanUrl: 'http://192.168.1.50:4637',
  publicUrl: 'http://my-server.example-tailnet.ts.net:4637',
  remoteDir: '/DATA/AppData/design-curation',
};

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dc-deploy-'));
});
afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

test('readServerEnv reads the four keys, ignoring comments and quotes', async () => {
  const file = path.join(tmp, 'server.env');
  await fs.writeFile(file, [
    '# where the server is',
    'DC_SSH=my-server',
    'DC_LAN_URL="http://192.168.1.50:4637/"',
    "DC_PUBLIC_URL='http://my-server.example-tailnet.ts.net:4637'",
    '',
    'DC_REMOTE_DIR=/DATA/AppData/design-curation/',
  ].join('\n'));
  expect(readServerEnv(file)).toEqual(ENV);
});

test('readServerEnv names the missing keys and the example file', async () => {
  const file = path.join(tmp, 'server.env');
  await fs.writeFile(file, 'DC_SSH=x\n');
  expect(() => readServerEnv(file)).toThrow(/DC_LAN_URL, DC_PUBLIC_URL, DC_REMOTE_DIR.*server\.env\.example/s);
  expect(() => readServerEnv(path.join(tmp, 'missing.env'))).toThrow(/server\.env\.example/);
});

test('rsync source excludes library and profile', () => {
  const args = rsyncSourceArgs(ENV, '/r/Design Curation');
  expect(args.slice(0, 2)).toEqual(['-a', '--delete']);
  const excluded = args.flatMap((arg, i) => (args[i - 1] === '--exclude' ? [arg] : []));
  expect(excluded).toEqual([
    '/node_modules', '/library', '/browser-profile', '/web/dist', '/.git', '/.superpowers', '/.serena', '/deploy/server.env',
    '/deploy/docker-compose.filled.yml', '/imports', '/models',
  ]);
  // Anchored, so a folder called "library" deeper in the tree isn't skipped too.
  expect(args.slice(-2)).toEqual(['/r/Design Curation/', 'my-server:/DATA/AppData/design-curation/src/']);
});

test('library rsync skips the index', () => {
  const args = rsyncLibraryArgs(ENV, '/r/library');
  expect(args).toContain('index.sqlite*');
  expect(args[args.indexOf('index.sqlite*') - 1]).toBe('--exclude');
  expect(args).not.toContain('--delete');
  expect(args.slice(-2)).toEqual(['/r/library/', 'my-server:/DATA/AppData/design-curation/library/']);
});

test('fillCompose replaces both placeholders and leaves none', async () => {
  const template = await fs.readFile(new URL('../../deploy/casaos/docker-compose.yml', import.meta.url), 'utf8');
  const token = '123e4-looks_like_a-number';
  const filled = fillCompose(template, token, ENV.publicUrl);
  expect(filled).not.toMatch(/__[A-Z_]+__/);
  const env = YAML.parse(filled).services['design-curation'].environment;
  expect(env.DC_TOKEN).toBe(token); // quoted, so YAML never reads it as a number
  expect(env.DC_PUBLIC_URL).toBe(ENV.publicUrl);
  expect(() => fillCompose('DC_TOKEN: x\n', token, ENV.publicUrl)).toThrow(/placeholder/);
});

test('generateToken is 43 chars base64url', () => {
  const token = generateToken();
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(generateToken()).not.toBe(token);
});

test('mcpAddHttpArgs builds the http registration', () => {
  expect(mcpAddHttpArgs('http://h.ts.net:4637/', 'tok')).toEqual([
    'mcp', 'add', '--scope', 'user', '--transport', 'http', 'design-curation', 'http://h.ts.net:4637/mcp',
    '--header', 'Authorization: Bearer tok',
  ]);
});

test('countRefMd counts ref.md lines', () => {
  expect(countRefMd('/l/refs/0001-a/ref.md\n/l/refs/0002-b/ref.md\n')).toBe(2);
  expect(countRefMd('')).toBe(0);
});

const INSPECT: ContainerInspect = {
  Name: '/design-curation',
  Config: {
    User: '1000:1000',
    Env: [
      'DC_HOST=0.0.0.0', 'DC_TOKEN=tok', 'TZ=UTC',
      'PATH=/usr/local/sbin:/usr/local/bin:/usr/bin', 'NODE_VERSION=24.1.0', 'PLAYWRIGHT_BROWSERS_PATH=/ms-playwright',
    ],
    Labels: { 'com.docker.compose.project': 'design-curation', 'icon': 'http://192.168.1.50:4637/icons/icon-512.png' },
    Healthcheck: {
      Test: ['CMD', 'node', '-e', "fetch('http://127.0.0.1:4637/healthz').then(r=>process.exit(r.ok?0:1))"],
      Interval: 30_000_000_000, Timeout: 5_000_000_000, Retries: 3, StartPeriod: 30_000_000_000,
    },
  },
  HostConfig: {
    Binds: ['/DATA/AppData/design-curation:/data:rw'],
    PortBindings: { '4637/tcp': [{ HostIp: '', HostPort: '4637' }] },
    RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 },
    NetworkMode: 'design-curation_default',
    Memory: 2147483648,
  },
  NetworkSettings: { Networks: { 'design-curation_default': { Aliases: ['design-curation', '3f2a9c1b7d4e'] } } },
};

test('runArgsFromInspect recreates the container on the new image, keeping its settings', () => {
  const args = runArgsFromInspect(INSPECT, 'design-curation:local', ['PATH=/new/path', 'NODE_VERSION=24.9.0']);
  const pairs = (flag: string) => args.flatMap((arg, i) => (args[i - 1] === flag ? [arg] : []));
  expect(args[0]).toBe('-d');
  expect(pairs('--name')).toEqual(['design-curation']);
  expect(pairs('--user')).toEqual(['1000:1000']);
  expect(pairs('--restart')).toEqual(['unless-stopped']);
  // Settings from CasaOS or compose are kept; the image's own env comes from the new image.
  expect(pairs('--env')).toEqual(['DC_HOST=0.0.0.0', 'DC_TOKEN=tok', 'TZ=UTC', 'PLAYWRIGHT_BROWSERS_PATH=/ms-playwright']);
  expect(pairs('--label')).toEqual([
    'com.docker.compose.project=design-curation', 'icon=http://192.168.1.50:4637/icons/icon-512.png',
  ]);
  expect(pairs('--volume')).toEqual(['/DATA/AppData/design-curation:/data:rw']);
  expect(pairs('--publish')).toEqual(['4637:4637/tcp']);
  expect(pairs('--network')).toEqual(['design-curation_default']);
  expect(pairs('--network-alias')).toEqual(['design-curation']);
  expect(pairs('--memory')).toEqual(['2147483648']);
  const js = "fetch('http://127.0.0.1:4637/healthz').then(r=>process.exit(r.ok?0:1))";
  expect(pairs('--health-cmd')).toEqual([['node', '-e', js].map(shQuote).join(' ')]);
  expect(pairs('--health-interval')).toEqual(['30s']);
  expect(pairs('--health-timeout')).toEqual(['5s']);
  expect(pairs('--health-retries')).toEqual(['3']);
  expect(pairs('--health-start-period')).toEqual(['30s']);
  expect(args.at(-1)).toBe('design-curation:local');
});

test('runArgsFromInspect handles a bare container', () => {
  const args = runArgsFromInspect({
    Name: '/design-curation',
    Config: { User: '', Env: [], Labels: null, Healthcheck: undefined },
    HostConfig: { Binds: null, PortBindings: { '4637/tcp': [{ HostIp: '0.0.0.0', HostPort: '4637' }] }, RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, NetworkMode: 'bridge', Memory: 0 },
    NetworkSettings: { Networks: {} },
  }, 'img', []);
  expect(args).toEqual(['-d', '--name', 'design-curation', '--publish', '0.0.0.0:4637:4637/tcp', 'img']);
});
