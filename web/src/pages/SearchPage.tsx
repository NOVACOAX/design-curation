import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CATEGORIES, CATEGORY_LABELS } from '../../../src/core/categories.ts';
import { listRefs, useLibraryEvents } from '../api.ts';
import type { Category, FamilyWithMembers, RefCard } from '../api.ts';
import { RefGrid } from '../components/RefGrid.tsx';

type Props = { families: FamilyWithMembers[] };

const TYPING_DELAY_MS = 250;
const EVENT_SETTLE_MS = 150;

const isCategory = (value: string | null): value is Category =>
  value !== null && (CATEGORIES as readonly string[]).includes(value);

/** `/search?q=&category=&family=`: full-text search across every ref, with the library's filters. */
export function SearchPage({ families }: Props) {
  const ids = useId();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const categoryParam = params.get('category');
  const category = isCategory(categoryParam) ? categoryParam : '';
  const family = params.get('family') ?? '';

  // The box follows the URL (the header search lands here too) but types ahead of it.
  const [draft, setDraft] = useState(q);
  useEffect(() => setDraft(current => (current.trim() === q ? current : q)), [q]);

  const [results, setResults] = useState<RefCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);

  const update = (changes: Record<string, string>) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true });
  };

  // Typing searches after a short pause; Enter searches at once.
  const typing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onType = (value: string) => {
    setDraft(value);
    clearTimeout(typing.current);
    typing.current = setTimeout(() => update({ q: value.trim() }), TYPING_DELAY_MS);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    clearTimeout(typing.current);
    update({ q: draft.trim() });
  };
  useEffect(() => () => clearTimeout(typing.current), []);

  useEffect(() => {
    let current = true;
    listRefs({ query: q || undefined, category: category || undefined, family: family || undefined }).then(
      found => { if (current) { setResults(found); setFailed(false); } },
      () => { if (current) setFailed(true); },
    );
    return () => { current = false; };
  }, [q, category, family, version]);

  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLibraryEvents(event => {
    if (event.type !== 'ref' && !(event.type === 'connection' && event.connected)) return;
    clearTimeout(settle.current);
    settle.current = setTimeout(() => setVersion(v => v + 1), EVENT_SETTLE_MS);
  });
  useEffect(() => () => clearTimeout(settle.current), []);

  const familyNames = useMemo(() => new Map(families.map(f => [f.slug, f.name])), [families]);
  const sortedFamilies = useMemo(() => [...families].sort((a, b) => a.name.localeCompare(b.name)), [families]);
  const filtered = Boolean(q || category || family);

  let summary = '';
  if (results) {
    const n = `${results.length} ${results.length === 1 ? 'ref' : 'refs'}`;
    summary = q ? `${n} for “${q}”` : filtered ? n : `All ${n}`;
  }

  return (
    <main className="search-page" aria-labelledby="search-title">
      <header className="page-head">
        <h1 id="search-title" className="page-title">Search</h1>
      </header>

      <form role="search" className="search-form" onSubmit={submit}>
        <div className="field search-form__query">
          <label htmlFor={`${ids}-q`}>Search</label>
          <input
            id={`${ids}-q`}
            type="search"
            placeholder="Tags, fonts, colours, sections, notes"
            value={draft}
            onChange={event => onType(event.target.value)}
            autoFocus={!q}
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-category`}>Category</label>
          <select id={`${ids}-category`} value={category} onChange={event => update({ category: event.target.value })}>
            <option value="">All categories</option>
            {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-family`}>Family</label>
          <select id={`${ids}-family`} value={family} onChange={event => update({ family: event.target.value })}>
            <option value="">All families</option>
            {sortedFamilies.map(f => <option key={f.slug} value={f.slug}>{f.name}</option>)}
          </select>
        </div>
      </form>

      <p className="search-summary" role="status" aria-live="polite">{summary}</p>

      {failed && !results && <p className="library__status" role="alert">Couldn't search. Results will appear when the server answers again.</p>}
      {!results && !failed && <p className="library__status library__status--loading">Searching…</p>}
      {results && results.length === 0 && (
        <div className="empty-state">
          <p className="empty-state__title">Nothing matches</p>
          <p className="empty-state__text">Try fewer words, a colour like #C2512E, a font name, or clear the filters.</p>
          {filtered && <button type="button" className="button" onClick={() => setParams({}, { replace: true })}>Clear search</button>}
        </div>
      )}
      {results && results.length > 0 && <RefGrid cards={results} familyNames={familyNames} />}
    </main>
  );
}
