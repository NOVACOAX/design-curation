import type { Analysis, RefFrontMatter } from '../src/core/schema.ts';
import type { Ref } from '../src/core/refStore.ts';

/** A fully valid pending ref front matter; override any field per test. */
export function minimalRef(overrides: Partial<RefFrontMatter> = {}): RefFrontMatter {
  return {
    id: 1,
    slug: 'stillpage',
    title: 'Stillpage',
    category: 'web',
    status: 'pending',
    added: '2026-11-13T09:00:00.000Z',
    source: { kind: 'link', platform: 'website', url: 'https://example.com/' },
    capture: { state: 'queued', updated: '2026-11-13T09:00:00.000Z' },
    tags: [],
    palette: [],
    fonts: [],
    sections: {},
    locked_fields: [],
    previous: [],
    ...overrides,
  };
}

const DIRECTION = {
  carry_over: ['Single 12-column grid with 96px outer margins'],
  adapt: ['Swap the serif for the project face at the same 72px size'],
  avoid: ['Drop shadows heavier than 0 8px 24px at 8% black'],
};

/** A valid photography analysis (Lightroom keys use the style.json names). */
export function photoAnalysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    idea: 'Low winter sun through a window, faded warm film grade',
    tags: ['film', 'warm', 'window-light'],
    palette: [
      { hex: '#D9A66C', role: 'highlight', confidence: 'estimated' },
      { hex: '#2B2320', role: 'shadow', confidence: 'estimated' },
    ],
    fonts: [],
    sections: {
      light: ['Hard side light from camera left, about 30 degrees above the horizon, late afternoon'],
      composition: ['Subject on the right third, 50mm equivalent, eye level, f/2 depth'],
      colour_grade: ['Shadows lifted to #2B2320, highlights warm at about 5200K'],
      subject_mood: ['Quiet portrait, one subject, 70 percent negative space'],
      texture: ['Fine grain, about 25 on the Lightroom grain slider'],
    },
    direction_web_app: DIRECTION,
    tool_settings: {
      lightroom: { Highlights2012: -40, Shadows2012: 25, Vibrance: 12, GrainAmount: 25 },
      photoshop: ['Dodge the window edge on a soft-light layer at 20 percent opacity'],
    },
    family: { slug: 'warm-film-light' },
    ...overrides,
  };
}

/** A valid web analysis. */
export function webAnalysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    idea: 'Warm editorial landing page with one serif headline',
    tags: ['editorial', 'serif', 'warm'],
    palette: [
      { hex: '#F3EEE6', role: 'ground', confidence: 'measured' },
      { hex: '#1B1712', role: 'ink', confidence: 'measured' },
    ],
    fonts: [{ name: 'Instrument Serif', role: 'headline', size_hint: '72px / 1.05', confidence: 'confirmed' }],
    sections: {
      layout: ['12-column grid, 96px margins at 1440, hero headline spans 8 columns'],
      type: ['Headline Instrument Serif 72px, body 16px / 1.5'],
      components: ['Pill button, 999px radius, 44px tall, ink fill'],
      motion: ['Hero lines rise 14px and fade over 600ms ease-out on load'],
      responsive: ['At 390 the headline drops to 40px and the grid becomes one column'],
    },
    direction_web_app: DIRECTION,
    family: { slug: 'warm-editorial-ui' },
    ...overrides,
  };
}

/** An analysed Motion Graphics ref, in the shape the store returns. */
export function motionRef(overrides: Partial<RefFrontMatter> = {}): Ref {
  const fm: RefFrontMatter = {
    ...minimalRef({
      id: 7,
      slug: 'pause-film',
      title: 'Pause film',
      category: 'motion',
      source: { kind: 'upload', platform: 'upload', file_name: 'pause.mp4' },
    }),
    status: 'analysed',
    analysed: '2026-11-13T10:00:00.000Z',
    idea: 'Warm off-white page, one serif headline, UI cards floating',
    tags: ['launch-film', 'serif'],
    palette: [
      { hex: '#F5F1EC', role: 'Ground', confidence: 'measured' },
      { hex: '#BC5C33', role: 'Accent', confidence: 'estimated' },
    ],
    fonts: [{ name: 'Tiempos-class serif', role: 'headline', size_hint: '92px at 1080', confidence: 'estimated' }],
    sections: {
      look: ['Flat frontal layout, soft cards on a warm ground'],
      type: ['Headline 92px, tracking -0.01em'],
      rhythm: ['Cut map 2.4s, 1.9s, 1.05s, 2.25s; about 82 BPM'],
      transitions: ['Blur-dissolve over 8 frames, text rises 6px'],
      movement: ['In-card punch-in 1.0 to 1.6x over 12 frames'],
      holds: ['End card holds 2.0s'],
      accent_rules: ['One accent per shot'],
      never_do: ['No hard cuts between scenes'],
      output: ['1920x1080, 30fps, 33s'],
    },
    ...overrides,
  };
  return { fm, dir: '/library/refs/0007-pause-film' };
}
