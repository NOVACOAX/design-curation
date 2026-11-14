import { z } from 'zod';
import { LIGHTROOM_KEYS, SECTION_SPECS, TOOL_SETTINGS_FOR } from './categories.ts';
import type { Category } from './categories.ts';
import { FamilyNotFoundError, proposeFamily, readFamily } from './families.ts';
import { readRef, writeRef } from './refStore.ts';
import type { Ref } from './refStore.ts';
import { Analysis } from './schema.ts';
import type { AnalysisSnapshot, Family, RefFrontMatter, ToolSettings } from './schema.ts';

const KEEP_PREVIOUS = 3;
const LIGHTROOM_KEY_SET: ReadonlySet<string> = new Set(LIGHTROOM_KEYS);

export class AnalysisValidationError extends Error {
  errors: string[];
  constructor(errors: string[]) {
    super(errors.join('\n'));
    this.name = 'AnalysisValidationError';
    this.errors = errors;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatPath(path: PropertyKey[]): string {
  if (!path.length) return '(root)';
  return path.reduce<string>((out, part) => {
    if (typeof part === 'number') return `${out}[${part}]`;
    return out ? `${out}.${String(part)}` : String(part);
  }, '');
}

function zodErrors(error: z.ZodError): string[] {
  return error.issues.map(issue => {
    const path = formatPath(issue.path);
    if (path.endsWith('.hex')) return `${path}: must be #RRGGBB uppercase`;
    if (path === 'family' && issue.code === 'invalid_union') {
      return 'family: must be {slug} of an existing family, or {new: true, name, idea, traits, how_to_apply}';
    }
    return `${path}: ${issue.message}`;
  });
}

function toolSettingsErrors(category: Category, tools: unknown): string[] {
  if (!isRecord(tools)) return [];
  const allowed: string[] = TOOL_SETTINGS_FOR[category];
  const errors: string[] = [];
  for (const [tool, value] of Object.entries(tools)) {
    if (value === undefined) continue;
    if (!allowed.includes(tool)) {
      errors.push(`tool_settings.${tool}: not used for ${category}`);
    } else if (tool === 'lightroom' && isRecord(value)) {
      for (const key of Object.keys(value)) {
        if (!LIGHTROOM_KEY_SET.has(key)) errors.push(`tool_settings.lightroom.${key}: unknown Lightroom key`);
      }
    }
  }
  return errors;
}

/** Required sections that are absent or empty; unknown extra sections are allowed. */
function sectionErrors(category: Category, sections: unknown): string[] {
  if (!isRecord(sections)) return [];
  return SECTION_SPECS[category]
    .filter(spec => spec.required)
    .filter(spec => {
      const items = sections[spec.key];
      return items === undefined || (Array.isArray(items) && items.length === 0);
    })
    .map(spec => `sections.${spec.key}: required for ${category}`);
}

export function validateAnalysis(
  category: Category,
  input: unknown,
): { ok: true; value: Analysis } | { ok: false; errors: string[] } {
  const parsed = Analysis.safeParse(input);
  const errors = parsed.success ? [] : zodErrors(parsed.error);
  if (isRecord(input)) {
    errors.push(...sectionErrors(category, input.sections ?? {}), ...toolSettingsErrors(category, input.tool_settings));
  }
  if (!parsed.success || errors.length) return { ok: false, errors };
  return { ok: true, value: parsed.data };
}

function snapshotOf(fm: RefFrontMatter): AnalysisSnapshot {
  const snapshot: AnalysisSnapshot = {
    analysed: fm.analysed ?? fm.added,
    idea: fm.idea ?? '',
    tags: fm.tags,
    palette: fm.palette,
    fonts: fm.fonts,
    sections: fm.sections,
    // A hand-edited analysed ref may lack a direction; the snapshot schema needs one.
    direction_web_app: fm.direction_web_app ?? { carry_over: ['(not recorded)'], adapt: ['(not recorded)'], avoid: ['(not recorded)'] },
  };
  if (fm.tool_settings) snapshot.tool_settings = fm.tool_settings;
  if (fm.family) snapshot.family = fm.family;
  return structuredClone(snapshot);
}

/**
 * Pure: returns a new front matter and never mutates its inputs.
 * Locked fields (`tags`, `family`, ..., or `sections.<key>`) keep the ref's current value.
 */
export function applyAnalysis(fm: RefFrontMatter, a: Analysis, resolvedFamilySlug: string): RefFrontMatter {
  const locked = new Set(fm.locked_fields);
  const next: RefFrontMatter = structuredClone(fm);
  const analysis = structuredClone(a);

  if (fm.analysed) next.previous = [...fm.previous.map(p => structuredClone(p)), snapshotOf(fm)].slice(-KEEP_PREVIOUS);

  if (!locked.has('title') && analysis.title) next.title = analysis.title;
  if (!locked.has('tags')) next.tags = analysis.tags;
  if (!locked.has('family')) next.family = resolvedFamilySlug;
  if (!locked.has('idea')) next.idea = analysis.idea;
  if (!locked.has('palette')) next.palette = analysis.palette;
  if (!locked.has('fonts')) next.fonts = analysis.fonts;
  if (!locked.has('direction_web_app')) next.direction_web_app = analysis.direction_web_app;
  if (!locked.has('tool_settings')) {
    if (analysis.tool_settings) next.tool_settings = analysis.tool_settings;
    else delete next.tool_settings;
  }

  const sections: Record<string, string[]> = {};
  for (const [key, items] of Object.entries(fm.sections)) {
    if (locked.has(`sections.${key}`)) sections[key] = structuredClone(items);
  }
  for (const [key, items] of Object.entries(analysis.sections)) {
    if (!locked.has(`sections.${key}`)) sections[key] = items;
  }
  next.sections = sections;

  if (analysis.analysis_notes) next.analysis_notes = analysis.analysis_notes;
  else delete next.analysis_notes;

  next.status = 'analysed';
  next.analysed = new Date().toISOString();
  return next;
}

export type SaveAnalysisResult =
  | { ok: true; ref: Ref; family: Family | undefined; familyCreated: boolean }
  | { ok: false; errors: string[] };

/** The family stays `undefined` only when `family` is locked and the locked slug has no family file. */
async function lockedFamily(slug: string | undefined): Promise<Family | undefined> {
  if (!slug) return undefined;
  try {
    return await readFamily(slug);
  } catch (error) {
    if (error instanceof FamilyNotFoundError) return undefined;
    throw error;
  }
}

export async function saveAnalysis(id: number | string, input: unknown): Promise<SaveAnalysisResult> {
  const ref = await readRef(id);
  const result = validateAnalysis(ref.fm.category, input);
  if (!result.ok) return result;
  const analysis = result.value;

  let family: Family | undefined;
  let familyCreated = false;
  if (ref.fm.locked_fields.includes('family')) {
    family = await lockedFamily(ref.fm.family);
  } else if ('slug' in analysis.family) {
    try {
      family = await readFamily(analysis.family.slug);
    } catch (error) {
      if (error instanceof FamilyNotFoundError) {
        return { ok: false, errors: [`family.slug: unknown family "${analysis.family.slug}"`] };
      }
      throw error;
    }
  } else {
    const { name, idea, traits, how_to_apply } = analysis.family;
    family = await proposeFamily({ name, idea, traits, how_to_apply });
    familyCreated = true;
  }

  const next: Ref = { fm: applyAnalysis(ref.fm, analysis, family?.slug ?? ''), dir: ref.dir };
  await writeRef(next);
  return { ok: true, ref: next, family, familyCreated };
}

export async function markForReanalysis(id: number | string): Promise<Ref> {
  const ref = await readRef(id);
  const next: Ref = { fm: { ...ref.fm, status: 'pending' }, dir: ref.dir };
  await writeRef(next);
  return next;
}

const BreakdownPatch = Analysis
  .pick({ title: true, idea: true, tags: true, palette: true, fonts: true, direction_web_app: true, tool_settings: true })
  .partial()
  .extend({
    sections: z.record(z.string(), z.array(z.string())).optional(),
    family: z.string().optional(),
    user_notes: z.string().optional(),
  })
  .strict();

export type BreakdownPatch = Partial<Pick<Analysis, 'title' | 'idea' | 'tags' | 'palette' | 'fonts' | 'direction_web_app' | 'tool_settings'>> & {
  sections?: Record<string, string[]>;
  family?: string;
  user_notes?: string;
};

/** Edits from chat (MCP `update_ref`): validated, applied, and every patched key is locked against re-analysis. */
export async function updateRefBreakdown(id: number | string, patch: BreakdownPatch): Promise<Ref> {
  const ref = await readRef(id);
  const category = ref.fm.category;
  const parsed = BreakdownPatch.safeParse(patch);
  const errors = parsed.success ? [] : zodErrors(parsed.error);
  if (parsed.success) {
    const required = new Set(SECTION_SPECS[category].filter(spec => spec.required).map(spec => spec.key));
    for (const [key, items] of Object.entries(parsed.data.sections ?? {})) {
      if (required.has(key) && items.length === 0) errors.push(`sections.${key}: required for ${category}`);
    }
    errors.push(...toolSettingsErrors(category, parsed.data.tool_settings));
    if (parsed.data.family !== undefined) {
      try {
        await readFamily(parsed.data.family);
      } catch (error) {
        if (!(error instanceof FamilyNotFoundError)) throw error;
        errors.push(`family: unknown family "${parsed.data.family}"`);
      }
    }
  }
  if (!parsed.success || errors.length) throw new AnalysisValidationError(errors);

  const { sections, tool_settings, ...flat } = parsed.data;
  const fm: RefFrontMatter = structuredClone(ref.fm);
  const locks: string[] = [];
  for (const [key, value] of Object.entries(flat)) {
    if (value === undefined) continue;
    (fm as Record<string, unknown>)[key] = value;
    locks.push(key);
  }
  if (tool_settings) {
    fm.tool_settings = { ...fm.tool_settings, ...tool_settings } satisfies ToolSettings;
    locks.push('tool_settings');
  }
  for (const [key, items] of Object.entries(sections ?? {})) {
    fm.sections[key] = items;
    locks.push(`sections.${key}`);
  }
  fm.locked_fields = [...new Set([...fm.locked_fields, ...locks])];
  const next: Ref = { fm, dir: ref.dir };
  await writeRef(next);
  return next;
}
