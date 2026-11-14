import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';

type Props = {
  refs: number;
  families: number;
  awaiting: number;
  onAdd: () => void;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function Header({ refs, families, awaiting, onAdd }: Props) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const search = (event: FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    navigate(q ? `/search?q=${encodeURIComponent(q)}` : '/search');
  };

  return (
    <header className="site-header">
      <Link to="/" className="wordmark" aria-label="Design Curation, all refs">
        Design <em>Curation</em>
      </Link>
      <div className="site-header__side">
        <p className="site-header__meta">
          <span>{plural(refs, 'ref', 'refs')} · {plural(families, 'family', 'families')}</span>
          {awaiting > 0 && (
            <Link to="/queue" className="site-header__awaiting">◆ {awaiting} awaiting analysis</Link>
          )}
        </p>
        <div className="site-header__actions">
          <form role="search" className="search-box" onSubmit={search}>
            <label htmlFor="site-search" className="visually-hidden">Search refs</label>
            <input
              id="site-search"
              type="search"
              placeholder="Search tags, fonts, colours"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </form>
          <button type="button" className="button button--ink" onClick={onAdd}>
            <span aria-hidden="true">+</span> Add ref
          </button>
        </div>
      </div>
    </header>
  );
}
