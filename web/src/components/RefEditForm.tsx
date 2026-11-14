import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CATEGORIES, CATEGORY_LABELS } from '../../../src/core/categories.ts';
import { ApiError } from '../api.ts';
import type { Category, FamilyWithMembers, RefFrontMatter, RefPatch } from '../api.ts';

type Props = {
  fm: RefFrontMatter;
  families: FamilyWithMembers[];
  onSave: (patch: RefPatch) => Promise<void>;
  onCancel: () => void;
};

const splitTags = (text: string): string[] => [...new Set(text.split(',').map(t => t.trim()).filter(Boolean))];

/**
 * Title, category, tags, family and notes. Only changed fields are sent: the server locks
 * every field it receives against later analysis.
 */
export function RefEditForm({ fm, families, onSave, onCancel }: Props) {
  const ids = useId();
  const first = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(fm.title);
  const [category, setCategory] = useState<Category>(fm.category);
  const [tags, setTags] = useState(fm.tags.join(', '));
  const [family, setFamily] = useState(fm.family ?? '');
  const [notes, setNotes] = useState(fm.user_notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => first.current?.focus(), []);

  const options = [...families].sort((a, b) => a.name.localeCompare(b.name));
  const unknownFamily = fm.family && !families.some(f => f.slug === fm.family) ? fm.family : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) return setError('Give it a title.');
    const patch: RefPatch = {};
    if (title.trim() !== fm.title) patch.title = title.trim();
    if (category !== fm.category) patch.category = category;
    const nextTags = splitTags(tags);
    if (nextTags.join('\n') !== fm.tags.join('\n')) patch.tags = nextTags;
    if (family !== (fm.family ?? '')) patch.family = family || null;
    if (notes.trim() !== (fm.user_notes ?? '').trim()) patch.user_notes = notes.trim();
    if (Object.keys(patch).length === 0) return onCancel();
    setBusy(true);
    setError(null);
    try {
      await onSave(patch);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't reach the library server.");
      setBusy(false);
    }
  };

  return (
    <form className="edit-form" onSubmit={event => void submit(event)} noValidate aria-label="Edit ref">
      <div className="field">
        <label htmlFor={`${ids}-title`}>Title</label>
        <input ref={first} id={`${ids}-title`} type="text" value={title} onChange={e => setTitle(e.target.value)} />
      </div>
      <div className="edit-form__row">
        <div className="field">
          <label htmlFor={`${ids}-category`}>Category</label>
          <select id={`${ids}-category`} value={category} onChange={e => setCategory(e.target.value as Category)}>
            {CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-family`}>Family</label>
          <select id={`${ids}-family`} value={family} onChange={e => setFamily(e.target.value)}>
            <option value="">◇ Unsorted</option>
            {options.map(f => (
              <option key={f.slug} value={f.slug}>{f.name}{f.status === 'proposed' ? ' (proposed)' : ''}</option>
            ))}
            {unknownFamily && <option value={unknownFamily}>{unknownFamily}</option>}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${ids}-tags`}>Tags <span className="field__optional">comma-separated</span></label>
        <input id={`${ids}-tags`} type="text" value={tags} onChange={e => setTags(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor={`${ids}-notes`}>Your notes</label>
        <textarea id={`${ids}-notes`} rows={4} value={notes} onChange={e => setNotes(e.target.value)} />
      </div>
      <p className="field__help">Analysis won't overwrite what you change here.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="edit-form__actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="button button--ink" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </form>
  );
}
