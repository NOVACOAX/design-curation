// The arithmetic behind a sound report: levels, hits, tempo and how machine tags become sections.
// Pure functions over 16 kHz mono samples, so each one is tested on sounds made up for the purpose.
import type { CutSync, Hit, Loudness, SoundKind, SoundSection, Span, SpokenLine, Tempo } from '../core/sound.ts';

export const SAMPLE_RATE = 16_000;
/** One step of every envelope here: 10 ms. */
const HOP = SAMPLE_RATE / 100;
const STEPS_PER_SECOND = 100;
const FLOOR_DB = -100;

const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;

/** The value at share `p` (0 to 1) of the sorted numbers. */
export function percentile(values: ArrayLike<number>, p: number): number {
  const sorted = Float32Array.from(values).sort();
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : FLOOR_DB;
}

/** RMS level of every 10 ms, in dB, never below -100. */
export function envelopeDb(pcm: Float32Array): Float32Array {
  const out = new Float32Array(Math.floor(pcm.length / HOP));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = i * HOP; k < (i + 1) * HOP; k++) sum += pcm[k]! * pcm[k]!;
    out[i] = Math.max(FLOOR_DB, 10 * Math.log10(sum / HOP + 1e-12));
  }
  return out;
}

const SILENCE_DB = -50;
const MIN_SILENCE_STEPS = 30;

/** Stretches under -50 dB RMS that last at least 0.3 s. */
export function findSilences(db: Float32Array): Span[] {
  const out: Span[] = [];
  let from = -1;
  for (let i = 0; i <= db.length; i++) {
    if (i < db.length && db[i]! < SILENCE_DB) {
      if (from < 0) from = i;
    } else if (from >= 0) {
      if (i - from >= MIN_SILENCE_STEPS) out.push({ start: from / STEPS_PER_SECOND, end: i / STEPS_PER_SECOND });
      from = -1;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Spectrum
// ---------------------------------------------------------------------------

const FFT_SIZE = 512;
const FFT_BITS = Math.log2(FFT_SIZE);
const COS = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / FFT_SIZE));
const SIN = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / FFT_SIZE));
const WINDOW = Float64Array.from({ length: FFT_SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE));
const REVERSED = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
  let r = 0;
  for (let b = 0; b < FFT_BITS; b++) if (i & (1 << b)) r |= 1 << (FFT_BITS - 1 - b);
  return r;
});

/** In-place radix-2 FFT of `FFT_SIZE` points already in bit-reversed order. */
function fft(re: Float64Array, im: Float64Array): void {
  for (let size = 2; size <= FFT_SIZE; size *= 2) {
    const half = size / 2;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const c = COS[k * step]!;
        const s = SIN[k * step]!;
        const tr = re[b]! * c + im[b]! * s;
        const ti = im[b]! * c - re[b]! * s;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
      }
    }
  }
}

const hzToBin = (hz: number): number => Math.round((hz * FFT_SIZE) / SAMPLE_RATE);
/** Compressing the magnitudes makes a quiet hit under music count, while noise near silence doesn't. */
const COMPRESS = 100;

/** Power of each frequency bin around sample `centre`, into `re` (and `im` as scratch). */
function powerAt(pcm: Float32Array, centre: number, re: Float64Array, im: Float64Array): void {
  const from = centre - FFT_SIZE / 2;
  for (let k = 0; k < FFT_SIZE; k++) {
    re[k] = (pcm[from + REVERSED[k]!] ?? 0) * WINDOW[REVERSED[k]!]!;
    im[k] = 0;
  }
  fft(re, im);
  for (let b = 0; b < FFT_SIZE / 2; b++) re[b] = re[b]! * re[b]! + im[b]! * im[b]!;
}

/** Onset strength for every 10 ms (how much louder the spectrum just got) and where the energy sits. */
export function spectral(pcm: Float32Array): { onset: Float32Array; balance: { low: number; mid: number; high: number } } {
  const steps = Math.floor(pcm.length / HOP);
  const onset = new Float32Array(steps);
  const bins = FFT_SIZE / 2;
  const lowTop = hzToBin(250);
  const midTop = hzToBin(4000);
  let before = new Float64Array(bins);
  let now = new Float64Array(bins);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const energy = { low: 0, mid: 0, high: 0 };
  for (let i = 0; i < steps; i++) {
    powerAt(pcm, i * HOP, re, im);
    let rise = 0;
    for (let b = 1; b < bins; b++) {
      const power = re[b]!;
      if (b < lowTop) energy.low += power;
      else if (b < midTop) energy.mid += power;
      else energy.high += power;
      now[b] = Math.log1p((COMPRESS * Math.sqrt(power)) / bins);
      if (i > 0) rise += Math.max(0, now[b]! - before[b]!);
    }
    onset[i] = rise / bins;
    [before, now] = [now, before];
  }
  const total = energy.low + energy.mid + energy.high || 1;
  return {
    onset,
    balance: { low: round(energy.low / total, 2), mid: round(energy.mid / total, 2), high: round(energy.high / total, 2) },
  };
}

const LOWEST_HZ = 40;
const LOOKS_PER_COLUMN = 4;
const SHOWN_DB = 70;

/**
 * What a picture of the sound needs: the peak level of each column (0 to 1), and how loud each row of
 * pitch is in it (0 to 1 over the top 70 dB; rows run from high to low notes, evenly in octaves).
 */
export function soundPicture(pcm: Float32Array, width: number, rows: number): { peaks: Float32Array; cells: Float32Array } {
  const peaks = new Float32Array(width);
  const power = new Float64Array(width * rows);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const octaves = Math.log2(SAMPLE_RATE / 2 / LOWEST_HZ);
  const binOf = Float64Array.from({ length: rows }, (_, r) => (LOWEST_HZ * 2 ** (octaves * (1 - (r + 0.5) / rows)) * FFT_SIZE) / SAMPLE_RATE);
  const column = pcm.length / width;
  let loudest = 1e-12;
  for (let c = 0; c < width; c++) {
    for (let i = Math.floor(c * column); i < (c + 1) * column && i < pcm.length; i++) peaks[c] = Math.max(peaks[c]!, Math.abs(pcm[i]!));
    for (let look = 0; look < LOOKS_PER_COLUMN; look++) {
      powerAt(pcm, Math.floor((c + (look + 0.5) / LOOKS_PER_COLUMN) * column), re, im);
      for (let r = 0; r < rows; r++) {
        // Between two bins, low notes blend instead of showing as steps.
        const at = Math.min(binOf[r]!, FFT_SIZE / 2 - 1.001);
        const below = Math.floor(at);
        power[r * width + c]! += (re[below]! * (below + 1 - at) + re[below + 1]! * (at - below)) / LOOKS_PER_COLUMN;
      }
    }
  }
  for (const p of power) loudest = Math.max(loudest, p);
  const cells = Float32Array.from(power, p => Math.min(1, Math.max(0, 1 + (10 * Math.log10(p / loudest + 1e-12)) / SHOWN_DB)));
  return { peaks, cells };
}

// ---------------------------------------------------------------------------
// Hits, tempo, cuts
// ---------------------------------------------------------------------------

/** Two hits closer than this are one. */
const HIT_GAP_STEPS = 12;
const MIN_HIT = 0.02;

/** Sudden onsets that stand well above the rest, in time order. Past `max`, the strongest are kept. */
export function findHits(onset: Float32Array, max = Infinity): Hit[] {
  let sum = 0;
  let squares = 0;
  for (const v of onset) {
    sum += v;
    squares += v * v;
  }
  const mean = sum / (onset.length || 1);
  const deviation = Math.sqrt(Math.max(0, squares / (onset.length || 1) - mean * mean));
  const threshold = Math.max(MIN_HIT, mean + 2 * deviation);
  const hits: { i: number; strength: number }[] = [];
  for (let i = 0; i < onset.length; i++) {
    const strength = onset[i]!;
    if (strength < threshold || strength < (onset[i - 1] ?? 0) || strength < (onset[i + 1] ?? 0)) continue;
    const last = hits[hits.length - 1];
    if (!last || i - last.i > HIT_GAP_STEPS) hits.push({ i, strength });
    else if (strength > last.strength) hits[hits.length - 1] = { i, strength };
  }
  const kept = hits.length > max ? [...hits].sort((a, b) => b.strength - a.strength).slice(0, max).sort((a, b) => a.i - b.i) : hits;
  return kept.map(h => ({ t: round(h.i / STEPS_PER_SECOND, 2), strength: round(h.strength, 3) }));
}

const MIN_TEMPO_SECONDS = 6;
const SLOWEST_BPM = 60;
const FASTEST_BPM = 180;

/**
 * The steadiest pulse between 60 and 180 BPM, from how well the onsets line up with themselves a beat
 * later. `confidence` is that match (1 = perfectly even); under about 0.3 there is no clear beat.
 */
export function tempoOf(onset: Float32Array): Tempo | null {
  const n = onset.length;
  if (n < MIN_TEMPO_SECONDS * STEPS_PER_SECOND) return null;
  // A little smoothing lets beats that fall between two steps still line up.
  const x = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) {
    x[i] = ((onset[i - 2] ?? 0) + 2 * (onset[i - 1] ?? 0) + 3 * onset[i]! + 2 * (onset[i + 1] ?? 0) + (onset[i + 2] ?? 0)) / 9;
    mean += x[i]! / n;
  }
  let power = 0;
  for (let i = 0; i < n; i++) {
    x[i]! -= mean;
    power += x[i]! * x[i]!;
  }
  if (power <= 1e-9) return null;
  const match = (lag: number): number => {
    let sum = 0;
    for (let i = lag; i < n; i++) sum += x[i]! * x[i - lag]!;
    return (sum / (n - lag)) / (power / n);
  };
  const shortest = Math.floor((60 * STEPS_PER_SECOND) / FASTEST_BPM);
  const longest = Math.ceil((60 * STEPS_PER_SECOND) / SLOWEST_BPM);
  let best = { lag: 0, score: 0, confidence: 0 };
  for (let lag = shortest; lag <= longest; lag++) {
    const confidence = match(lag);
    // Half and double the beat match as well; leaning towards 110 BPM picks the one people would tap.
    const octaves = Math.log2((60 * STEPS_PER_SECOND) / lag / 110);
    const score = confidence * Math.exp(-0.5 * (octaves / 0.9) ** 2);
    if (score > best.score) best = { lag, score, confidence };
  }
  if (!best.lag) return null;
  // Measured over four beats, the beat length is known to a quarter of a step.
  let lag = best.lag;
  const four = best.lag * 4;
  if (n > four * 1.5) {
    let top = -Infinity;
    for (let l = four - 4; l <= four + 4; l++) {
      const m = match(l);
      if (m > top) [top, lag] = [m, l / 4];
    }
  }
  return { bpm: Math.round((60 * STEPS_PER_SECOND) / lag), confidence: round(Math.min(1, best.confidence), 2) };
}

const SYNC_WINDOW = 0.08;
/** A frame either way at 25fps. */
const STEADY_WINDOW = 0.04;

/** How many cuts land on a hit, next to how many would if the cuts ignored the sound. */
export function cutsOnHits(cuts: number[], hits: Hit[], duration: number): CutSync | null {
  if (!cuts.length || !hits.length || !(duration > 0)) return null;
  const gaps = cuts.map(cut => hits.reduce((best, hit) => (Math.abs(hit.t - cut) < Math.abs(best) ? hit.t - cut : best), Infinity));
  const on = gaps.filter(gap => Math.abs(gap) <= SYNC_WINDOW + 1e-9).length;
  const usual = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
  const steady = gaps.filter(gap => Math.abs(gap - usual) <= STEADY_WINDOW + 1e-9).length;
  let covered = 0;
  let reached = 0;
  for (const { t } of hits) {
    const from = Math.max(reached, t - SYNC_WINDOW);
    const to = Math.min(duration, t + SYNC_WINDOW);
    if (to > from) covered += to - from;
    reached = Math.max(reached, to);
  }
  return {
    cuts: cuts.length, on_hit: on, chance: round(covered / duration, 2),
    lead_ms: Math.round(usual * 100) * 10, steady: round(steady / cuts.length, 2),
  };
}

/** The summary ffmpeg's `ebur128=peak=true` prints last. Null for silence, which has no loudness. */
export function parseLoudness(log: string): Loudness | null {
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const read = (name: string, unit: string) => Number(new RegExp(`\\b${name}:\\s+(-?[\\d.]+) ${unit}`).exec(summary)?.[1] ?? NaN);
  const loudness = { integrated_lufs: read('I', 'LUFS'), range_lu: read('LRA', 'LU'), true_peak_db: read('Peak', 'dBFS') };
  return Object.values(loudness).every(Number.isFinite) && loudness.integrated_lufs > -70 ? loudness : null;
}

// ---------------------------------------------------------------------------
// Machine tags and lines
// ---------------------------------------------------------------------------

/** One stretch of sound with a score for each AudioSet label (independent, 0 to 1). */
export type TagWindow = Span & { scores: Record<string, number> };

const SPEECH_MIN = 0.3;
const MUSIC_MIN = 0.2;
const LABEL_MIN = 0.06;
const MAX_LABELS = 6;
const TRANSCRIBE_MIN = 0.15;

/** Labels that only repeat the section's kind, or describe the room rather than the sound. */
const GENERIC = new Set([
  'Speech', 'Music', 'Silence', 'Narration, monologue', 'Male speech, man speaking', 'Female speech, woman speaking', 'Conversation',
  'Speech synthesizer', 'Inside, small room', 'Inside, large room or hall', 'Inside, public space', 'Outside, urban or manmade',
  'Outside, rural or natural', 'Musical instrument', 'Sound effect',
]);

function kindOf(scores: Record<string, number>): SoundKind {
  const speech = (scores.Speech ?? 0) >= SPEECH_MIN;
  const music = (scores.Music ?? 0) >= MUSIC_MIN;
  if (speech && music) return 'speech + music';
  if (speech) return 'speech';
  if (music) return 'music';
  return Object.entries(scores).some(([label, score]) => !GENERIC.has(label) && score >= LABEL_MIN) ? 'effects' : 'quiet';
}

/**
 * Joins neighbouring windows of one kind, up to `longest` seconds so changes inside a long stretch still
 * show. Each label keeps its best score. `level` gives a span's level in dB.
 */
export function mergeTags(windows: TagWindow[], level: (span: Span) => number, longest = Infinity): SoundSection[] {
  const groups: { start: number; end: number; kind: SoundKind; scores: Map<string, number> }[] = [];
  for (const w of windows) {
    const kind = kindOf(w.scores);
    let group = groups[groups.length - 1];
    if (!group || group.kind !== kind || w.end - group.start > longest) {
      group = { start: w.start, end: w.end, kind, scores: new Map() };
      groups.push(group);
    }
    group.end = w.end;
    for (const [label, score] of Object.entries(w.scores)) {
      if (score >= LABEL_MIN && !GENERIC.has(label)) group.scores.set(label, Math.max(score, group.scores.get(label) ?? 0));
    }
  }
  return groups.map(({ start, end, kind, scores }) => ({
    start: round(start, 1),
    end: round(end, 1),
    kind,
    level_db: Math.round(level({ start, end })),
    labels: [...scores].sort((a, b) => b[1] - a[1]).slice(0, MAX_LABELS).map(([label, score]) => ({ label, score: round(score, 2) })),
  }));
}

const PAD = 0.5;
const REGION_SECONDS = 120;

/**
 * The stretches worth transcribing: windows with some speech around clear speech, joined and padded by 0.5 s. One longer
 * than two minutes is split where it is quietest, so a word is rarely cut in half.
 */
export function speechRegions(windows: TagWindow[], db: Float32Array, duration: number): Span[] {
  const joined: (Span & { sure: boolean })[] = [];
  for (const w of windows) {
    const speech = w.scores.Speech ?? 0;
    if (speech < TRANSCRIBE_MIN) continue;
    const sure = speech >= SPEECH_MIN;
    const start = Math.max(0, w.start - PAD);
    const end = Math.min(duration, w.end + PAD);
    const last = joined[joined.length - 1];
    if (last && start <= last.end + PAD) {
      last.end = end;
      last.sure ||= sure;
    } else {
      joined.push({ start, end, sure });
    }
  }
  const out: Span[] = [];
  // Whisper makes up words over plain music, so a stretch needs at least one window that is clearly speech.
  for (const region of joined.filter(r => r.sure)) {
    let start = region.start;
    while (region.end - start > REGION_SECONDS) {
      let at = start + REGION_SECONDS;
      let quietest = Infinity;
      for (let t = start + REGION_SECONDS * 0.75; t < start + REGION_SECONDS; t += 0.05) {
        const v = db[Math.round(t * STEPS_PER_SECOND)] ?? 0;
        if (v < quietest) [quietest, at] = [v, t];
      }
      out.push({ start, end: round(at, 2) });
      start = round(at, 2);
    }
    out.push({ start, end: region.end });
  }
  return out;
}

/** The same one to six words four times or more in a row: laughter, singing, or a model stuck in a loop. */
const STUCK = /(?<![\p{L}\p{N}])((?:[\p{L}\p{N}']+[^\p{L}\p{N}']+){1,6}?)\1{2,}(?:\1|[\p{L}\p{N}' ,]*$)/giu;

/** Trims lines, shortens repeats to two, and drops what isn't speech: sound captions, empty text, and a line repeated back to back. */
export function tidyLines(lines: SpokenLine[]): SpokenLine[] {
  const out: SpokenLine[] = [];
  for (const line of lines) {
    const text = line.text.replace(/\s+/g, ' ').trim().replace(STUCK, '$1$1… ').trim();
    if (!/[\p{L}\p{N}]/u.test(text) || /^[[(♪*][^\])]*[\])♪*]$/u.test(text)) continue;
    if (out[out.length - 1]?.text === text) continue;
    out.push({ start: round(line.start, 1), end: round(line.end, 1), text });
  }
  return out;
}
