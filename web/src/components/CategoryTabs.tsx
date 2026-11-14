import { NavLink } from 'react-router-dom';
import { CATEGORIES, CATEGORY_LABELS, CATEGORY_ROUTES } from '../../../src/core/categories.ts';
import type { Counts } from '../api.ts';

const TABS = [
  { to: '/', label: 'All', count: (c: Counts) => c.total },
  ...CATEGORIES.map(category => ({
    to: CATEGORY_ROUTES[category],
    label: CATEGORY_LABELS[category],
    count: (c: Counts) => c.byCategory[category] ?? 0,
  })),
];

export function CategoryTabs({ counts }: { counts: Counts }) {
  return (
    <nav className="category-tabs" aria-label="Categories">
      <ul>
        {TABS.map(tab => (
          <li key={tab.to}>
            <NavLink to={tab.to} end className="category-tabs__tab">
              {tab.label}{' '}
              <span className="count">{tab.count(counts)}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
