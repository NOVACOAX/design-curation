// Deploys Design Curation to the home server: copies this repo there, builds the image on the
// server, then installs the app (first time, through CasaOS) or recreates the container on the new image.
// The server's address and folders come from deploy/server.env (copy deploy/server.env.example).
//
// Run: pnpm run deploy
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { REPO_ROOT } from '../src/core/config.ts';
import { ask, probe, run, shQuote } from './shell.ts';

export const CONTAINER = 'design-curation';
export const IMAGE = 'design-curation:local';
export const MCP_NAME = 'design-curation';
const ENV_FILE = path.join(REPO_ROOT, 'deploy', 'server.env');
const HEALTH_WAIT_MS = 60_000;

// ---------------------------------------------------------------------------
// Pure parts (tested)
// ---------------------------------------------------------------------------

export type ServerEnv = { ssh: string; lanUrl: string; publicUrl: string; remoteDir: string };

const ENV_KEYS = { ssh: 'DC_SSH', lanUrl: 'DC_LAN_URL', publicUrl: 'DC_PUBLIC_URL', remoteDir: 'DC_REMOTE_DIR' } as const;

/** Reads `deploy/server.env` (KEY=VALUE lines; `#` comments; optional quotes). */
export function readServerEnv(file: string = ENV_FILE): ServerEnv {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`${file} is missing. Copy deploy/server.env.example to deploy/server.env and fill it in.`);
  }
  const values = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trim().startsWith('#')) continue;
    values.set(match[1]!, match[2]!.replace(/^(["'])(.*)\1$/, '$2'));
  }
  const missing = Object.values(ENV_KEYS).filter(key => !values.get(key));
  if (missing.length > 0) {
    throw new Error(`${file} is missing ${missing.join(', ')}. See deploy/server.env.example.`);
  }
  const get = (key: string) => values.get(key)!.replace(/\/+$/, '');
  return { ssh: get(ENV_KEYS.ssh), lanUrl: get(ENV_KEYS.lanUrl), publicUrl: get(ENV_KEYS.publicUrl), remoteDir: get(ENV_KEYS.remoteDir) };
}

/** Left out of the copy on the server: big, private, or rebuilt there. */
const SOURCE_EXCLUDES = ['node_modules', 'library', 'browser-profile', 'web/dist', '.git', '.superpowers', '.serena', 'deploy/server.env', 'deploy/docker-compose.filled.yml', 'imports', 'models'];

export function rsyncSourceArgs(env: ServerEnv, repo: string): string[] {
  // A leading "/" anchors each pattern at the repo root.
  const excludes = SOURCE_EXCLUDES.flatMap(name => ['--exclude', `/${name}`]);
  return ['-a', '--delete', ...excludes, `${repo.replace(/\/+$/, '')}/`, `${env.ssh}:${env.remoteDir}/src/`];
}

/** The library goes over as it is, minus the search index, which the server rebuilds on start. */
export function rsyncLibraryArgs(env: ServerEnv, localLibrary: string): string[] {
  return ['-a', '--exclude', 'index.sqlite*', `${localLibrary.replace(/\/+$/, '')}/`, `${env.ssh}:${env.remoteDir}/library/`];
}

/** Puts the token and public URL into the compose template, quoted so YAML reads them as strings. */
export function fillCompose(template: string, token: string, publicUrl: string): string {
  if (!template.includes('__DC_TOKEN__') || !template.includes('__PUBLIC_URL__')) {
    throw new Error('The compose template has lost its __DC_TOKEN__ or __PUBLIC_URL__ placeholder');
  }
  return template
    .replaceAll('__DC_TOKEN__', JSON.stringify(token))
    .replaceAll('__PUBLIC_URL__', JSON.stringify(publicUrl));
}

/** 32 random bytes, base64url: 43 characters. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function mcpAddHttpArgs(url: string, token: string): string[] {
  return [
    'mcp', 'add', '--scope', 'user', '--transport', 'http', MCP_NAME, `${url.replace(/\/+$/, '')}/mcp`,
    '--header', `Authorization: Bearer ${token}`,
  ];
}

/** The number of `ref.md` paths in `ls` output. */
export function countRefMd(lsOutput: string): number {
  return lsOutput.split('\n').filter(line => line.trim().endsWith('/ref.md')).length;
}

/** The parts of `docker inspect <container>` that recreating it needs. */
export type ContainerInspect = {
  Name: string;
  Config: {
    User: string;
    Env: string[] | null;
    Labels: Record<string, string> | null;
    Healthcheck?: { Test?: string[]; Interval?: number; Timeout?: number; Retries?: number; StartPeriod?: number } | null;
  };
  HostConfig: {
    Binds: string[] | null;
    PortBindings: Record<string, { HostIp: string; HostPort: string }[] | null> | null;
    RestartPolicy: { Name: string; MaximumRetryCount: number };
    NetworkMode: string;
    Memory: number;
  };
  NetworkSettings: { Networks: Record<string, { Aliases?: string[] | null }> | null };
};

const seconds = (ns: number): string => `${Math.round(ns / 1e9)}s`;
const DEFAULT_NETWORKS = new Set(['', 'default', 'bridge']);

/**
 * `docker run` arguments that recreate the container on `image` with the same name, labels, env, mounts,
 * ports, network, restart policy, memory limit and health check. So edits made in CasaOS (a new token,
 * say) carry over. Env the image sets itself (`imageEnv`, from the new image) is left to the image.
 */
export function runArgsFromInspect(info: ContainerInspect, image: string, imageEnv: string[]): string[] {
  const args = ['-d', '--name', info.Name.replace(/^\//, '')];
  const { Config: config, HostConfig: host } = info;

  if (config.User) args.push('--user', config.User);
  const restart = host.RestartPolicy;
  if (restart.Name && restart.Name !== 'no') {
    args.push('--restart', restart.Name === 'on-failure' && restart.MaximumRetryCount > 0 ? `on-failure:${restart.MaximumRetryCount}` : restart.Name);
  }

  const imageKeys = new Set(imageEnv.map(entry => entry.split('=')[0]));
  for (const entry of config.Env ?? []) {
    if (!imageKeys.has(entry.split('=')[0])) args.push('--env', entry);
  }
  for (const [key, value] of Object.entries(config.Labels ?? {})) args.push('--label', `${key}=${value}`);
  for (const bind of host.Binds ?? []) args.push('--volume', bind);
  for (const [containerPort, bindings] of Object.entries(host.PortBindings ?? {})) {
    const [port, proto = 'tcp'] = containerPort.split('/');
    for (const binding of bindings ?? []) {
      const ip = binding.HostIp ? `${binding.HostIp}:` : '';
      args.push('--publish', `${ip}${binding.HostPort}:${port}/${proto}`);
    }
  }

  if (!DEFAULT_NETWORKS.has(host.NetworkMode)) {
    args.push('--network', host.NetworkMode);
    // Docker adds the old container's short id as an alias; keep only the names.
    const aliases = info.NetworkSettings.Networks?.[host.NetworkMode]?.Aliases ?? [];
    for (const alias of aliases) {
      if (!/^[0-9a-f]{12}$/.test(alias)) args.push('--network-alias', alias);
    }
  }
  if (host.Memory > 0) args.push('--memory', String(host.Memory));

  const health = config.Healthcheck;
  const test = health?.Test ?? [];
  if (test[0] === 'NONE') {
    args.push('--no-healthcheck');
  } else if (test[0] === 'CMD' || test[0] === 'CMD-SHELL') {
    args.push('--health-cmd', test[0] === 'CMD' ? test.slice(1).map(shQuote).join(' ') : test[1] ?? '');
    if (health?.Interval) args.push('--health-interval', seconds(health.Interval));
    if (health?.Timeout) args.push('--health-timeout', seconds(health.Timeout));
    if (health?.Retries) args.push('--health-retries', String(health.Retries));
    if (health?.StartPeriod) args.push('--health-start-period', seconds(health.StartPeriod));
  }

  args.push(image);
  return args;
}

// ---------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------

/** Runs a shell command on the server. `command` is a string for the remote shell: quote paths with shQuote. */
export const onServer = (env: ServerEnv, command: string, opts: { input?: string; live?: boolean } = {}): Promise<string> =>
  run('ssh', [env.ssh, command], opts);

/** Like `onServer`, for commands whose failure is an answer (stderr stays out of the terminal). */
export const askServer = (env: ServerEnv, command: string): Promise<string> => probe('ssh', [env.ssh, command]);

export const dockerCommand = (args: string[]): string => ['docker', ...args].map(shQuote).join(' ');

/** Polls `<url>/healthz` until it answers ok. */
export async function waitHealthy(url: string, timeoutMs = HEALTH_WAIT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await fetch(`${url}/healthz`, { signal: AbortSignal.timeout(3000) }).then(res => res.ok, () => false);
    if (ok) return true;
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  return false;
}

async function firstInstall(env: ServerEnv): Promise<string> {
  const token = generateToken();
  const template = await fs.readFile(path.join(REPO_ROOT, 'deploy', 'casaos', 'docker-compose.yml'), 'utf8');
  const filled = fillCompose(template, token, env.publicUrl);
  const remoteCompose = `${env.remoteDir}/docker-compose.yml`;
  await onServer(env, `umask 077 && cat > ${shQuote(remoteCompose)}`, { input: filled });

  console.log('\n→ Installing the app in CasaOS');
  const installed = await askServer(env, `casaos-cli app-management install -f ${shQuote(remoteCompose)}`)
    .then(() => true, error => {
      console.warn(`  casaos-cli couldn't install it (${(error as Error).message}).`);
      return false;
    });
  if (!installed) await manualImport(env, filled, remoteCompose);
  return token;
}

/** CasaOS's own Import: it uploads a compose file from the browser, so a filled copy sits here until then. */
async function manualImport(env: ServerEnv, filled: string, remoteCompose: string): Promise<void> {
  if (!process.stdin.isTTY) {
    throw new Error(`Install it by hand: run pnpm run deploy in a terminal, or import ${remoteCompose} in CasaOS (App Store → Custom Install → Import).`);
  }
  const local = path.join(REPO_ROOT, 'deploy', 'docker-compose.filled.yml');
  await fs.writeFile(local, filled, { mode: 0o600 });
  try {
    const casaos = `http://${new URL(env.lanUrl).hostname}`;
    console.log(`
→ Install it in CasaOS (first time only)
  1. Open ${casaos} and go to App Store → Custom Install → Import.
  2. Upload ${local}
  3. Install, and wait until Design Curation shows as running.
  (The same file is on the server at ${remoteCompose}, mode 600.)`);
    await ask('\nPress Enter once it is installed: ');
  } finally {
    await fs.rm(local, { force: true });
  }
}

async function update(env: ServerEnv, info: ContainerInspect): Promise<void> {
  const imageEnv = JSON.parse(await onServer(env, `docker image inspect --format '{{json .Config.Env}}' ${IMAGE}`)) as string[];
  const args = runArgsFromInspect(info, IMAGE, imageEnv);
  const previous = `${CONTAINER}-previous`;
  console.log('\n→ Recreating the container on the new image');
  await askServer(env, dockerCommand(['rm', '-f', previous])).catch(() => undefined);
  await onServer(env, `${dockerCommand(['stop', CONTAINER])} >/dev/null && ${dockerCommand(['rename', CONTAINER, previous])}`);
  try {
    await onServer(env, dockerCommand(['run', ...args]));
  } catch (error) {
    await onServer(env, `${dockerCommand(['rm', '-f', CONTAINER])} >/dev/null 2>&1; ${dockerCommand(['rename', previous, CONTAINER])} && ${dockerCommand(['start', CONTAINER])}`)
      .catch(() => undefined);
    throw new Error(`The new container didn't start, so the previous one is running again (${(error as Error).message}).`);
  }
  await onServer(env, `${dockerCommand(['rm', previous])} >/dev/null`);
}

async function main(): Promise<void> {
  const env = readServerEnv();
  const dir = (sub: string) => shQuote(`${env.remoteDir}${sub}`);

  console.log(`→ Checking ${env.ssh}`);
  const uid = (await onServer(env, 'id -u')).trim();
  if (uid !== '1000') {
    console.warn(`  Your user on the server is UID ${uid}, but the container runs as 1000. After this, run:
  ssh ${env.ssh} sudo chown -R 1000:1000 ${dir('')}`);
  }
  await onServer(env, `mkdir -p ${dir('/src')} ${dir('/library')} ${dir('/browser-profile')}`);

  console.log('\n→ Copying the source');
  await run('rsync', rsyncSourceArgs(env, REPO_ROOT), { live: true });

  const oldImage = (await askServer(env, `docker image inspect --format '{{.Id}}' ${IMAGE}`).catch(() => '')).trim();
  console.log('\n→ Building the image on the server');
  const today = new Date().toISOString().slice(0, 10);
  await onServer(env, `docker build --build-arg TOOLS_REFRESH=${today} -t ${IMAGE} ${dir('/src')}`, { live: true });

  const existing = await askServer(env, dockerCommand(['inspect', CONTAINER]))
    .then(out => (JSON.parse(out) as ContainerInspect[])[0] ?? null, () => null);
  const token = existing ? null : await firstInstall(env);
  if (existing) await update(env, existing);

  // The replaced image is no longer used by anything; remove it so old builds don't pile up.
  const newImage = (await askServer(env, `docker image inspect --format '{{.Id}}' ${IMAGE}`).catch(() => '')).trim();
  if (oldImage && oldImage !== newImage) await askServer(env, dockerCommand(['image', 'rm', oldImage])).catch(() => undefined);

  console.log(`\n→ Waiting for ${env.lanUrl}/healthz`);
  const healthy = await waitHealthy(env.lanUrl);
  console.log(healthy ? '  ✓ The server answers.' : `  ✗ No answer after ${HEALTH_WAIT_MS / 1000} s. Check: ssh ${env.ssh} docker logs ${CONTAINER}`);
  if (token) {
    const where = `ssh ${env.ssh} grep DC_TOKEN ${shQuote(`${env.remoteDir}/docker-compose.yml`)}`;
    // Shown only in a terminal, so it doesn't end up in a log or a transcript.
    console.log(process.stdout.isTTY
      ? `
  Token (save it in your password manager):

    ${token}
`
      : `
  The token is in the server's compose file (mode 600). Read it with:
    ${where}
`);
    console.log('  Then: pnpm run register-mcp, and pnpm run signin-helper -- --set-token');
  }
  console.log(`
  LAN:       ${env.lanUrl}
  Tailscale: ${env.publicUrl}`);
  if (!healthy) process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch(error => {
    console.error(`\n${(error as Error).message}`);
    process.exit(1);
  });
}
