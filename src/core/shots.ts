// Shot lengths over a whole video, from the cut times capture detected. Browser-safe.
import { clock } from './sound.ts';

export type ShotStats = {
  shots: number;
  average: number;
  median: number;
  longest: { start: number; length: number };
  /** Share of shots by length. */
  mix: { label: string; share: number }[];
  /** Average shot length in each quarter of the runtime; null where no shot starts. */
  quarters: (number | null)[];
};

const round2 = (n: number): number => Math.round(n * 100) / 100;
const MAX_CUTS_LISTED = 500;

export function shotStats(cuts: number[], duration: number): ShotStats | null {
  if (!(duration > 0)) return null;
  const starts = [0, ...cuts.filter(t => t > 0 && t < duration)];
  const shots = starts.map((start, i) => ({ start, length: (starts[i + 1] ?? duration) - start }));
  const lengths = shots.map(s => s.length).sort((a, b) => a - b);
  const mid = lengths.length / 2;
  const median = Number.isInteger(mid) ? (lengths[mid - 1]! + lengths[mid]!) / 2 : lengths[Math.floor(mid)]!;
  const longest = shots.reduce((a, b) => (b.length > a.length ? b : a));
  const share = (from: number, to: number) => lengths.filter(l => l >= from && l < to).length / lengths.length;
  return {
    shots: shots.length,
    average: round2(duration / shots.length),
    median: round2(median),
    longest: { start: round2(longest.start), length: round2(longest.length) },
    mix: [['under 1s', 0, 1], ['1 to 2s', 1, 2], ['2 to 4s', 2, 4], ['4 to 8s', 4, 8], ['over 8s', 8, Infinity]]
      .map(([label, from, to]) => ({ label: label as string, share: round2(share(from as number, to as number)) })),
    quarters: [0, 1, 2, 3].map(q => {
      const inside = shots.filter(s => s.start >= (duration * q) / 4 && s.start < (duration * (q + 1)) / 4);
      return inside.length ? round2(inside.reduce((sum, s) => sum + s.length, 0) / inside.length) : null;
    }),
  };
}

/** The whole-runtime shot figures as the analyst reads them. */
export function shotsMarkdown(cuts: number[], duration: number): string {
  const stats = shotStats(cuts, duration);
  if (!stats) return '';
  const listed = cuts.slice(0, MAX_CUTS_LISTED).map(clock).join(', ');
  return [
    `- Runtime ${clock(duration)}, ${stats.shots} shots: average ${stats.average}s, median ${stats.median}s, longest ${stats.longest.length}s at ${clock(stats.longest.start)}`,
    `- Mix: ${stats.mix.map(m => `${m.label} ${Math.round(m.share * 100)}%`).join(', ')}`,
    `- Average shot by quarter: ${stats.quarters.map(q => (q === null ? 'no cuts' : `${q}s`)).join(', ')}`,
    `- Cuts at: ${cuts.length ? listed : 'none found'}${cuts.length > MAX_CUTS_LISTED ? `, and ${cuts.length - MAX_CUTS_LISTED} more` : ''}`,
    '- Detected by machine: dissolves and fades can be missed, and flashes or fast motion can count as cuts. Check against the sheets.',
  ].join('\n');
}
