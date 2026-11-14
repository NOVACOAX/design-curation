// Renders the PWA icons: a serif "DC" in ink on paper with an accent diamond.
// Run: node scripts/make-icons.ts  →  web/public/icons/icon-192.png, icon-512.png and icon-512-maskable.png
//
// The letters are Instrument Serif, the UI's title face. librsvg can't load a font from node_modules
// (on macOS it only sees installed fonts), so the glyph outlines are read from the bundled font file
// and drawn as SVG paths. The icons then look the same on any machine.
import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { REPO_ROOT } from '../src/core/config.ts';

const PAPER = '#F3EEE6';
const INK = '#1B1712';
const ACCENT = '#C2512E';
const OUT_DIR = path.join(REPO_ROOT, 'web', 'public', 'icons');
const FONT = path.join(
  REPO_ROOT, 'node_modules', '@fontsource', 'instrument-serif', 'files', 'instrument-serif-latin-400-normal.woff',
);

// --- Reading glyph outlines from a WOFF 1.0 TrueType font ----------------------------

type Font = { tables: Map<string, Buffer>; unitsPerEm: number };

function readWoff(woff: Buffer): Font {
  if (woff.toString('latin1', 0, 4) !== 'wOFF') throw new Error('Not a WOFF 1.0 font');
  const tables = new Map<string, Buffer>();
  for (let i = 0; i < woff.readUInt16BE(12); i++) {
    const at = 44 + i * 20;
    const offset = woff.readUInt32BE(at + 4);
    const compLength = woff.readUInt32BE(at + 8);
    const raw = woff.subarray(offset, offset + compLength);
    tables.set(woff.toString('latin1', at, at + 4), compLength < woff.readUInt32BE(at + 12) ? inflateSync(raw) : raw);
  }
  return { tables, unitsPerEm: table({ tables, unitsPerEm: 0 }, 'head').readUInt16BE(18) };
}

function table(font: Font, tag: string): Buffer {
  const t = font.tables.get(tag);
  if (!t) throw new Error(`Font has no ${tag} table`);
  return t;
}

/** Glyph id for a character, via the cmap format 4 (Unicode BMP) subtable. */
function glyphId(font: Font, char: string): number {
  const cmap = table(font, 'cmap');
  const code = char.codePointAt(0)!;
  for (let r = 0; r < cmap.readUInt16BE(2); r++) {
    const sub = cmap.readUInt32BE(4 + r * 8 + 4);
    if (cmap.readUInt16BE(sub) !== 4) continue;
    const segs = cmap.readUInt16BE(sub + 6) / 2;
    const ends = sub + 14;
    const starts = ends + segs * 2 + 2;
    const deltas = starts + segs * 2;
    const ranges = deltas + segs * 2;
    for (let i = 0; i < segs; i++) {
      if (cmap.readUInt16BE(ends + i * 2) < code) continue;
      const start = cmap.readUInt16BE(starts + i * 2);
      if (start > code) break;
      const delta = cmap.readInt16BE(deltas + i * 2);
      const range = cmap.readUInt16BE(ranges + i * 2);
      if (range === 0) return (code + delta) & 0xffff;
      const g = cmap.readUInt16BE(ranges + i * 2 + range + (code - start) * 2);
      return g === 0 ? 0 : (g + delta) & 0xffff;
    }
  }
  throw new Error(`No glyph for "${char}"`);
}

function advanceWidth(font: Font, gid: number): number {
  const metrics = table(font, 'hhea').readUInt16BE(34);
  return table(font, 'hmtx').readUInt16BE(Math.min(gid, metrics - 1) * 4);
}

type Point = { x: number; y: number; on: boolean };

/** The contours of a simple (non-composite) glyph, in font units. */
function glyphContours(font: Font, gid: number): Point[][] {
  const loca = table(font, 'loca');
  const long = table(font, 'head').readInt16BE(50) === 1;
  const start = long ? loca.readUInt32BE(gid * 4) : loca.readUInt16BE(gid * 2) * 2;
  const glyf = table(font, 'glyf').subarray(start);
  const contours = glyf.readInt16BE(0);
  if (contours < 0) throw new Error('Composite glyphs are not supported');
  const ends = Array.from({ length: contours }, (_, i) => glyf.readUInt16BE(10 + i * 2));
  const count = (ends.at(-1) ?? -1) + 1;
  let at = 10 + contours * 2;
  at += 2 + glyf.readUInt16BE(at);

  const flags: number[] = [];
  while (flags.length < count) {
    const flag = glyf[at++]!;
    flags.push(flag);
    if (flag & 8) for (let n = glyf[at++]!; n > 0; n--) flags.push(flag);
  }
  const coords = (shortBit: number, sameBit: number): number[] => {
    let value = 0;
    return flags.map(flag => {
      if (flag & shortBit) value += (flag & sameBit ? 1 : -1) * glyf[at++]!;
      else if (!(flag & sameBit)) { value += glyf.readInt16BE(at); at += 2; }
      return value;
    });
  };
  const xs = coords(2, 16);
  const ys = coords(4, 32);
  const points = flags.map((flag, i) => ({ x: xs[i]!, y: ys[i]!, on: (flag & 1) === 1 }));
  return ends.map((end, i) => points.slice(i === 0 ? 0 : ends[i - 1]! + 1, end + 1));
}

/** SVG path data for one contour of quadratic curves (off-curve neighbours imply an on-curve midpoint). */
function contourPath(points: Point[], tx: (p: Point) => string): string {
  const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });
  const first = points.findIndex(p => p.on);
  const ring = first === -1 ? [mid(points[0]!, points[1]!), ...points] : [...points.slice(first), ...points.slice(0, first)];
  let d = `M${tx(ring[0]!)}`;
  for (let i = 1; i <= ring.length; i++) {
    const p = ring[i % ring.length]!;
    if (p.on) { d += `L${tx(p)}`; continue; }
    const next = ring[(i + 1) % ring.length]!;
    d += `Q${tx(p)} ${tx(next.on ? next : mid(p, next))}`;
    if (next.on) i++;
  }
  return `${d}Z`;
}

/** Path data for `text` set at `size` px, centred on `cx`, with its baseline at `baseline`. */
function textPath(font: Font, text: string, size: number, cx: number, baseline: number, tracking = 0): string {
  const scale = size / font.unitsPerEm;
  const glyphs = [...text].map(char => glyphId(font, char));
  const width = glyphs.reduce((sum, g) => sum + advanceWidth(font, g) * scale, 0) + tracking * (glyphs.length - 1);
  let x = cx - width / 2;
  return glyphs.map(gid => {
    const ox = x;
    x += advanceWidth(font, gid) * scale + tracking;
    const tx = (p: Point) => `${(ox + p.x * scale).toFixed(2)} ${(baseline - p.y * scale).toFixed(2)}`;
    return glyphContours(font, gid).map(c => contourPath(c, tx)).join('');
  }).join('');
}

// --- The icon --------------------------------------------------------------------------

/**
 * One 512-unit artboard. `inset` shrinks the artwork toward the centre: maskable icons must keep
 * everything inside the middle 80% circle, since launchers crop the rest.
 */
function iconSvg(font: Font, size: number, inset: number): string {
  const letters = textPath(font, 'DC', 330, 256, 338, -4);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${PAPER}"/>
  <g transform="translate(${512 * inset} ${512 * inset}) scale(${1 - inset * 2})">
    <rect x="40" y="40" width="432" height="432" fill="none" stroke="${INK}" stroke-width="6"/>
    <path d="${letters}" fill="${INK}"/>
    <line x1="96" y1="392" x2="374" y2="392" stroke="${INK}" stroke-width="3"/>
    <rect x="386" y="378" width="28" height="28" fill="${ACCENT}" transform="rotate(45 400 392)"/>
  </g>
</svg>`;
}

const font = readWoff(await fs.readFile(FONT));
await fs.mkdir(OUT_DIR, { recursive: true });
const icons = [
  { file: 'icon-192.png', size: 192, inset: 0 },
  { file: 'icon-512.png', size: 512, inset: 0 },
  { file: 'icon-512-maskable.png', size: 512, inset: 0.1 },
];
for (const { file, size, inset } of icons) {
  const out = path.join(OUT_DIR, file);
  await sharp(Buffer.from(iconSvg(font, size, inset))).png({ compressionLevel: 9 }).toFile(out);
  console.log(`Wrote ${path.relative(REPO_ROOT, out)}`);
}
