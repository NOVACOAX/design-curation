// Adds prepared refs that carry a recipe (a guide, code and a breakdown) to a Design Curation server.
// Everything goes through the server's normal API and its MCP, so the server stays the only writer.
//
// A bundle folder holds `families.json` and `refs/<name>/` folders, each with meta.json, guide.md,
// clip.mp4, code.zip (optional) and analysis.json (an analysis without `family`).
//
// Run: pnpm run import-recipes <folder> [--server <url>] [--only <key>] [--check]
// Running it again skips refs already imported (found by their recipe key) and finishes half-made ones.
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { validateAnalysis } from '../src/core/analysis.ts';
import { isLoopback } from '../src/core/config.ts';
import { RECIPE_LIMITS } from '../src/core/recipes.ts';
import { CategoryEnum, RecipeMeta } from '../src/core/schema.ts';
import type { RefFrontMatter } from '../src/core/schema.ts';
import { ask } from './shell.ts';

export const DEFAULT_SERVER = 'http://127.0.0.1:4637';

export type ImportReport = { added: string[]; resumed: string[]; skipped: string[]; failed: { key: string; reason: string }[] };

export type ImportOptions = {
  server: string;
  token: string | null;
  only?: string[];
  fetch?: typeof fetch;
  log?: (line: string) => void;
  /** How often to look at a capture in progress, and how long to wait for one. */
  pollMs?: number;
  captureTimeoutMs?: number;
};

const BundleFamily = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  idea: z.string().min(1),
  traits: z.array(z.string()),
  how_to_apply: z.array(z.string()),
});
type BundleFamily = z.infer<typeof BundleFamily>;

const BundleMeta = RecipeMeta.omit({ updated: true }).extend({
  key: RecipeMeta.shape.key.unwrap(),
  title: z.string().trim().min(1),
  category: CategoryEnum,
  family: z.string().min(1),
  page_url: z.string().regex(/^https?:\/\//i, 'page_url must be an http(s) link').optional(),
});
type BundleMeta = z.infer<typeof BundleMeta>;

type Bundle = {
  name: string;
  dir: string;
  meta: BundleMeta;
  family: BundleFamily;
  guide: string;
  analysis: Record<string, unknown>;
  hasCode: boolean;
};

export type BundleProblem = { bundle: string; errors: string[] };

const issues = (error: z.ZodError): string[] => error.issues.map(i => `${i.path.join('.') || 'value'}: ${i.message}`);

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function present(file: string): Promise<boolean> {
  return fs.stat(file).then(s => s.isFile() && s.size > 0, () => false);
}

/** Reads every bundle and checks it as fully as can be done without a server. */
async function loadBundles(root: string): Promise<{ bundles: Bundle[]; problems: BundleProblem[] }> {
  const problems: BundleProblem[] = [];
  let families: BundleFamily[] = [];
  try {
    const parsed = z.array(BundleFamily).safeParse(await readJson(path.join(root, 'families.json')));
    if (parsed.success) families = parsed.data;
    else problems.push({ bundle: 'families.json', errors: issues(parsed.error) });
  } catch (error) {
    problems.push({ bundle: 'families.json', errors: [`can't be read: ${(error as Error).message}`] });
  }
  const familyByKey = new Map(families.map(f => [f.key, f]));

  let names: string[] = [];
  try {
    names = (await fs.readdir(path.join(root, 'refs'), { withFileTypes: true }))
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name)
      .sort();
  } catch {
    problems.push({ bundle: 'refs', errors: ['no refs/ folder'] });
  }

  const bundles: Bundle[] = [];
  const keys = new Map<string, string>();
  for (const name of names) {
    const dir = path.join(root, 'refs', name);
    const errors: string[] = [];
    let meta: BundleMeta | undefined;
    try {
      const parsed = BundleMeta.safeParse(await readJson(path.join(dir, 'meta.json')));
      if (parsed.success) meta = parsed.data;
      else errors.push(...issues(parsed.error).map(e => `meta.json ${e}`));
    } catch (error) {
      errors.push(`meta.json can't be read: ${(error as Error).message}`);
    }
    let guide = '';
    try {
      guide = await fs.readFile(path.join(dir, 'guide.md'), 'utf8');
      if (!guide.trim()) errors.push('guide.md is empty');
      if (guide.length > RECIPE_LIMITS.guideChars) {
        errors.push(`guide.md is ${guide.length} characters; the limit is ${RECIPE_LIMITS.guideChars}`);
      }
    } catch {
      errors.push('guide.md is missing');
    }
    if (!(await present(path.join(dir, 'clip.mp4')))) errors.push('clip.mp4 is missing or empty');
    const hasCode = await present(path.join(dir, 'code.zip'));
    let analysis: Record<string, unknown> = {};
    try {
      const raw = await readJson(path.join(dir, 'analysis.json'));
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('not an object');
      analysis = raw as Record<string, unknown>;
      if ('family' in analysis) errors.push('analysis.json must not name a family; meta.json does');
      if (meta) {
        const checked = validateAnalysis(meta.category, { ...analysis, family: { slug: 'placeholder' } });
        if (!checked.ok) errors.push(...checked.errors.map(e => `analysis.json ${e}`));
      }
    } catch (error) {
      errors.push(`analysis.json can't be read: ${(error as Error).message}`);
    }
    const family = meta ? familyByKey.get(meta.family) : undefined;
    if (meta && !family) errors.push(`family "${meta.family}" is not in families.json`);
    if (meta) {
      const other = keys.get(meta.key);
      if (other) errors.push(`key ${meta.key} is also used by ${other}`);
      keys.set(meta.key, name);
    }
    if (errors.length || !meta || !family) problems.push({ bundle: name, errors });
    else bundles.push({ name, dir, meta, family, guide, analysis, hasCode });
  }
  return { bundles, problems };
}

/** Checks every bundle without sending anything. An empty list means all of them are ready. */
export async function checkBundles(root: string): Promise<BundleProblem[]> {
  return (await loadBundles(root)).problems;
}

class ImportError extends Error {}

type Card = { id: number; recipe?: { key?: string } };
type FamilyRow = { slug: string; name: string; status: 'proposed' | 'accepted' };

/** Talks to one server: its API with a Bearer token, and its MCP for the breakdowns. */
class ServerClient {
  private base: string;
  private headers: Record<string, string>;
  private fetchImpl: typeof fetch;
  private mcp: Client | null = null;

  constructor(opts: ImportOptions) {
    this.base = opts.server.replace(/\/+$/, '');
    this.headers = opts.token ? { Authorization: `Bearer ${opts.token}` } : {};
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async request(method: string, route: string, body?: FormData | object): Promise<{ status: number; data: unknown }> {
    const init: RequestInit = { method, headers: { ...this.headers } };
    if (body instanceof FormData) init.body = body;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      (init.headers as Record<string, string>)['content-type'] = 'application/json';
    }
    const res = await this.fetchImpl(`${this.base}${route}`, init);
    const text = await res.text();
    let data: unknown = text;
    try {
      data = JSON.parse(text);
    } catch { /* not JSON */ }
    return { status: res.status, data };
  }

  async ok(method: string, route: string, body?: FormData | object): Promise<unknown> {
    const { status, data } = await this.request(method, route, body);
    if (status >= 400) {
      const message = typeof data === 'object' && data && 'error' in data ? String((data as { error: unknown }).error) : String(data);
      throw new ImportError(`${method} ${route} → ${status}: ${message}`);
    }
    return data;
  }

  async saveAnalysis(id: number, analysis: Record<string, unknown>): Promise<void> {
    if (!this.mcp) {
      const client = new Client({ name: 'import-recipes', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${this.base}/mcp`), {
        fetch: (input, init) => this.fetchImpl(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), ...this.headers } }),
      }));
      this.mcp = client;
    }
    const result = (await this.mcp.callTool({ name: 'save_analysis', arguments: { ref: String(id), analysis } })) as {
      content: { type: string; text?: string }[];
      isError?: boolean;
    };
    if (result.isError) throw new ImportError(result.content.map(c => c.text ?? '').join('\n'));
  }

  async close(): Promise<void> {
    await this.mcp?.close().catch(() => undefined);
    this.mcp = null;
  }
}

type Detail = { fm: RefFrontMatter };

const settled = (fm: RefFrontMatter): boolean => {
  const states = [fm.capture.state, ...(fm.items ?? []).map(item => item.capture.state)];
  return !states.some(state => state === 'queued' || state === 'capturing');
};

async function waitForCapture(server: ServerClient, id: number, opts: ImportOptions): Promise<RefFrontMatter> {
  const deadline = Date.now() + (opts.captureTimeoutMs ?? 15 * 60_000);
  for (;;) {
    const { fm } = (await server.ok('GET', `/api/refs/${id}`)) as Detail;
    if (settled(fm)) {
      if (fm.capture.state !== 'done') {
        throw new ImportError(`capture ${fm.capture.state === 'failed' ? 'failed' : fm.capture.state}${fm.capture.error ? `: ${fm.capture.error}` : ''} (ref #${id})`);
      }
      return fm;
    }
    if (Date.now() > deadline) throw new ImportError(`capture of ref #${id} is still running; run the import again later`);
    await new Promise(resolve => setTimeout(resolve, opts.pollMs ?? 1000));
  }
}

async function recipeForm(bundle: Bundle): Promise<FormData> {
  const form = new FormData();
  form.set('guide', bundle.guide);
  const { key, made_with, credit, licence, upstream } = bundle.meta;
  form.set('meta', JSON.stringify({ key, made_with, credit, licence, upstream }));
  if (bundle.hasCode) form.set('code', new File([await fs.readFile(path.join(bundle.dir, 'code.zip'))], 'code.zip', { type: 'application/zip' }));
  return form;
}

/** The family's slug if the library has one by this exact name, accepting it if it's still proposed. */
async function existingFamily(server: ServerClient, name: string): Promise<string | null> {
  const family = ((await server.ok('GET', '/api/families')) as FamilyRow[]).find(f => f.name === name);
  if (!family) return null;
  if (family.status !== 'accepted') await server.ok('POST', `/api/families/${encodeURIComponent(family.slug)}/accept`);
  return family.slug;
}

async function importOne(server: ServerClient, bundle: Bundle, known: Map<string, number>, opts: ImportOptions): Promise<'added' | 'resumed' | 'skipped'> {
  const { meta } = bundle;
  let id = known.get(meta.key);
  let outcome: 'added' | 'resumed' = 'resumed';
  let needsRecipe = false;

  if (id !== undefined) {
    const { fm } = (await server.ok('GET', `/api/refs/${id}`)) as Detail;
    // Analysed once is done: a ref the user sent back for re-analysis, or gave more items, is theirs now.
    if (fm.analysed) {
      // A run stopped between saving the analysis and accepting a new family left it proposed.
      await existingFamily(server, bundle.family.name);
      return 'skipped';
    }
  } else {
    const form = new FormData();
    form.set('category', meta.category);
    form.set('title', meta.title);
    if (meta.page_url) form.set('page_url', meta.page_url);
    form.set('file', new File([await fs.readFile(path.join(bundle.dir, 'clip.mp4'))], `${bundle.name}.mp4`, { type: 'video/mp4' }));
    const created = await server.request('POST', '/api/refs', form);
    if (created.status === 201) {
      id = (created.data as { id: number }).id;
      outcome = 'added';
    } else if (created.status === 409) {
      // The clip is in the library already: ours from a run that stopped before the recipe, or someone else's.
      const other = (created.data as { duplicateOf: number }).duplicateOf;
      const { fm } = (await server.ok('GET', `/api/refs/${other}`)) as Detail;
      if (fm.title !== meta.title || fm.recipe) {
        throw new ImportError(`the clip is already in the library as ref #${other} "${fm.title}"; left it as it is`);
      }
      id = other;
    } else {
      throw new ImportError(`POST /api/refs → ${created.status}: ${JSON.stringify(created.data)}`);
    }
    needsRecipe = true;
  }

  if (needsRecipe) {
    await server.ok('POST', `/api/refs/${id}/recipe`, await recipeForm(bundle));
    known.set(meta.key, id);
  }

  await waitForCapture(server, id, opts);

  const family = bundle.family;
  const slug = await existingFamily(server, family.name);
  const analysis = {
    ...bundle.analysis,
    family: slug ? { slug } : { new: true, name: family.name, idea: family.idea, traits: family.traits, how_to_apply: family.how_to_apply },
  };
  await server.saveAnalysis(id, analysis);
  if (!slug) await existingFamily(server, family.name);
  return outcome;
}

/** Imports every ready bundle (or those in `only`), one at a time, and reports what happened to each. */
export async function importBundles(root: string, opts: ImportOptions): Promise<ImportReport> {
  const log = opts.log ?? (line => console.log(line));
  const { bundles, problems } = await loadBundles(root);
  if (problems.length) {
    throw new Error([
      `${problems.length} bundle${problems.length === 1 ? ' has' : 's have'} problems; nothing was sent. Fix them and run again:`,
      ...problems.map(p => `  ${p.bundle}: ${p.errors.join('; ')}`),
    ].join('\n'));
  }
  const chosen = opts.only?.length ? bundles.filter(b => opts.only!.includes(b.meta.key)) : bundles;
  const missing = (opts.only ?? []).filter(key => !bundles.some(b => b.meta.key === key));
  if (missing.length) throw new Error(`No bundle has the key ${missing.join(', ')}`);

  const server = new ServerClient(opts);
  const report: ImportReport = { added: [], resumed: [], skipped: [], failed: [] };
  try {
    const cards = (await server.ok('GET', '/api/refs?recipe=1')) as Card[];
    const known = new Map(cards.flatMap(card => (card.recipe?.key ? [[card.recipe.key, card.id] as const] : [])));
    for (const [i, bundle] of chosen.entries()) {
      const key = bundle.meta.key;
      try {
        const outcome = await importOne(server, bundle, known, opts);
        report[outcome].push(key);
        log(`${i + 1}/${chosen.length} ${outcome.padEnd(7)} ${key}`);
      } catch (error) {
        const reason = error instanceof ImportError ? error.message : `${(error as Error).message} (connection lost?)`;
        report.failed.push({ key, reason });
        log(`${i + 1}/${chosen.length} failed  ${key}: ${reason}`);
      }
    }
  } finally {
    await server.close();
  }
  return report;
}

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const folder = args.find((arg, i) => !arg.startsWith('--') && !['--server', '--only'].includes(args[i - 1] ?? ''));
  if (!folder) throw new Error('Usage: pnpm run import-recipes <folder> [--server <url>] [--only <key>] [--check]');
  const root = path.resolve(folder);

  if (args.includes('--check')) {
    const problems = await checkBundles(root);
    if (problems.length) {
      for (const p of problems) console.log(`✗ ${p.bundle}: ${p.errors.join('; ')}`);
      console.log(`${problems.length} with problems. Nothing was sent.`);
      process.exitCode = 1;
    } else {
      console.log('Every bundle is ready. Nothing was sent.');
    }
    return;
  }

  const server = (argValue(args, '--server') ?? DEFAULT_SERVER).replace(/\/+$/, '');
  const host = new URL(server).hostname.replace(/^\[|\]$/g, '');
  let token: string | null = null;
  if (!isLoopback(host)) {
    token = process.env.DC_TOKEN?.trim() || (await ask('Token (not shown): ', { hidden: true }));
    if (!token) throw new Error('No token given; nothing was sent.');
  }
  const only = args.flatMap((arg, i) => (args[i - 1] === '--only' ? [arg] : []));
  const report = await importBundles(root, { server, token, only });
  console.log(`\n${report.added.length} added, ${report.resumed.length} resumed, ${report.skipped.length} skipped, ${report.failed.length} failed`);
  for (const f of report.failed) console.log(`  ✗ ${f.key}: ${f.reason}`);
  if (report.failed.length) process.exitCode = 1;
}

if (import.meta.main) {
  await main().catch(error => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
