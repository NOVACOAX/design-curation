import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CATEGORY_LABELS } from '../../../src/core/categories.ts';
import { listRefs } from '../api.ts';
import type { Category, Counts, FamilyWithMembers, RefCard } from '../api.ts';
import { FamilyChips, UNSORTED } from '../components/FamilyChips.tsx';
import type { FamilyChip } from '../components/FamilyChips.tsx';
import { RefGrid } from '../components/RefGrid.tsx';
import { CategoryTabs } from '../components/CategoryTabs.tsx';

type Props = {
  /** Omitted on `/`, which shows every category. */
  category?: Category;
  counts: Counts;
  families: FamilyWithMembers[];
  /** Changes whenever the library changes, to refetch the cards. */
  version: number;
  onAdd: () => void;
};

/**
 * The cards each page showed last, so coming back draws them at once (and Back can return to the same
 * spot in the grid) while they are fetched again.
 */
const lastCards = new Map<Category | 'all', RefCard[]>();

/** `/` and the per-category pages. Mounted with a `key` per category, so state starts fresh on each. */
export function LibraryPage({ category, counts, families, version, onAdd }: Props) {
  const [cards, setCards] = useState<RefCard[] | null>(() => lastCards.get(category ?? 'all') ?? null);
  const [failed, setFailed] = useState(false);
  const [params, setParams] = useSearchParams();
  const active = params.get('family');

  useEffect(() => {
    let current = true;
    listRefs({ category }).then(
      result => {
        lastCards.set(category ?? 'all', result);
        if (current) { setCards(result); setFailed(false); }
      },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [category, version]);

  // Chip counts follow the cards on this page, so a category shows only its own families.
  const { chips, unsorted, familyNames } = useMemo(() => {
    const perFamily = new Map<string, number>();
    let none = 0;
    for (const card of cards ?? []) {
      if (card.family) perFamily.set(card.family, (perFamily.get(card.family) ?? 0) + 1);
      else none++;
    }
    const list: FamilyChip[] = families
      .filter(f => perFamily.has(f.slug) || f.slug === active)
      .map(f => ({ slug: f.slug, name: f.name, count: perFamily.get(f.slug) ?? 0, proposed: f.status === 'proposed' }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return { chips: list, unsorted: none, familyNames: new Map(families.map(f => [f.slug, f.name])) };
  }, [cards, families, active]);

  const shown = useMemo(() => {
    if (!cards || !active) return cards ?? [];
    return cards.filter(card => (active === UNSORTED ? !card.family : card.family === active));
  }, [cards, active]);

  const selectFamily = (value: string | null) => {
    setParams(value ? { family: value } : {}, { replace: true });
  };

  const label = category ? CATEGORY_LABELS[category] : 'All refs';

  return (
    <main className="library" aria-label={label}>
      <CategoryTabs counts={counts} />
      {cards && cards.length > 0 && (
        <FamilyChips total={cards.length} families={chips} unsorted={unsorted} active={active} onSelect={selectFamily} />
      )}

      {failed && !cards && (
        <p className="library__status" role="alert">Couldn't load refs. They'll appear when the server answers again.</p>
      )}
      {!cards && !failed && <p className="library__status library__status--loading">Loading…</p>}

      {cards && cards.length === 0 && (
        <div className="empty-state">
          <p className="empty-state__title">{category ? `No ${CATEGORY_LABELS[category]} refs yet` : 'Your library is empty'}</p>
          <p className="empty-state__text">Drop an image or video anywhere, paste a link, or add one by hand.</p>
          <button type="button" className="button button--ink" onClick={onAdd}>Add ref</button>
        </div>
      )}

      {cards && cards.length > 0 && shown.length === 0 && (
        <p className="library__status">No refs in this family here. <button type="button" className="link-button" onClick={() => selectFamily(null)}>Show all</button></p>
      )}

      {shown.length > 0 && <RefGrid cards={shown} familyNames={familyNames} />}
    </main>
  );
}
