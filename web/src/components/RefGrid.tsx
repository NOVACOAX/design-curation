import { RefCard } from './RefCard.tsx';
import type { RefCard as Card } from '../api.ts';

type Props = {
  cards: Card[];
  /** Family slug → display name. */
  familyNames: Map<string, string>;
};

export function RefGrid({ cards, familyNames }: Props) {
  return (
    <ol className="ref-grid">
      {cards.map((card, i) => (
        <li key={card.id}>
          <RefCard
            card={card}
            index={i + 1}
            total={cards.length}
            familyName={card.family ? familyNames.get(card.family) : undefined}
          />
        </li>
      ))}
    </ol>
  );
}
