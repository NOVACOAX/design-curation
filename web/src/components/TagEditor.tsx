import { useId, useState } from 'react';
import type { KeyboardEvent } from 'react';

type Props = {
  tags: string[];
  /** Saves the new list; rejects if the server refused it. */
  onChange: (tags: string[]) => Promise<void>;
};

/** Tag chips with a remove button each, and a field that adds one on Enter or comma. */
export function TagEditor({ tags, onChange }: Props) {
  const ids = useId();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (next: string[]) => {
    setBusy(true);
    try {
      await onChange(next);
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const tag = draft.trim().replace(/,+$/, '').trim();
    if (!tag || busy) return;
    if (tags.includes(tag)) {
      setDraft('');
      return;
    }
    if (await save([...tags, tag])) setDraft('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      void add();
    }
  };

  return (
    <div className="tag-editor">
      <ul className="tag-editor__tags" aria-label="Tags">
        {tags.map(tag => (
          <li key={tag} className="tag tag--editable">
            {tag}
            <button
              type="button"
              className="tag__remove"
              aria-label={`Remove tag ${tag}`}
              disabled={busy}
              onClick={() => void save(tags.filter(t => t !== tag))}
            >×</button>
          </li>
        ))}
      </ul>
      <label htmlFor={`${ids}-tag`} className="visually-hidden">Add a tag</label>
      <input
        id={`${ids}-tag`}
        className="tag-editor__input"
        type="text"
        placeholder="+ tag"
        autoComplete="off"
        value={draft}
        aria-busy={busy}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
