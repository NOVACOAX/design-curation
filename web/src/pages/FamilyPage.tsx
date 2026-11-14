import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError, acceptFamily, getFamily, listRefs, mergeFamilies, messageFor, renameFamily, useRefetchOnEvents,
} from '../api.ts';
import type { FamilyWithMembers, LibraryEvent, RefCard } from '../api.ts';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { RefGrid } from '../components/RefGrid.tsx';

type Props = { families: FamilyWithMembers[] };

/** `/family/:slug`. Keyed by slug, so a rename or merge that moves the page starts fresh. */
export function FamilyPage({ families }: Props) {
  const { slug = '' } = useParams();
  return <FamilyView key={slug} slug={slug} families={families} />;
}

function FamilyView({ slug, families }: { slug: string; families: FamilyWithMembers[] }) {
  const navigate = useNavigate();
  const [family, setFamily] = useState<FamilyWithMembers | null>(null);
  const [members, setMembers] = useState<RefCard[] | null>(null);
  const [problem, setProblem] = useState<'missing' | 'failed' | null>(null);

  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const [next, cards] = await Promise.all([getFamily(slug), listRefs({ family: slug })]);
      if (request !== latest.current) return;
      setFamily(next);
      setMembers(cards);
      setProblem(null);
    } catch (error) {
      if (request !== latest.current) return;
      setProblem(error instanceof ApiError && error.status === 404 ? 'missing' : 'failed');
    }
  }, [slug]);

  useEffect(() => {
    void load();
  }, [load]);

  // Family events carry no slug, and any ref can join or leave: refetch on either.
  useRefetchOnEvents(
    (event: LibraryEvent) => event.type !== 'counts' && !(event.type === 'connection' && !event.connected),
    () => void load(),
  );

  if (problem === 'missing') {
    return (
      <main className="notice">
        <p className="notice__title">There's no family called “{slug}”</p>
        <p className="notice__text">It may have been renamed or merged into another.</p>
        <Link to="/" className="link-button">Back to the library</Link>
      </main>
    );
  }
  if (!family) {
    return problem === 'failed'
      ? <main className="notice"><p className="notice__title">Couldn't load this family</p><button type="button" className="link-button" onClick={() => void load()}>Try again</button></main>
      : <main className="family-page" aria-busy="true"><p className="library__status library__status--loading">Loading…</p></main>;
  }

  const proposed = family.status === 'proposed';
  const count = members?.length ?? family.members.length;

  return (
    <main className="family-page" aria-labelledby="family-name">
      <nav className="crumbs" aria-label="Breadcrumb">
        <ol className="crumbs__trail">
          <li><Link to="/">Design Curation</Link></li>
          <li>Families</li>
          <li aria-current="page" className="crumbs__here">{family.name}</li>
        </ol>
        <p className="crumbs__meta">{count} {count === 1 ? 'ref' : 'refs'} · {proposed ? 'proposed by analysis' : 'accepted'}</p>
      </nav>

      <header className="family-head">
        <div className="family-head__text">
          <h1 id="family-name" className="family-name">
            <span aria-hidden="true" className="family-name__mark">{proposed ? '◇' : '◆'}</span> {family.name}
          </h1>
          {family.idea && <p className="ref-idea">“{family.idea}”</p>}
        </div>
        {proposed && (
          <ProposedActions
            family={family}
            memberCount={count}
            others={families.filter(f => f.slug !== family.slug)}
            onAccepted={() => void load()}
            onMoved={to => navigate(`/family/${encodeURIComponent(to)}`, { replace: true })}
          />
        )}
      </header>

      {(family.traits.length > 0 || family.how_to_apply.length > 0) && (
        <div className="sections family-sections">
          {family.traits.length > 0 && (
            <section className="section">
              <h2 className="section__title">Shared traits</h2>
              <ul className="section__list">{family.traits.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </section>
          )}
          {family.how_to_apply.length > 0 && (
            <section className="section section--span2">
              <h2 className="section__title">How to apply</h2>
              <ul className="section__list">{family.how_to_apply.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </section>
          )}
        </div>
      )}

      <h2 className="page-subhead">Members</h2>
      {members && members.length > 0
        ? <RefGrid cards={members} familyNames={new Map([[family.slug, family.name]])} />
        : <p className="library__status">{members ? 'No refs in this family yet.' : 'Loading…'}</p>}
    </main>
  );
}

type ActionsProps = {
  family: FamilyWithMembers;
  memberCount: number;
  others: FamilyWithMembers[];
  onAccepted: () => void;
  /** The family now lives at another slug (renamed, or merged away). */
  onMoved: (slug: string) => void;
};

/** Accept, Rename and Merge into… for a family that analysis proposed. */
function ProposedActions({ family, memberCount, others, onAccepted, onMoved }: ActionsProps) {
  const ids = useId();
  const [mode, setMode] = useState<'idle' | 'rename' | 'merge'>('idle');
  const [name, setName] = useState(family.name);
  const [into, setInto] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await job();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  const accept = () => run(async () => {
    await acceptFamily(family.slug);
    onAccepted();
  });

  const rename = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return setError('Give it a name.');
    void run(async () => {
      const renamed = await renameFamily(family.slug, name.trim());
      setMode('idle');
      if (renamed.slug === family.slug) onAccepted();
      else onMoved(renamed.slug);
    });
  };

  // Merging removes this family for good, so the form only asks; the dialog does it.
  const askMerge = (event: FormEvent) => {
    event.preventDefault();
    if (!into) return setError('Choose a family to merge into.');
    setError(null);
    setConfirming(true);
  };

  const merge = () => run(async () => {
    await mergeFamilies(family.slug, into);
    setConfirming(false);
    onMoved(into);
  });

  const sorted = [...others].sort((a, b) => a.name.localeCompare(b.name));
  const target = sorted.find(f => f.slug === into);

  return (
    <div className="family-actions">
      <p className="family-actions__note">Proposed by analysis. Keep it, rename it, or fold it into a family you have.</p>
      <div className="family-actions__buttons">
        <button type="button" className="button button--ink" onClick={() => void accept()} disabled={busy}>Accept</button>
        <button type="button" className="button" aria-expanded={mode === 'rename'} onClick={() => setMode(mode === 'rename' ? 'idle' : 'rename')}>Rename</button>
        {sorted.length > 0 && (
          <button type="button" className="button" aria-expanded={mode === 'merge'} onClick={() => setMode(mode === 'merge' ? 'idle' : 'merge')}>Merge into…</button>
        )}
      </div>

      {mode === 'rename' && (
        <form className="family-actions__form" onSubmit={rename} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-name`}>New name</label>
            <input id={`${ids}-name`} type="text" value={name} onChange={e => setName(e.target.value)} autoFocus />
          </div>
          <button type="submit" className="button button--ink" disabled={busy}>Rename</button>
        </form>
      )}

      {mode === 'merge' && (
        <form className="family-actions__form" onSubmit={askMerge} noValidate>
          <div className="field">
            <label htmlFor={`${ids}-into`}>Merge into</label>
            <select id={`${ids}-into`} value={into} onChange={e => setInto(e.target.value)}>
              <option value="" disabled>Choose a family</option>
              {sorted.map(f => <option key={f.slug} value={f.slug}>{f.name}</option>)}
            </select>
          </div>
          <button type="submit" className="button button--ink" disabled={busy}>Merge</button>
        </form>
      )}

      {error && !confirming && <p className="form-error" role="alert">{error}</p>}

      {confirming && target && (
        <ConfirmDialog
          title={`Merge into ${target.name}?`}
          confirmLabel="Merge"
          busy={busy}
          error={error}
          onConfirm={() => void merge()}
          onCancel={() => { setConfirming(false); setError(null); }}
        >
          <p>
            “{family.name}” will be removed and its {memberCount} {memberCount === 1 ? 'ref moves' : 'refs move'} to “{target.name}”.
            This can't be undone.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
