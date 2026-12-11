import { z } from 'zod';
import { CATEGORIES } from './categories.ts';

export const Platform = z.enum([
  'upload', 'website', 'youtube', 'vimeo', 'x', 'instagram', 'pinterest', 'dribbble', 'behance', 'tiktok', 'whatships',
]);
export type Platform = z.infer<typeof Platform>;

export const CategoryEnum = z.enum(CATEGORIES);

export const PaletteEntry = z.object({
  hex: z.string().regex(/^#[0-9A-F]{6}$/, 'hex must be uppercase #RRGGBB'),
  role: z.string(),
  confidence: z.enum(['measured', 'estimated']),
});
export type PaletteEntry = z.infer<typeof PaletteEntry>;

export const FontEntry = z.object({
  name: z.string(),
  role: z.string(),
  size_hint: z.string().optional(),
  confidence: z.enum(['confirmed', 'estimated']),
});
export type FontEntry = z.infer<typeof FontEntry>;

export const Direction = z.object({
  carry_over: z.array(z.string()).min(1),
  adapt: z.array(z.string()).min(1),
  avoid: z.array(z.string()).min(1),
});
export type Direction = z.infer<typeof Direction>;

export const ToolSettings = z.object({
  lightroom: z.record(z.string(), z.number()).optional(),
  photoshop: z.array(z.string()).optional(),
  davinci: z.array(z.string()).optional(),
});
export type ToolSettings = z.infer<typeof ToolSettings>;

export const Source = z.object({
  kind: z.enum(['upload', 'link']),
  platform: Platform,
  url: z.string().optional(),
  original_post: z.string().optional(),
  page_url: z.string().optional(),
  author: z.string().optional(),
  file_name: z.string().optional(),
  hash: z.string().optional(),
  range: z.object({ start: z.number(), end: z.number() }).optional(),
});
export type Source = z.infer<typeof Source>;

export const CaptureState = z.object({
  state: z.enum(['queued', 'capturing', 'done', 'failed', 'signin_needed']),
  error: z.string().optional(),
  updated: z.string(),
});
export type CaptureState = z.infer<typeof CaptureState>;

/**
 * A further design held by a ref, after the first one (which is `source` and `capture` themselves).
 * Its files live in `items/<n>/` inside the ref folder, laid out like the ref's own.
 */
export const RefItem = z.object({
  n: z.number().int().min(2),
  added: z.string(),
  /** Found by capture (a page or post title), else unset. */
  title: z.string().optional(),
  note: z.string().optional(),
  source: Source,
  capture: CaptureState,
});
export type RefItem = z.infer<typeof RefItem>;

/** A ref's recipe: a full guide in `recipe/guide.md` and, optionally, code in `recipe/code/` and `recipe/code.zip`. */
export const RecipeMeta = z.object({
  /** What the attached code runs on, such as `remotion` or `hyperframes`. */
  made_with: z.array(z.string().min(1)).min(1),
  /** A stable id, so a second import of the same recipe skips it. */
  key: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+$/, 'key must look like source/name').optional(),
  credit: z.string().optional(),
  licence: z.string().optional(),
  upstream: z.string().regex(/^https?:\/\//i, 'upstream must be an http(s) link').optional(),
  updated: z.string(),
});
export type RecipeMeta = z.infer<typeof RecipeMeta>;

const Sections = z.record(z.string(), z.array(z.string()));

export const AnalysisSnapshot = z.object({
  analysed: z.string(),
  idea: z.string(),
  tags: z.array(z.string()),
  palette: z.array(PaletteEntry),
  fonts: z.array(FontEntry),
  sections: Sections,
  direction_web_app: Direction,
  tool_settings: ToolSettings.optional(),
  family: z.string().optional(),
});
export type AnalysisSnapshot = z.infer<typeof AnalysisSnapshot>;

export const RefFrontMatter = z.object({
  id: z.number().int(),
  slug: z.string(),
  title: z.string(),
  category: CategoryEnum,
  status: z.enum(['pending', 'analysed', 'capture_failed']),
  added: z.string(),
  analysed: z.string().optional(),
  source: Source,
  /** The first item's capture. `overallCapture` sums it up with the further items'. */
  capture: CaptureState,
  /** Further designs in this ref (more pages of a site, more images or videos). */
  items: z.array(RefItem).optional(),
  idea: z.string().optional(),
  family: z.string().optional(),
  tags: z.array(z.string()),
  palette: z.array(PaletteEntry),
  fonts: z.array(FontEntry),
  sections: Sections,
  direction_web_app: Direction.optional(),
  tool_settings: ToolSettings.optional(),
  analysis_notes: z.string().optional(),
  user_notes: z.string().optional(),
  /** Set when the ref holds a recipe; the guide itself stays in `recipe/guide.md`. */
  recipe: RecipeMeta.optional(),
  locked_fields: z.array(z.string()),
  previous: z.array(AnalysisSnapshot),
});
export type RefFrontMatter = z.infer<typeof RefFrontMatter>;

export const FamilyRef = z.union([
  z.object({ slug: z.string() }),
  z.object({
    new: z.literal(true),
    name: z.string(),
    idea: z.string(),
    traits: z.array(z.string()),
    how_to_apply: z.array(z.string()),
  }),
]);
export type FamilyRef = z.infer<typeof FamilyRef>;

export const Analysis = z.object({
  title: z.string().optional(),
  idea: z.string(),
  tags: z.array(z.string()).min(1).max(12),
  palette: z.array(PaletteEntry).min(1),
  fonts: z.array(FontEntry),
  sections: Sections,
  direction_web_app: Direction,
  tool_settings: ToolSettings.optional(),
  family: FamilyRef,
  analysis_notes: z.string().optional(),
});
export type Analysis = z.infer<typeof Analysis>;

export const Family = z.object({
  slug: z.string(),
  name: z.string(),
  idea: z.string(),
  traits: z.array(z.string()),
  how_to_apply: z.array(z.string()),
  status: z.enum(['proposed', 'accepted']),
  created: z.string(),
});
export type Family = z.infer<typeof Family>;
