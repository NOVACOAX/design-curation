import { useState } from 'react';

/** How many families show before the rest fold behind "Show all". */
export const FAMILIES_SHOWN = 12;

/** Chip value for refs that have no family. Family slugs are [a-z0-9-], so it can't collide with one. */
export const UNSORTED = '_unsorted';

export type FamilyChip = { slug: string; name: string; count: number; proposed: boolean };

type Props = {
  total: number;
  families: FamilyChip[];
  unsorted: number;
  /** A family slug, UNSORTED, or null for all. */
  active: string | null;
  onSelect: (value: string | null) => void;
};

export function FamilyChips({ total, families, unsorted, active, onSelect }: Props) {
  const [expanded, setExpanded] = useState(false);
  const long = families.length > FAMILIES_SHOWN;
  // Folded, the first twelve show, plus the active family wherever it falls.
  const shown = !long || expanded ? families : families.filter((f, i) => i < FAMILIES_SHOWN || f.slug === active);
  const chip = (value: string | null, label: string, count: number, proposed = false) => (
    <button
      key={value ?? 'all'}
      type="button"
      className={`family-chip${proposed ? ' family-chip--proposed' : ''}`}
      aria-pressed={active === value}
      onClick={() => onSelect(value)}
    >
      {label}{' '}
      <span className="count">{count}</span>
      {proposed && <span className="family-chip__note"> proposed</span>}
    </button>
  );

  return (
    <div className="family-chips" role="group" aria-label="Families">
      {chip(null, 'All', total)}
      {shown.map(f => chip(f.slug, f.name, f.count, f.proposed))}
      {unsorted > 0 && chip(UNSORTED, '◇ Unsorted', unsorted)}
      {long && (
        <button type="button" className="family-chips__toggle" aria-expanded={expanded} onClick={() => setExpanded(e => !e)}>
          {expanded ? 'Show fewer' : `Show all ${families.length}`}
        </button>
      )}
    </div>
  );
}
