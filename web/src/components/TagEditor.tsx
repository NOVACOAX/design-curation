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

  /** Adds every comma-separated tag in `text`; `rest` stays in the field afterwards. */
  const add = async (text: string, rest = '') => {
    if (busy) return;
    const fresh = [...new Set(text.split(',').map(t => t.trim()).filter(Boolean))].filter(t => !tags.includes(t));
    if (fresh.length === 0) {
      setDraft(rest);
      return;
    }
    if (await save([...tags, ...fresh])) setDraft(rest);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter also confirms an IME candidate; that keystroke isn't a request to add the tag.
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      void add(draft);
    }
  };

  // A pasted "a, b, c" adds the complete tags and leaves the last part to keep typing.
  const onInput = (value: string) => {
    const cut = value.lastIndexOf(',');
    if (cut === -1 || busy) return setDraft(value);
    setDraft(value);
    void add(value.slice(0, cut), value.slice(cut + 1).trimStart());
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
        onChange={event => onInput(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}
