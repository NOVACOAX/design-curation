import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import sharp from 'sharp';
import { z } from 'zod';
import { AnalysisValidationError, markForReanalysis, saveAnalysis, updateRefBreakdown } from '../core/analysis.ts';
import type { BreakdownPatch } from '../core/analysis.ts';
import { originalVideo, renderBrief } from '../core/brief.ts';
import { CATEGORIES, CATEGORY_LABELS, isVideoCategory } from '../core/categories.ts';
import { authToken, paths } from '../core/config.ts';
import { FamilyNotFoundError, listFamilies, mergeFamilies, readFamily, renameFamily, updateFamily } from '../core/families.ts';
import { loadGuide } from '../core/guide/loadGuide.ts';
import { captureSettled, overallCapture } from '../core/captureState.ts';
import { RECIPE_DIR, readRecipe, saveRecipe } from '../core/recipes.ts';
import { RefNotFoundError, itemDir, listRefs, readRef, refFiles, renderBody } from '../core/refStore.ts';
import type { Ref } from '../core/refStore.ts';
import type { Family, Source } from '../core/schema.ts';
import { counts, searchRefs } from '../core/searchIndex.ts';
import type { RefCard } from '../core/searchIndex.ts';
import { sliceTall, toModelJpeg } from '../capture/media.ts';
import { makeLinker } from './links.ts';
import type { Linker } from './links.ts';
import type { FramesManifest } from '../capture/media.ts';
import { soundReady } from '../capture/measure.ts';
import { readSound } from '../capture/sound.ts';
import { shotsMarkdown } from '../core/shots.ts';
import { SOUND_DIR, SOUND_MAPS, soundMarkdown, transcriptPieces } from '../core/sound.ts';

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.tif', '.tiff']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv']);
const IMAGES_PER_PAGE = 8;
const GET_REF_IMAGES = 4;
const PAGE_TEXT_CHARS = 3000;
const FULL_PAGE_SLICE_HEIGHT = 1600;
const FULL_PAGE_MAX_SLICES = 4;
/** How long a tool call waits for sound that is still being measured before saying to come back. */
const SOUND_WAIT_MS = 40_000;

type Content = CallToolResult['content'];
type Pic = { label: string; load: () => Promise<Buffer> };

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const fail = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }], isError: true });

/** Server filesystem paths never reach the client: the library and profile folders are masked. */
function scrub(message: string): string {
  const { library, profile } = paths();
  return message.split(library).join('<library>').split(profile).join('<profile>');
}

/** Domain errors become a one-line tool error; nothing here ever surfaces as a protocol error. */
function guarded<A>(handler: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async args => {
    try {
      return await handler(args);
    } catch (error) {
      if (error instanceof AnalysisValidationError) return fail(['Not saved. Fix these and try again:', ...error.errors].join('\n'));
      if (error instanceof RefNotFoundError) return fail(`No ref matches "${error.idOrSlug}"`);
      if (error instanceof FamilyNotFoundError) return fail(error.message);
      const message = error instanceof Error ? error.message : String(error);
      return fail(scrub(message.split('\n')[0] || 'Unexpected error'));
    }
  };
}

/**
 * Resolves a ref by id, numeric string, slug or folder name. Read-only tools may also pass
 * `allowTitleSearch` to fall back to a fuzzy title search; tools that write must not, because
 * a typo'd slug could otherwise land on a different ref.
 */
async function findRef(input: string, opts: { allowTitleSearch?: boolean } = {}): Promise<Ref> {
  const wanted = input.trim().replace(/^#/, '');
  try {
    return await readRef(wanted);
  } catch (error) {
    if (!(error instanceof RefNotFoundError)) throw error;
    const searchable = opts.allowTitleSearch && !/^\d+$/.test(wanted) && /[\p{L}\p{N}]/u.test(wanted);
    const [card] = searchable ? searchRefs({ query: wanted, limit: 1 }) : [];
    if (!card) throw new RefNotFoundError(wanted);
    return readRef(card.id);
  }
}

const cardLine = (c: RefCard): string =>
  `#${c.id} ${c.slug} — ${c.title} · ${c.category} · ${c.family ?? 'no family'} · ${c.tags.length ? c.tags.join(', ') : 'no tags'}${c.recipe ? ' · recipe' : ''}`;

const RECIPE_FILES_LISTED = 60;

function byteSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** The ref's whole recipe for `get_ref`: details, the guide, its code files and one link to the zip. */
async function recipeBlock(ref: Ref, link: Linker): Promise<string | null> {
  const recipe = await readRecipe(ref);
  const meta = ref.fm.recipe;
  if (!recipe || !meta) return null;
  const details = [`Made with: ${meta.made_with.join(', ')}`];
  if (meta.credit) details.push(`Credit: ${meta.credit}`);
  if (meta.licence) details.push(`Licence: ${meta.licence}`);
  if (meta.upstream) details.push(`Upstream: ${meta.upstream}`);
  const lines = ['## Recipe', details.join(' · '), '', recipe.guide.trim(), ''];
  if (recipe.files.length) {
    const shown = recipe.files.slice(0, RECIPE_FILES_LISTED);
    lines.push(`### Code (${recipe.files.length} files)`, ...shown.map(f => `- ${f.path} (${byteSize(f.bytes)})`));
    if (recipe.files.length > shown.length) lines.push(`…and ${recipe.files.length - shown.length} more in the zip`);
  }
  if (recipe.hasZip) lines.push('', `All the code in one zip (link valid 7 days): ${link(path.join(ref.dir, RECIPE_DIR, 'code.zip'))}`);
  return lines.join('\n');
}

async function exists(file: string): Promise<boolean> {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function filesIn(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter(e => e.isFile() && !e.name.startsWith('.')).map(e => path.join(dir, e.name)).sort();
  } catch {
    return [];
  }
}

async function existing(files: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const file of files) if (await exists(file)) found.push(file);
  return found;
}

const hasExt = (set: Set<string>) => (file: string): boolean => set.has(path.extname(file).toLowerCase());

/** Item 1 is the ref folder itself; further items live in `items/<n>/`, laid out the same way. */
type Part = { n: number; dir: string; source: Source; title?: string; note?: string };

function partsOf(ref: Ref): Part[] {
  return [
    { n: 1, dir: ref.dir, source: ref.fm.source },
    ...(ref.fm.items ?? []).map(item => ({ n: item.n, dir: itemDir(ref, item.n), source: item.source, title: item.title, note: item.note })),
  ];
}

const partWhere = (part: Part): string => part.source.url ?? part.source.file_name ?? part.source.platform;

async function readFramesManifest(dir: string): Promise<FramesManifest | undefined> {
  try {
    return JSON.parse(await fs.readFile(path.join(dir, 'frames', 'frames.json'), 'utf8')) as FramesManifest;
  } catch {
    return undefined;
  }
}

const fromDir = (dir: string, file: string): string => path.resolve(dir, file);
const jpeg = (file: string): Pic['load'] => () => toModelJpeg(file);

async function sourceImages(dir: string): Promise<string[]> {
  return (await filesIn(path.join(dir, 'source'))).filter(hasExt(IMAGE_EXTENSIONS));
}

async function sourceVideo(ref: Ref): Promise<string | undefined> {
  return (await filesIn(refFiles(ref).source)).find(hasExt(VIDEO_EXTENSIONS));
}

/** Up to four images for `get_ref`: desktop + mobile, else a contact sheet + 2 key frames, else source images. */
async function keyImages(ref: Ref): Promise<Pic[]> {
  const { capture } = refFiles(ref);
  const shots = await existing([path.join(capture, 'desktop.png'), path.join(capture, 'mobile.png')]);
  if (shots.length) return shots.map(file => ({ label: path.basename(file), load: jpeg(file) }));

  const manifest = await readFramesManifest(ref.dir);
  if (manifest) {
    const [sheet] = await existing(manifest.sheets.map(s => fromDir(ref.dir, s.file)));
    const frames = await existing(manifest.sparse.map(f => fromDir(ref.dir, f.file)));
    const keys = frames.length > 2 ? [frames[Math.floor(frames.length / 3)], frames[Math.floor((2 * frames.length) / 3)]] : frames;
    const pics = [sheet, ...keys].filter((f): f is string => Boolean(f));
    if (pics.length) return pics.map(file => ({ label: path.basename(file), load: jpeg(file) }));
  }

  return (await sourceImages(ref.dir)).slice(0, GET_REF_IMAGES).map(file => ({ label: path.basename(file), load: jpeg(file) }));
}

/** Every image for analysis, in the order the brief fixes. Built once; encoding happens per page. */
async function analysisImages(ref: Ref): Promise<Pic[]> {
  const parts = partsOf(ref);
  const pics: Pic[] = [];
  for (const part of parts) {
    const prefix = parts.length > 1 ? `item ${part.n} · ` : '';
    for (const pic of await partImages(part.dir)) pics.push({ ...pic, label: prefix + pic.label });
  }
  return pics;
}

/** When each cell of a sheet was taken; sheets carry no stamps of their own. */
function sheetTimes(cells: number[]): string {
  return cells.length ? ` (4 across, read left to right: ${cells.map(t => `${t}s`).join(', ')})` : '';
}

/** What was measured in an item's video: its shots over the whole runtime, then its sound. */
async function videoFacts(dir: string, where: string): Promise<string[]> {
  const parts: string[] = [];
  const manifest = await readFramesManifest(dir);
  if (manifest?.cuts) parts.push(`## ${where}shots, measured over the whole runtime`, shotsMarkdown(manifest.cuts, manifest.duration));
  const sound = await readSound(dir);
  if (sound) parts.push(`## ${where}sound, measured`, soundMarkdown(sound));
  return parts;
}

/** Transcripts of every item, in pieces that each fit on one page after the first. */
async function transcripts(parts: Part[]): Promise<string[]> {
  const out: string[] = [];
  for (const part of parts) {
    const sound = await readSound(part.dir);
    const pieces = sound ? transcriptPieces(sound) : [];
    pieces.forEach((piece, i) => out.push([
      `## ${parts.length > 1 ? `item ${part.n} ` : ''}transcript${pieces.length > 1 ? `, part ${i + 1} of ${pieces.length}` : ''} (machine-made, with times)`,
      'For structure, pace and timing. Describe how it is written; never copy its lines into the breakdown or a recipe.',
      '',
      piece,
    ].join('\n')));
  }
  return out;
}

/** One item's images, in the order the brief fixes. */
async function partImages(dir: string): Promise<Pic[]> {
  const capture = path.join(dir, 'capture');
  const pics: Pic[] = [];
  for (const name of ['desktop.png', 'tablet.png', 'mobile.png']) {
    const file = path.join(capture, name);
    if (await exists(file)) pics.push({ label: `capture/${name}`, load: jpeg(file) });
  }
  const fullPage = path.join(capture, 'full-page.png');
  if (await exists(fullPage)) {
    try {
      // Count from the image height; the slices themselves are only encoded when a page needs them.
      const { height = 0 } = await sharp(fullPage).metadata();
      const count = Math.min(FULL_PAGE_MAX_SLICES, Math.ceil(height / FULL_PAGE_SLICE_HEIGHT));
      let slices: Promise<Buffer[]> | undefined;
      for (let i = 0; i < count; i++) {
        pics.push({
          label: `capture/full-page.png slice ${i + 1}/${count}`,
          load: async () => (await (slices ??= sliceTall(fullPage, FULL_PAGE_SLICE_HEIGHT, FULL_PAGE_MAX_SLICES)))[i],
        });
      }
    } catch {
      // An unreadable full-page screenshot is skipped like a missing one.
    }
  }
  const manifest = await readFramesManifest(dir);
  if (manifest) {
    for (const [sheets, what] of [[manifest.sheets, 'contact sheet'], [manifest.overview ?? [], 'whole-runtime sheet']] as const) {
      for (const sheet of sheets) {
        const file = fromDir(dir, sheet.file);
        if (await exists(file)) pics.push({ label: `${what} ${path.basename(file)}${sheetTimes(sheet.cells)}`, load: jpeg(file) });
      }
    }
    for (const name of SOUND_MAPS) {
      const file = path.join(dir, SOUND_DIR, name);
      if (await exists(file)) pics.push({ label: `sound/${name}: waveform over spectrogram (low notes at the bottom), an orange tick at every cut`, load: jpeg(file) });
    }
    for (const frame of manifest.sparse) {
      const file = fromDir(dir, frame.file);
      if (await exists(file)) pics.push({ label: `frame ${path.basename(file)} at ${frame.t}s`, load: jpeg(file) });
    }
  }
  for (const file of await sourceImages(dir)) pics.push({ label: `source/${path.basename(file)}`, load: jpeg(file) });
  return pics;
}

async function renderPics(pics: Pic[]): Promise<{ images: Content; skipped: string[] }> {
  const images: Content = [];
  const skipped: string[] = [];
  for (const pic of pics) {
    try {
      images.push({ type: 'image', data: (await pic.load()).toString('base64'), mimeType: 'image/jpeg' });
    } catch {
      skipped.push(pic.label);
    }
  }
  return { images, skipped };
}

async function pathsBlock(ref: Ref, link: Linker): Promise<string> {
  // A ref with a recipe carries the full guide; its dense frame links would only crowd it out.
  const withFrames = !ref.fm.recipe;
  const lines = [
    'Download with curl -o <name> "<link>" when a file is needed locally.',
    `ref.md: ${link(path.join(ref.dir, 'ref.md'))}`,
  ];
  const parts = partsOf(ref);
  for (const part of parts) {
    const label = (title: string) => (parts.length > 1 ? `Item ${part.n} ${title.toLowerCase()}` : title);
    if (parts.length > 1) lines.push(`### Item ${part.n}: ${part.title ? `${part.title} · ` : ''}${partWhere(part)}`);
    const group = (title: string, files: string[]) => {
      if (files.length) lines.push(`${label(title)}:`, ...files.map(f => `- ${link(f)}`));
    };
    group('Source files', await filesIn(path.join(part.dir, 'source')));
    group('Capture files', await filesIn(path.join(part.dir, 'capture')));
    if (withFrames) group('Frames', await filesIn(path.join(part.dir, 'frames')));
    group('Sound (measurements, transcript and pictures)', await filesIn(path.join(part.dir, SOUND_DIR)));
    const scroll = path.join(part.dir, 'capture', 'scroll.mp4');
    if (await exists(scroll)) lines.push(`${label('Scroll recording')}: ${link(scroll)}`);
  }
  return lines.join('\n');
}

function sourceSummary(ref: Ref): string {
  const s = ref.fm.source;
  const more = ref.fm.items?.length;
  return [s.platform, s.url ?? s.file_name, s.author && `by ${s.author}`, more && `${more + 1} items`].filter(Boolean).join(' · ');
}

function familyMarkdown(family: Family, members: RefCard[]): string {
  const lines = [`# ${family.name}`, `slug: ${family.slug} · status: ${family.status}`, '', family.idea, ''];
  lines.push('## Traits', ...family.traits.map(t => `- ${t}`), '');
  lines.push('## How to apply', ...family.how_to_apply.map(h => `- ${h}`), '');
  lines.push(`## Members (${members.length})`, ...(members.length ? members.map(cardLine) : ['none']));
  return lines.join('\n');
}

/** What a saved video analysis still lacks, as next steps for the analyst. */
async function videoGaps(ref: Ref): Promise<string[]> {
  if (!isVideoCategory(ref.fm.category)) return [];
  const gaps: string[] = [];
  const sounds = await Promise.all(partsOf(ref).map(part => readSound(part.dir)));
  if (!ref.fm.sections.sound?.length && sounds.some(sound => sound?.audible)) {
    gaps.push('Missing: this video has measured sound but no `sound` section. Add sections.sound and call save_analysis again.');
  }
  if (ref.fm.category === 'videography' && !ref.fm.recipe) {
    gaps.push('Missing: the recipe. Write the script-to-export guide described on page 1 and save it with save_recipe.');
  }
  return gaps;
}

const readOnly = { readOnlyHint: true } as const;

const ANALYSE_PROMPT = `Analyse the new refs in the Design Curation library.

1. Call \`list_pending\` to see which refs are ready. If none are ready, say so and stop (mention any that are still capturing or need a sign-in).
2. For each ready ref:
   - Call \`get_ref_for_analysis\` with page 1 and keep paging (page 2, 3, ...) until the last page, so you have seen every image.
   - Write the analysis following the guide on page 1: use values, not mood words, and mark estimates as estimated.
   - For a video, write the \`sound\` section from the measured sound and the transcript, not from guesses.
   - Call \`save_analysis\`. If it returns errors, fix exactly the fields named and save again.
   - For a Videography ref without a recipe, write the script-to-export guide the page 1 instructions describe and save it with \`save_recipe\`.
   - If the ref joined an existing family and changes what that family has in common, call \`update_family\` to revise its traits and how_to_apply.
3. When every ref is saved, call \`review_families\`.
4. Report to the user: which refs you analysed, any family changes (new, revised), and merge suggestions. Only suggest merges or renames; \`merge_families\` and \`rename_family\` run only after the user confirms in chat.`;

const LOCAL_BASE = 'http://127.0.0.1:4637';

export type McpServerOptions = {
  link?: Linker;
  /**
   * Runs before every tool call. The local (stdio) server uses it to make sure the library server is up,
   * since media links point at it. A failure here never fails the tool.
   */
  beforeTool?: () => Promise<void>;
};

export function createMcpServer(opts: McpServerOptions = {}): McpServer {
  const link = opts.link ?? makeLinker(LOCAL_BASE, authToken());
  const tool = <A>(handler: (args: A) => Promise<CallToolResult>) => guarded<A>(async args => {
    await opts.beforeTool?.().catch(() => undefined);
    return handler(args);
  });
  const server = new McpServer({ name: 'design-curation', version: '0.1.0' });

  server.registerTool('search_refs', {
    description:
      "Search the user's design reference library (websites, apps, photography, videography, graphic, motion graphics). Use when the user mentions a design ref, a style family or wants visual direction. Returns compact cards; open one with get_ref. " +
      'Includes film styles and video shots with full recipes (guide and code) for HyperFrames and Remotion; pass recipe: true to see only those.',
    inputSchema: {
      query: z.string().optional().describe('Words to find in title, idea, tags, fonts, palette roles and sections'),
      category: z.enum(CATEGORIES).optional(),
      family: z.string().optional().describe('Family slug'),
      tags: z.array(z.string()).optional().describe('Every tag must match'),
      recipe: z.boolean().optional().describe('Only refs with a full recipe (guide and code)'),
      limit: z.number().int().min(1).max(100).default(20),
    },
    annotations: readOnly,
  }, tool(async ({ query, category, family, tags, recipe, limit }) => {
    const cards = searchRefs({ query, category, family, tags, recipe, limit });
    return text(cards.length ? cards.map(cardLine).join('\n') : 'No refs match.');
  }));

  server.registerTool('get_ref', {
    description:
      "Open one design ref: its full breakdown, download links (valid 7 days) and up to 4 key images. Use before building anything 'in the style of' a ref. `ref` is an id, slug or title. Photography refs include their Lightroom settings; Motion Graphics refs include the original video link.",
    inputSchema: {
      ref: z.string().describe('Id, slug or title'),
      include_media: z.boolean().default(true),
    },
    annotations: readOnly,
  }, tool(async ({ ref: input, include_media }) => {
    const ref = await findRef(input, { allowTitleSearch: true });
    const body = renderBody(ref.fm).trim();
    const recipe = await recipeBlock(ref, link);
    // The body ends with a short pointer to the recipe; the full one replaces it here.
    const breakdown = recipe ? body.slice(0, body.lastIndexOf('\n## Recipe')).trim() : body;
    const parts = [breakdown, ...(recipe ? [recipe] : []), '## Files (download links, valid 7 days)', await pathsBlock(ref, link)];
    if (ref.fm.category === 'photography' && ref.fm.tool_settings?.lightroom) {
      parts.push('## Lightroom settings (estimated; merge into a style.json base)', '```json', JSON.stringify(ref.fm.tool_settings.lightroom, null, 2), '```');
    }
    if (ref.fm.category === 'motion') {
      const video = await sourceVideo(ref);
      parts.push(
        '## Motion Graphics',
        'Call get_brief with format "style-guide" for this ref in the docs/style_guide.md outline, ready to save into a project and fill in its own brand column.',
        video ? `Original video: ${link(video)}` : 'Original video: not in source/ (check the Files list).',
      );
    }
    if (!include_media) return text(parts.join('\n\n'));
    const { images, skipped } = await renderPics(await keyImages(ref));
    if (skipped.length) parts.push(`Could not read: ${skipped.join(', ')}`);
    return { content: [{ type: 'text', text: parts.join('\n\n') }, ...images] };
  }));

  server.registerTool('get_family', {
    description: 'Read one style family: its idea, shared traits, how to apply it and its member refs. Use when a ref names a family or the user wants a look shared by several refs.',
    inputSchema: { slug: z.string() },
    annotations: readOnly,
  }, tool(async ({ slug }) => {
    const family = await readFamily(slug);
    return text(familyMarkdown(family, searchRefs({ family: slug })));
  }));

  server.registerTool('get_brief', {
    description:
      'Combine one or more refs into a single markdown brief (palette, type, layout, motion, direction, sources). Use for "mix ref 12\'s type with ref 4\'s motion". format "style-guide" renders Motion Graphics refs in the docs/style_guide.md outline for a HyperFrames project.',
    inputSchema: {
      refs: z.array(z.string()).min(1).describe('Ids, slugs or titles'),
      format: z.enum(['brief', 'style-guide']).default('brief'),
    },
    annotations: readOnly,
  }, tool(async ({ refs, format }) => {
    const found: Ref[] = [];
    for (const input of refs) found.push(await findRef(input, { allowTitleSearch: true }));
    const brief = renderBrief(found, format);
    if (format !== 'style-guide') return text(brief);
    const videos: string[] = [];
    for (const ref of found) {
      const file = originalVideo(ref.fm, ref.dir);
      if (!file) continue;
      const url = link(file);
      const exp = Number(new URL(url).searchParams.get('exp'));
      const until = Number.isFinite(exp) && exp > 0 ? new Date(exp * 1000).toISOString().slice(0, 10) : undefined;
      videos.push(`Original video for #${ref.fm.id}${until ? ` (valid until ${until})` : ''}: ${url}`);
    }
    return text(videos.length ? `${brief}\n${videos.join('\n')}\n` : brief);
  }));

  server.registerTool('list_families', {
    description: 'List every style family with its idea and member count. Use to see what looks the library already groups together.',
    annotations: readOnly,
  }, tool(async () => {
    const families = await listFamilies();
    if (!families.length) return text('No families yet.');
    return text(families.map(f => `${f.slug} — ${f.name} · ${f.status} · ${f.members.length} members\n  ${f.idea}`).join('\n'));
  }));

  server.registerTool('list_categories', {
    description: 'Count refs per category (web, app, photography, videography, graphic, motion). Use to see what the library holds.',
    annotations: readOnly,
  }, tool(async () => {
    const c = counts();
    const lines = CATEGORIES.map(key => `${key} (${CATEGORY_LABELS[key]}): ${c.byCategory[key]}`);
    return text([...lines, `total: ${c.total} · pending analysis: ${c.pending}`].join('\n'));
  }));

  server.registerTool('list_pending', {
    description:
      'List refs waiting for analysis. Use first when the user says "analyse new refs". Refs still capturing, waiting for a sign-in or failed are listed separately with the reason, because they cannot be analysed yet.',
    annotations: readOnly,
  }, tool(async () => {
    const { refs, errors } = await listRefs();
    const waiting = refs.filter(r => r.fm.status !== 'analysed');
    const ready = waiting.filter(r => r.fm.status === 'pending' && captureSettled(r.fm));
    const blocked = waiting.filter(r => !ready.includes(r));
    const lines: string[] = [];
    if (ready.length) {
      lines.push(`${ready.length} ready to analyse:`, ...ready.map(r => `#${r.fm.id} ${r.fm.slug} — ${r.fm.title} · ${r.fm.category} · ${sourceSummary(r)}`));
    } else {
      lines.push('No refs are ready to analyse.');
    }
    if (blocked.length) {
      const reason = (r: Ref): string => {
        const { state, error } = overallCapture(r.fm);
        if (state === 'queued') return 'waiting to be captured';
        if (state === 'capturing') return 'capture in progress';
        if (state === 'signin_needed') return 'sign-in needed (the user clicks "Sign in" on the ref in the app)';
        return `capture failed${error ? `: ${scrub(error)}` : ''}`;
      };
      lines.push('', 'Not ready yet:', ...blocked.map(r => `#${r.fm.id} ${r.fm.slug} — ${r.fm.title} · ${overallCapture(r.fm).state}: ${reason(r)}`));
    }
    if (errors.length) lines.push('', 'Unreadable ref folders (skipped):', ...errors.map(e => `${path.basename(e.dir)}: ${scrub(e.message)}`));
    return text(lines.join('\n'));
  }));

  server.registerTool('get_ref_for_analysis', {
    description:
      'Everything needed to analyse one pending ref: the writing guide for its category, source metadata, captured styles and text, the family list, and its images (8 per page). Page 1 carries the guide and metadata; keep calling with the next page until "Page N of N". Use after list_pending.',
    inputSchema: {
      ref: z.string().describe('Id, slug or title'),
      page: z.number().int().min(1).default(1),
    },
    annotations: readOnly,
  }, tool(async ({ ref: input, page }) => {
    const ref = await findRef(input, { allowTitleSearch: true });
    const isVideo = isVideoCategory(ref.fm.category);
    const sound = isVideo && page === 1 ? await soundReady(ref, SOUND_WAIT_MS) : { state: 'ready' as const };
    if (sound.state === 'measuring') {
      return text(`The sound of #${ref.fm.id} is still being measured (levels, what plays, transcript). A short clip takes under a minute, a 20-minute video several. Wait a minute, then call get_ref_for_analysis again with page 1.`);
    }
    const pics = await analysisImages(ref);
    const scripts = isVideo ? await transcripts(partsOf(ref)) : [];
    const pages = Math.max(1, Math.ceil(pics.length / IMAGES_PER_PAGE), scripts.length ? scripts.length + 1 : 1);
    if (page > pages) return fail(`Page ${page} is out of range: #${ref.fm.id} has ${pages} page${pages === 1 ? '' : 's'}.`);

    const parts: string[] = [];
    if (page === 1) {
      const meta = {
        id: ref.fm.id, slug: ref.fm.slug, title: ref.fm.title, category: ref.fm.category, status: ref.fm.status,
        source: ref.fm.source, capture: ref.fm.capture, user_notes: ref.fm.user_notes, locked_fields: ref.fm.locked_fields,
        ...(ref.fm.items?.length && { items: ref.fm.items }),
        ...(isVideo && { has_recipe: Boolean(ref.fm.recipe) }),
      };
      parts.push(await loadGuide(ref.fm.category));
      parts.push('## Source metadata', '```json', scrub(JSON.stringify(meta, null, 2)), '```');
      const refParts = partsOf(ref);
      if (refParts.length > 1) {
        parts.push(
          `## This ref holds ${refParts.length} items`,
          'They are one design seen in several places (pages of one site, screens, shots of one series): write a single analysis that covers what they share, and name the item when a detail belongs to only one. Image labels start with the item number.',
          ...refParts.map(part => `- item ${part.n}: ${part.title ? `${part.title} · ` : ''}${partWhere(part)}${part.note ? ` · note: ${part.note}` : ''}`),
        );
      }
      // Later items get less page text, so a ref with many pages stays readable.
      const textLimit = refParts.length > 1 ? Math.max(800, Math.floor(PAGE_TEXT_CHARS * 2 / refParts.length)) : PAGE_TEXT_CHARS;
      for (const part of refParts) {
        const where = refParts.length > 1 ? `item ${part.n} ` : '';
        const capture = path.join(part.dir, 'capture');
        try {
          parts.push(`## ${where}capture/styles.json`, '```json', (await fs.readFile(path.join(capture, 'styles.json'), 'utf8')).trim(), '```');
        } catch { /* no styles for this item */ }
        try {
          const pageText = await fs.readFile(path.join(capture, 'page.md'), 'utf8');
          const cut = pageText.length > textLimit;
          parts.push(`## ${where}capture/page.md`, pageText.slice(0, textLimit) + (cut ? `\n[truncated at ${textLimit} characters]` : ''));
        } catch { /* no page text for this item */ }
        if (isVideo) parts.push(...await videoFacts(part.dir, where));
      }
      if (sound.state === 'failed') parts.push(`The sound couldn't be measured (${scrub(sound.reason)}). Say so in analysis_notes and leave the \`sound\` section out.`);
      const families = await listFamilies();
      parts.push('## Families (assign one by slug, or propose a new one)');
      parts.push(...(families.length
        ? families.map(f => `- ${f.slug} (${f.status}, ${f.members.length} members): ${f.idea}\n  traits: ${f.traits.join('; ')}`)
        : ['none yet: propose a new family']));
    }

    // Page 1 is full already, so the words start on page 2.
    const script = page > 1 ? scripts[page - 2] : undefined;
    if (script) parts.push(script);

    const slice = pics.slice((page - 1) * IMAGES_PER_PAGE, page * IMAGES_PER_PAGE);
    const { images, skipped } = await renderPics(slice);
    const shown = slice.filter(p => !skipped.includes(p.label));
    parts.push(
      `## Images on this page (${images.length}, in order)`,
      ...(shown.length ? shown.map((p, i) => `${i + 1}. ${p.label}`) : ['none: no captured images for this ref']),
    );
    if (skipped.length) parts.push(`Could not read: ${skipped.join(', ')}`);
    parts.push(page < pages ? `Page ${page} of ${pages}. More remains: call get_ref_for_analysis again with page: ${page + 1}.` : `Page ${page} of ${pages}.`);
    return { content: [{ type: 'text', text: parts.join('\n\n') }, ...images] };
  }));

  server.registerTool('save_analysis', {
    description:
      'Save the analysis you wrote for a ref (validated against the category template). On errors every bad field is named on its own line: fix and call again. Use after reading the ref with get_ref_for_analysis. Fields the user locked are kept.',
    inputSchema: {
      ref: z.string().describe('Id, slug or title'),
      analysis: z.record(z.string(), z.unknown()).describe('The analysis object, shaped as the guide on page 1 describes'),
    },
  }, tool(async ({ ref: input, analysis }) => {
    const ref = await findRef(input);
    const result = await saveAnalysis(ref.fm.id, analysis);
    if (!result.ok) return fail(['Not saved. Fix these and call save_analysis again:', ...result.errors].join('\n'));
    const slug = result.ref.fm.family;
    const locked = result.ref.fm.locked_fields.includes('family');
    let where = 'no family';
    if (slug) {
      const note = result.familyCreated ? ' (new, proposed)' : locked ? (result.family ? ' (locked)' : ' (locked; no family file)') : '';
      where = `family ${slug}${note}`;
    }
    const missing = await videoGaps(result.ref);
    return text(`Saved #${result.ref.fm.id} → ${where}${missing.map(line => `\n${line}`).join('')}\nNext: if this ref changes what its family has in common, call update_family to revise traits and how_to_apply. After the last ref, call review_families.`);
  }));

  server.registerTool('save_recipe', {
    description:
      "Save a full recipe guide (markdown) on a ref: the script-to-export guide every Videography analysis ends with, or when the user asks you to write down how to rebuild something. Replaces the guide and keeps any code already attached, and the credit, licence and upstream link unless you pass new ones. At most 45,000 characters. Use get_ref afterwards to check it.",
    inputSchema: {
      ref: z.string().describe('Id, slug or title'),
      guide: z.string().describe('The whole guide, in markdown'),
      made_with: z.array(z.string()).min(1).describe('What it is built with, such as davinci resolve, remotion or hyperframes'),
      credit: z.string().optional(),
      licence: z.string().optional(),
      upstream: z.string().optional().describe('An http(s) link to where it came from'),
    },
  }, tool(async ({ ref: input, guide, made_with, credit, licence, upstream }) => {
    const ref = await findRef(input);
    // Details left out are kept from the recipe being replaced, so an edit never drops its credit or licence.
    const old = ref.fm.recipe;
    const meta = Object.fromEntries(Object.entries({
      made_with,
      key: old?.key,
      credit: credit ?? old?.credit,
      licence: licence ?? old?.licence,
      upstream: upstream ?? old?.upstream,
    }).filter(([, v]) => v !== undefined));
    const next = await saveRecipe(ref.fm.id, { guide, meta });
    return text(`Saved the recipe on #${next.fm.id} (${guide.length} characters).`);
  }));

  server.registerTool('update_ref', {
    description:
      'Change parts of a ref when the user asks ("in ref 12 the accent is actually #D16D59"). `changes` may hold title, idea, tags, palette, fonts, sections (per-key), direction_web_app, tool_settings, family (slug) or user_notes. Validated; changed fields are locked so re-analysis keeps them. It cannot change category.',
    inputSchema: {
      ref: z.string().describe('Id, slug or title'),
      changes: z.record(z.string(), z.unknown()),
    },
  }, tool(async ({ ref: input, changes }) => {
    const ref = await findRef(input);
    const next = await updateRefBreakdown(ref.fm.id, changes as BreakdownPatch);
    return text(`Updated #${next.fm.id}: ${Object.keys(changes).join(', ')} (locked against re-analysis)`);
  }));

  server.registerTool('update_family', {
    description: "Revise a family's idea, shared traits or how-to-apply, for example after new members join and change what the family has in common. Pass only the fields to change.",
    inputSchema: {
      slug: z.string(),
      idea: z.string().optional(),
      traits: z.array(z.string()).optional(),
      how_to_apply: z.array(z.string()).optional(),
    },
  }, tool(async ({ slug, idea, traits, how_to_apply }) => {
    if (idea === undefined && traits === undefined && how_to_apply === undefined) return fail('Nothing to update: pass idea, traits or how_to_apply.');
    const family = await updateFamily(slug, { idea, traits, how_to_apply });
    return text(familyMarkdown(family, searchRefs({ family: slug })));
  }));

  server.registerTool('review_families', {
    description:
      'List every family with its traits, member count and status, and flag one-member families. Run at the end of "analyse new refs". Suggest merges to the user; do not merge without confirmation.',
    annotations: readOnly,
  }, tool(async () => {
    const families = await listFamilies();
    if (!families.length) return text('No families yet.');
    const lines = families.map(f => `${f.slug} — ${f.name} · ${f.status} · ${f.members.length} members\n  idea: ${f.idea}\n  traits: ${f.traits.join('; ')}`);
    const single = families.filter(f => f.members.length === 1).map(f => f.slug);
    const empty = families.filter(f => f.members.length === 0).map(f => f.slug);
    lines.push('', `One-member families: ${single.length ? single.join(', ') : 'none'}`);
    if (empty.length) lines.push(`Families with no members: ${empty.join(', ')}`);
    lines.push('', 'Suggest merges to the user; do not merge without confirmation.');
    return text(lines.join('\n'));
  }));

  server.registerTool('merge_families', {
    description: 'Merge family `from` into `into`, moving every member ref. Only after the user has confirmed this exact merge in chat; set confirmed_by_user to true.',
    inputSchema: {
      from: z.string(),
      into: z.string(),
      confirmed_by_user: z.literal(true).describe('Must be true: the user confirmed this merge'),
    },
  }, tool(async ({ from, into }) => {
    await mergeFamilies(from, into);
    return text(`Merged family ${from} into ${into}. Its member refs now belong to ${into}.`);
  }));

  server.registerTool('rename_family', {
    description: 'Rename a family (its slug changes too, and every member ref follows). Only after the user has confirmed the new name in chat; set confirmed_by_user to true.',
    inputSchema: {
      slug: z.string(),
      new_name: z.string(),
      confirmed_by_user: z.literal(true).describe('Must be true: the user confirmed this rename'),
    },
  }, tool(async ({ slug, new_name }) => {
    const family = await renameFamily(slug, new_name);
    return text(`Renamed ${slug} → "${family.name}" (slug ${family.slug}).`);
  }));

  server.registerTool('reanalyse_ref', {
    description: 'Put a ref back in the pending queue so it can be analysed again (the previous analysis is kept in its history). Use when the user wants a ref redone, then run the analysis steps.',
    inputSchema: { ref: z.string().describe('Id, slug or title') },
  }, tool(async ({ ref: input }) => {
    const ref = await findRef(input);
    const next = await markForReanalysis(ref.fm.id);
    return text(`#${next.fm.id} ${next.fm.slug} is pending again.`);
  }));

  server.registerPrompt('analyse-new-refs', {
    description: 'Analyse every new ref in the Design Curation library, keep the style families tidy and report back.',
  }, () => ({ messages: [{ role: 'user', content: { type: 'text', text: ANALYSE_PROMPT } }] }));

  return server;
}
