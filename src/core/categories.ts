// Browser-safe: no Node imports. Shared by the server, the MCP and the web UI.

export const CATEGORIES = ['web', 'app', 'photography', 'videography', 'graphic', 'motion'] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABELS: Record<Category, string> = {
  web: 'Web',
  app: 'App',
  photography: 'Photography',
  videography: 'Videography',
  graphic: 'Graphic',
  motion: 'Motion Graphics',
};

export const CATEGORY_ROUTES: Record<Category, string> = {
  web: '/web',
  app: '/app',
  photography: '/photography',
  videography: '/videography',
  graphic: '/graphic',
  motion: '/motion',
};

export interface SectionSpec {
  key: string;
  label: string;
  required: boolean;
}

const OPTIONAL_SECTION_KEYS: ReadonlySet<string> = new Set(['states', 'texture', 'sound']);

function label(key: string): string {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function specs(...keys: string[]): SectionSpec[] {
  return keys.map(key => ({ key, label: label(key), required: !OPTIONAL_SECTION_KEYS.has(key) }));
}

/** Categories whose refs are videos: frames over the whole runtime, measured sound. */
export const isVideoCategory = (category: Category): boolean => category === 'motion' || category === 'videography';

export const SECTION_SPECS: Record<Category, SectionSpec[]> = {
  web: specs('layout', 'type', 'components', 'motion', 'responsive'),
  app: specs('layout', 'type', 'components', 'navigation', 'states', 'platform', 'motion', 'responsive'),
  photography: specs('light', 'composition', 'colour_grade', 'subject_mood', 'texture'),
  videography: specs('cut_map', 'camera_movement', 'framing', 'light', 'colour_grade', 'transitions', 'pace', 'sound'),
  graphic: specs('grid_layout', 'type', 'technique', 'texture', 'hierarchy'),
  motion: specs('look', 'type', 'rhythm', 'transitions', 'movement', 'holds', 'accent_rules', 'never_do', 'output', 'sound'),
};

export type ToolName = 'lightroom' | 'photoshop' | 'davinci';

export const TOOL_SETTINGS_FOR: Record<Category, ToolName[]> = {
  web: [],
  app: [],
  photography: ['lightroom', 'photoshop'],
  videography: ['davinci'],
  graphic: ['photoshop'],
  motion: [],
};

const HSL_COLOURS = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];

export const LIGHTROOM_KEYS: readonly string[] = [
  'Exposure2012', 'Contrast2012', 'Highlights2012', 'Shadows2012', 'Whites2012', 'Blacks2012',
  'Texture', 'Clarity2012', 'Dehaze', 'Vibrance', 'Saturation',
  'ParametricShadows', 'ParametricDarks', 'ParametricLights', 'ParametricHighlights',
  'IncrementalTemperature', 'IncrementalTint',
  ...['HueAdjustment', 'SaturationAdjustment', 'LuminanceAdjustment'].flatMap(prefix =>
    HSL_COLOURS.map(colour => `${prefix}${colour}`),
  ),
  'ColorGradeShadowHue', 'ColorGradeShadowSat', 'ColorGradeMidtoneHue', 'ColorGradeMidtoneSat',
  'ColorGradeHighlightHue', 'ColorGradeHighlightSat', 'ColorGradeBlending', 'ColorGradeBalance',
  'GrainAmount',
];
