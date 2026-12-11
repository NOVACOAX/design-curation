import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CATEGORY_LABELS, CATEGORY_ROUTES } from '../../../src/core/categories.ts';
import {
  ApiError, getBrief, getRef, messageFor, reanalyseRef, removeRefItem, trashRef, updateRef, useRefetchOnEvents,
} from '../api.ts';
import type { FamilyWithMembers, LibraryEvent, RefDetail, RefFrontMatter, RefPatch } from '../api.ts';
import { overallCapture } from '../../../src/core/captureState.ts';
import { AddRefModal } from '../components/AddRefModal.tsx';
import { AttachDrop, RetryAction, SignInAction } from '../components/CaptureActions.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { ManualCopyDialog } from '../components/ManualCopyDialog.tsx';
import { RefEditForm } from '../components/RefEditForm.tsx';
import { ItemCarousel, ItemPanel, partsOf } from '../components/RefItems.tsx';
import { RefMedia } from '../components/RefMedia.tsx';
import { RecipeSection } from '../components/RecipeSection.tsx';
import { TagEditor } from '../components/TagEditor.tsx';
import { SectionsFor } from '../sections/SectionsFor.tsx';
import { copyText } from '../clipboard.ts';

type Props = { families: FamilyWithMembers[] };

const FLASH_MS = 2500;

const PLATFORM_LABELS: Record<string, string> = {
  youtube: 'YouTube', vimeo: 'Vimeo', x: 'X', instagram: 'Instagram', pinterest: 'Pinterest',
  dribbble: 'Dribbble', behance: 'Behance', tiktok: 'TikTok', whatships: 'whatships',
};

const pad = (n: number): string => String(n).padStart(2, '0');

function formatDate(iso: string | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(!sameYear && { year: 'numeric' }) });
}

/** Only web links become hrefs: ref.md is hand-editable, and a `javascript:` URL would run. */
function webUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return ['http:', 'https:'].includes(new URL(url).protocol) ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Where an item came from: the original post if there is one, else the link. */
function sourceLinkOf(source: RefFrontMatter['source']): string | undefined {
  return webUrl(source.original_post) ?? webUrl(source.url) ?? webUrl(source.page_url);
}

/** Where the ref came from: the original post if there is one, else the link. */
export function sourceLink(fm: RefFrontMatter): string | undefined {
  return sourceLinkOf(fm.source);
}

function hostOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** `/ref/:id`. Keyed by id, so moving between refs starts each one fresh. */
export function RefDetailPage({ families }: Props) {
  const { id: raw = '' } = useParams();
  if (!/^\d+$/.test(raw)) return <Missing />;
  return <RefDetailView key={raw} id={Number(raw)} families={families} />;
}

function Missing() {
  return (
    <main className="notice">
      <p className="notice__title">This ref isn't in the library</p>
      <Link to="/" className="link-button">Back to the library</Link>
    </main>
  );
}

function RefDetailView({ id, families }: { id: number; families: FamilyWithMembers[] }) {
  const navigate = useNavigate();
  const [detail, setDetail] = useState<RefDetail | null>(null);
  const [problem, setProblem] = useState<'missing' | 'failed' | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const [trashError, setTrashError] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ text: string; button?: 'brief' | 'style-guide' | 'recipe' } | null>(null);
  const [manualCopy, setManualCopy] = useState<{ title: string; text: string } | null>(null);
  const [activeItem, setActiveItem] = useState(1);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // Only the newest request may land, so a slow early response can't overwrite a newer one.
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const next = await getRef(id);
      if (request !== latest.current) return;
      setDetail(next);
      setProblem(null);
    } catch (error) {
      if (request !== latest.current) return;
      setProblem(error instanceof ApiError && error.status === 404 ? 'missing' : 'failed');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  useRefetchOnEvents(
    (event: LibraryEvent) => (event.type === 'ref' && (event.id === undefined || event.id === id))
      || event.type === 'family'
      || (event.type === 'connection' && event.connected),
    () => void load(),
  );

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);

  if (problem === 'missing' && !detail) return <Missing />;
  if (!detail) {
    return problem === 'failed'
      ? <main className="notice"><p className="notice__title">Couldn't load this ref</p><button type="button" className="link-button" onClick={() => void load()}>Try again</button></main>
      : <main className="ref-page" aria-busy="true"><p className="library__status library__status--loading">Loading…</p></main>;
  }

  const { fm } = detail;
  const family = fm.family ? families.find(f => f.slug === fm.family) : undefined;
  const memberCount = family?.members.length ?? 0;
  const parts = partsOf(detail);
  // The item on show. Past the last (as just after adding one), the newest; the first when it was removed.
  const part = parts.find(p => p.n === activeItem) ?? (activeItem > parts.at(-1)!.n ? parts.at(-1)! : parts[0]!);
  const link = sourceLinkOf(part.source);
  const originalFile = part.files.source.find(url => decodeURIComponent(url.split('/').at(-1) ?? '') === part.source.file_name)
    ?? part.files.source[0];
  const sourceHref = link ?? originalFile;
  // The ref's own site, whichever item is on show.
  const host = hostOf(sourceLink(fm)) ?? (fm.source.kind === 'upload' ? 'upload' : undefined);
  const platform = fm.source.kind === 'link' ? PLATFORM_LABELS[fm.source.platform] : undefined;
  const hasAnalysis = fm.status === 'analysed' || fm.analysed !== undefined;

  const patch = async (changes: RefPatch) => {
    try {
      const { fm: next } = await updateRef(id, changes);
      setDetail(current => (current ? { ...current, fm: next } : current));
    } catch (error) {
      setFlash({ text: messageFor(error) });
      throw error;
    }
  };

  const copy = async (format: 'brief' | 'style-guide') => {
    let markdown: string;
    try {
      markdown = await getBrief(id, format);
    } catch (error) {
      setFlash({ text: messageFor(error) });
      return;
    }
    if ((await copyText(markdown)) === 'copied') {
      setFlash({ text: format === 'brief' ? 'Brief copied' : 'Style guide copied', button: format });
    } else {
      setManualCopy({ title: format === 'brief' ? 'Copy the brief' : 'Copy the style guide', text: markdown });
    }
  };

  const copyRecipe = async () => {
    const guide = detail.recipe?.guide;
    if (!guide) return;
    if ((await copyText(guide)) === 'copied') setFlash({ text: 'Recipe copied', button: 'recipe' });
    else setManualCopy({ title: 'Copy the recipe', text: guide });
  };

  const reanalyse = async () => {
    try {
      await reanalyseRef(id);
      setFlash({ text: 'Marked for re-analysis' });
      void load();
    } catch (error) {
      setFlash({ text: messageFor(error) });
    }
  };

  const removeItem = async (n: number) => {
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      await removeRefItem(id, n);
      setRemoving(null);
      setActiveItem(1);
      setFlash({ text: `Item ${n} removed` });
      void load();
    } catch (error) {
      setRemoveError(messageFor(error));
    } finally {
      setRemoveBusy(false);
    }
  };

  const trash = async () => {
    setTrashing(true);
    setTrashError(null);
    try {
      await trashRef(id);
      navigate(CATEGORY_ROUTES[fm.category]);
    } catch (error) {
      setTrashing(false);
      setTrashError(messageFor(error));
    }
  };

  const meta = [
    `Ref ${pad(fm.id)}`,
    platform && `from ${platform}`,
    `added ${formatDate(fm.added)}`,
    fm.analysed ? `analysed ${formatDate(fm.analysed)}` : 'not analysed yet',
  ].filter(Boolean).join(' · ');

  return (
    <main className="ref-page" aria-labelledby="ref-title">
      <nav className="crumbs" aria-label="Breadcrumb">
        <ol className="crumbs__trail">
          <li><Link to="/">Design Curation</Link></li>
          <li><Link to={CATEGORY_ROUTES[fm.category]}>{CATEGORY_LABELS[fm.category]}</Link></li>
          <li aria-current="page" className="crumbs__here">{fm.title}</li>
        </ol>
        <p className="crumbs__meta">{meta}</p>
      </nav>

      <div className="hero">
        <div className="hero__media">
          {parts.length > 1 ? (
            <ItemCarousel fm={fm} parts={parts} active={part.n} onSelect={setActiveItem}>
              <RefMedia fm={fm} files={part.files} state={part.capture.state} />
            </ItemCarousel>
          ) : (
            <RefMedia fm={fm} files={part.files} state={part.capture.state} />
          )}
          {sourceHref && (
            <p className="media__source">
              <a href={sourceHref} target="_blank" rel="noreferrer">
                {link ? `Source · ${link.replace(/^https?:\/\/(www\.)?/, '')}` : `Original file · ${part.source.file_name ?? 'download'}`}
                <span aria-hidden="true"> ↗</span>
              </a>
            </p>
          )}
          {part.n > 1 && (
            <ItemPanel id={id} part={part} onChanged={() => void load()} onRemove={() => { setRemoveError(null); setRemoving(part.n); }} />
          )}
        </div>

        <div className="hero__info">
          {editing ? (
            <>
              <h1 id="ref-title" className="ref-title ref-title--editing">{fm.title}</h1>
              <RefEditForm
                fm={fm}
                families={families}
                onCancel={() => setEditing(false)}
                onSave={async changes => {
                  const { fm: next } = await updateRef(id, changes);
                  setDetail(current => (current ? { ...current, fm: next } : current));
                  setEditing(false);
                  setFlash({ text: 'Saved' });
                }}
              />
            </>
          ) : (
            <>
              <h1 id="ref-title" className="ref-title">{fm.title}</h1>
              <p className="ref-sub">{[CATEGORY_LABELS[fm.category], host].filter(Boolean).join(' · ')}</p>
              {fm.idea && <p className="ref-idea">“{fm.idea}”</p>}
              <p className="ref-family">
                {fm.family
                  ? (
                    <Link to={`/family/${encodeURIComponent(fm.family)}`}>
                      ◆ {family?.name ?? fm.family}
                      {family && ` — ${memberCount} ${memberCount === 1 ? 'ref' : 'refs'}`}
                      {family?.status === 'proposed' && <span className="ref-family__note"> · proposed</span>}
                    </Link>
                  )
                  : <span className="ref-family--none">◇ Unsorted</span>}
              </p>
              <TagEditor tags={fm.tags} onChange={tags => patch({ tags })} />
              <div className="ref-actions">
                <button type="button" className="button button--ink" onClick={() => void copy('brief')}>
                  {flash?.button === 'brief' ? 'Copied' : 'Copy brief'}
                </button>
                {detail.recipe && (
                  <button type="button" className="button" onClick={() => void copyRecipe()}>
                    {flash?.button === 'recipe' ? 'Copied' : 'Copy recipe'}
                  </button>
                )}
                {fm.category === 'motion' && (
                  <button type="button" className="button" onClick={() => void copy('style-guide')}>
                    {flash?.button === 'style-guide' ? 'Copied' : 'Style guide'}
                  </button>
                )}
                {sourceHref && (
                  <a className="button" href={sourceHref} target="_blank" rel="noreferrer">
                    Open source <span aria-hidden="true">↗</span>
                  </a>
                )}
                {fm.status === 'analysed' && (
                  <button type="button" className="button" onClick={() => void reanalyse()}>Re-analyse</button>
                )}
                <button type="button" className="button" onClick={() => setAdding(true)} title="Add more pages, images or videos to this ref">
                  Add more
                </button>
                <button type="button" className="button" onClick={() => setEditing(true)}>Edit</button>
                <button type="button" className="button button--quiet" onClick={() => setConfirming(true)}>Delete</button>
              </div>
            </>
          )}
          <p className="ref-flash" role="status" aria-live="polite">{flash?.text}</p>
        </div>
      </div>

      {detail.recipe && <RecipeSection fm={fm} recipe={detail.recipe} />}

      {fm.status !== 'analysed' && <StatusPanel fm={fm} withNotes={!hasAnalysis} onChanged={() => void load()} />}
      {/* A ref marked for re-analysis keeps its last breakdown until the new one is saved. */}
      {hasAnalysis && <SectionsFor fm={fm} />}

      {manualCopy && (
        <ManualCopyDialog title={manualCopy.title} text={manualCopy.text} onClose={() => setManualCopy(null)} />
      )}

      {adding && (
        <AddRefModal
          target={{ id, title: fm.title }}
          onClose={() => setAdding(false)}
          onCreated={() => {
            setAdding(false);
            setActiveItem(Number.MAX_SAFE_INTEGER);
            setFlash({ text: 'Added to this ref' });
            void load();
          }}
          onOpenExisting={other => navigate(`/ref/${other}`)}
        />
      )}

      {removing !== null && (
        <ConfirmDialog
          title={`Remove item ${removing}?`}
          confirmLabel="Remove"
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void removeItem(removing)}
          onCancel={() => { setRemoving(null); setRemoveError(null); }}
        >
          <p>Its files move to <code>library/trash/</code>. Nothing is deleted for good.</p>
        </ConfirmDialog>
      )}

      {confirming && (
        <ConfirmDialog
          title="Move to trash?"
          confirmLabel="Move to trash"
          busy={trashing}
          error={trashError}
          onConfirm={() => void trash()}
          onCancel={() => { setConfirming(false); setTrashError(null); }}
        >
          <p>“{fm.title}” moves to <code>library/trash/</code>. Nothing is deleted for good.</p>
        </ConfirmDialog>
      )}
    </main>
  );
}

/** Stands in for the sections until the ref is captured and analysed. */
function StatusPanel({ fm, withNotes, onChanged }: { fm: RefFrontMatter; withNotes: boolean; onChanged: () => void }) {
  // The whole ref's state; a further item that failed is shown on that item, so it doesn't count here.
  const overall = overallCapture(fm).state;
  const state = overall === 'failed' && fm.capture.state !== 'failed' ? 'done' : overall;
  const signInPart = [fm, ...(fm.items ?? [])].find(p => p.capture.state === 'signin_needed');
  let panel;
  if (state === 'signin_needed') {
    panel = (
      <div className="status-panel status-panel--alert">
        <h2 className="status-panel__title">Sign-in needed</h2>
        <p className="status-panel__text">
          {hostOf(signInPart?.source.url) ?? 'This site'} only shows this post to signed-in visitors.
        </p>
        <SignInAction id={fm.id} />
      </div>
    );
  } else if (state === 'failed' || fm.status === 'capture_failed') {
    panel = (
      <div className="status-panel status-panel--alert">
        <h2 className="status-panel__title">Capture failed</h2>
        <p className="status-panel__error">{fm.capture.error ?? 'No reason was recorded.'}</p>
        <div className="status-panel__actions">
          <AttachDrop id={fm.id} onDone={onChanged} />
          <RetryAction id={fm.id} onDone={onChanged} />
        </div>
      </div>
    );
  } else if (state === 'queued' || state === 'capturing') {
    panel = (
      <div className="status-panel status-panel--busy">
        <h2 className="status-panel__title">Capturing…</h2>
        <p className="status-panel__text">This page fills in when the capture finishes.</p>
      </div>
    );
  } else {
    panel = (
      <div className="status-panel">
        <p className="status-panel__title">Awaiting analysis — in Claude Code, say <em>analyse new refs</em></p>
      </div>
    );
  }
  return (
    <div className="ref-status">
      {panel}
      {withNotes && fm.user_notes && (
        <section className="ref-status__notes">
          <h2 className="section__title">Your notes</h2>
          <p className="section__text section__text--notes">{fm.user_notes}</p>
        </section>
      )}
    </div>
  );
}
