// What capture measured in a video's soundtrack (`sound/sound.json`), and how it reads to the analyst.
// Browser-safe: no Node imports.

export type Span = { start: number; end: number };
export type Hit = { t: number; strength: number };
export type Tempo = { bpm: number; confidence: number };
export type Loudness = { integrated_lufs: number; range_lu: number; true_peak_db: number };
export type SoundLabel = { label: string; score: number };
export type SoundKind = 'speech' | 'music' | 'speech + music' | 'effects' | 'quiet';
export type SoundSection = Span & { kind: SoundKind; level_db: number; labels: SoundLabel[]; tempo?: Tempo };
export type SpokenLine = Span & { text: string };
/**
 * Cuts within 80 ms of a hit. `chance` is the share that would land there if cuts ignored the sound.
 * `lead_ms` is the usual gap from a cut to its nearest hit (positive: the cut comes first), and `steady`
 * the share of cuts that keep to it: a cut can follow the beat while always sitting a few frames early.
 */
export type CutSync = { cuts: number; on_hit: number; chance: number; lead_ms: number; steady: number };

export type SoundReport = {
  version: 1;
  measured: string;
  duration: number;
  /** False when the video has no audio track, or one that never rises above silence. */
  audible: boolean;
  loudness?: Loudness;
  /** Median, quiet (10th percentile) and loud (90th) level, in dB RMS over 10 ms. */
  levels?: { median_db: number; quiet_db: number; loud_db: number };
  /** Share of the energy below 250 Hz, from 250 Hz to 4 kHz, and above. */
  balance?: { low: number; mid: number; high: number };
  silences?: Span[];
  hits?: Hit[];
  sync?: CutSync | null;
  /** The whole track's tempo; only for short videos, where one tempo can hold. */
  tempo?: Tempo | null;
  /** Whether the listening models ran: `none` means only the measurements above exist. */
  listening: 'done' | 'partial' | 'none';
  /** Why listening is partial or missing. */
  note?: string;
  sections?: SoundSection[];
  speech?: {
    language: string;
    words: number;
    /** Share of the runtime with someone speaking. */
    share: number;
    /** Words a minute while speaking. */
    wpm: number;
    /** Median level while speaking, and between lines. */
    level_db: number;
    gap_db: number | null;
    lines: SpokenLine[];
  } | null;
};

export const SOUND_DIR = 'sound';
export const SOUND_FILE = 'sound.json';
/** Pictures of the sound (waveform, cuts and spectrogram), in the order to look at them. */
export const SOUND_MAPS = ['map.jpg', 'map_opening.jpg'] as const;

const MAX_SECTIONS = 80;
const MAX_LISTED = 40;

/** `75.25` → `1:15.3`. */
export function clock(t: number): string {
  const tenths = Math.round(t * 10);
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths % 600) / 10).toFixed(1).padStart(4, '0')}`;
}

const percent = (share: number): string => `${Math.round(share * 100)}%`;

function listed(items: string[], max = MAX_LISTED): string {
  return items.slice(0, max).join(', ') + (items.length > max ? `, and ${items.length - max} more` : '');
}

/** The measurements as the analyst reads them; the words are in `transcriptMarkdown`. */
export function soundMarkdown(report: SoundReport): string {
  if (!report.audible) return 'No sound: the video has no audio track, or only silence. Say so in the `sound` section.';
  const lines: string[] = [];
  const { loudness, levels, balance, silences = [], hits = [], sync, tempo, sections = [], speech } = report;
  if (loudness) lines.push(`- Loudness (exact): ${loudness.integrated_lufs} LUFS, range ${loudness.range_lu} LU, true peak ${loudness.true_peak_db} dB`);
  if (levels) lines.push(`- Level (exact): median ${levels.median_db} dB RMS, quiet parts ${levels.quiet_db}, loud parts ${levels.loud_db}`);
  if (balance) lines.push(`- Energy (exact): ${percent(balance.low)} below 250 Hz, ${percent(balance.mid)} from 250 Hz to 4 kHz, ${percent(balance.high)} above`);
  lines.push(`- Silences of 0.3s or more (exact): ${silences.length ? listed(silences.map(s => `${clock(s.start)} to ${clock(s.end)}`)) : 'none'}`);
  if (tempo) lines.push(`- Tempo (estimated): ${tempo.bpm} BPM, confidence ${tempo.confidence}`);
  if (hits.length) lines.push(`- Strongest hits: ${listed(hits.map(h => clock(h.t)))}`);
  if (sync) {
    lines.push(`- Cuts on a hit: ${sync.on_hit} of ${sync.cuts} (${percent(sync.on_hit / sync.cuts)}) land within 80 ms of one; ${percent(sync.chance)} would by chance`);
    if (sync.cuts >= 4 && sync.steady >= 0.6) {
      const where = Math.abs(sync.lead_ms) < 20 ? 'right on it' : `${Math.abs(sync.lead_ms)} ms ${sync.lead_ms > 0 ? 'before' : 'after'} it`;
      lines.push(`- Cuts follow the hits: ${percent(sync.steady)} keep the same distance to the nearest one, ${where}`);
    }
  }
  if (speech) {
    const gap = speech.gap_db === null ? '' : `; speech median ${speech.level_db} dB RMS, ${speech.gap_db} dB between lines`;
    lines.push(`- Speech: ${speech.words} words (${speech.language}), ${speech.wpm} words a minute while talking, ${percent(speech.share)} of the runtime${gap}`);
  } else if (speech === null) {
    lines.push('- Speech: none heard');
  }
  if (report.note) lines.push(`- Note: ${report.note}`);

  if (sections.length) {
    lines.push('', '### What plays when', 'Heard by a machine: kinds and names are its best guess (score 0 to 1), so write them as estimated. Levels are exact.', '');
    lines.push('| Time | Kind | Level | Tempo | Heard |', '| --- | --- | --- | --- | --- |');
    for (const s of sections.slice(0, MAX_SECTIONS)) {
      const bpm = s.tempo ? `${s.tempo.bpm} BPM (${s.tempo.confidence})` : '';
      lines.push(`| ${clock(s.start)} to ${clock(s.end)} | ${s.kind} | ${s.level_db} dB | ${bpm} | ${s.labels.map(l => `${l.label} ${l.score}`).join(', ')} |`);
    }
    if (sections.length > MAX_SECTIONS) lines.push('', `${sections.length - MAX_SECTIONS} more sections are in sound/sound.json.`);
  }

  return lines.join('\n');
}

/** The timed transcript, one line each, cut into pieces of at most `size` characters. Empty without speech. */
export function transcriptPieces(report: SoundReport, size = 12_000): string[] {
  const pieces: string[] = [];
  for (const line of report.speech?.lines ?? []) {
    const text = `${clock(line.start)} ${line.text}`;
    const last = pieces[pieces.length - 1];
    if (last !== undefined && last.length + 1 + text.length <= size) pieces[pieces.length - 1] = `${last}\n${text}`;
    else pieces.push(text);
  }
  return pieces;
}
