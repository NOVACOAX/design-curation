/** The id given to a guide's `##` heading, shared by the jump links and the rendered heading. */
export function headingId(text: string): string {
  const slug = text.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `recipe-${slug || 'section'}`;
}

/** The guide's `##` headings, in order, ignoring any inside fenced code blocks. */
export function guideHeadings(guide: string): { id: string; text: string }[] {
  const found: { id: string; text: string }[] = [];
  let fenced = false;
  for (const line of guide.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const text = m[1]!.replace(/[*_`]/g, '').trim();
      found.push({ id: headingId(text), text });
    }
  }
  return found;
}
