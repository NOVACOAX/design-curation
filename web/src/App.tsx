import { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter, Link, Route, Routes, useNavigate } from 'react-router-dom';
import { CATEGORIES, CATEGORY_ROUTES } from '../../src/core/categories.ts';
import { getStats, listFamilies, useLibraryEvents } from './api.ts';
import type { Counts, FamilyWithMembers, LibraryEvent } from './api.ts';
import { AddRefModal, readClipboard } from './components/AddRefModal.tsx';
import type { ImportSeed } from './components/AddRefModal.tsx';
import { Header } from './components/Header.tsx';
import { InstallBanner } from './components/InstallBanner.tsx';
import { ServerDown } from './components/ServerDown.tsx';
import { FamilyPage } from './pages/FamilyPage.tsx';
import { LibraryPage } from './pages/LibraryPage.tsx';
import { QueuePage } from './pages/QueuePage.tsx';
import { RefDetailPage } from './pages/RefDetailPage.tsx';
import { SearchPage } from './pages/SearchPage.tsx';
import { useScrollMemory } from './scrollMemory.ts';

// --- Imports that arrive from outside React ("Open with", see main.tsx) --------------------

let pendingImport: ImportSeed | null = null;
let importListener: ((seed: ImportSeed) => void) | null = null;

/** Opens the import modal with these files, now or as soon as the app has mounted. */
export function queueImport(seed: ImportSeed): void {
  if (importListener) importListener(seed);
  else pendingImport = seed;
}

// -------------------------------------------------------------------------------------------

type Library = { counts: Counts; families: FamilyWithMembers[] };

const EVENT_SETTLE_MS = 150;
const TOAST_MS = 4000;
/** How often to try again while the server is unreachable after the library had loaded. */
const RECONNECT_MS = 5000;

const isEditable = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]') !== null;

export default function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}

function Shell() {
  const navigate = useNavigate();
  useScrollMemory();
  const [library, setLibrary] = useState<Library | null>(null);
  const [down, setDown] = useState(false);
  const [checking, setChecking] = useState(false);
  const [version, setVersion] = useState(0);
  const [importing, setImporting] = useState<{ seed: ImportSeed; key: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const running = useRef(false);
  const again = useRef(false);

  /**
   * Reloads counts and families and bumps `version` so pages refetch. Down only if /api/stats fails.
   * Once the library has loaded, a failure keeps it on screen (and any open import) under a slim bar.
   */
  const refresh = useCallback(async () => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    setChecking(true);
    do {
      again.current = false;
      try {
        const counts = await getStats();
        const families = await listFamilies().catch(() => null);
        setLibrary(current => ({ counts, families: families ?? current?.families ?? [] }));
        setDown(false);
        setVersion(v => v + 1);
      } catch {
        setDown(true);
      }
    } while (again.current);
    running.current = false;
    setChecking(false);
  }, []);

  const retry = useCallback(() => void refresh(), [refresh]);
  useEffect(retry, [retry]);

  // Library changes arrive in bursts (a ref event, then counts); refresh once they settle.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useLibraryEvents(useCallback((_event: LibraryEvent) => {
    clearTimeout(settle.current);
    settle.current = setTimeout(() => void refresh(), EVENT_SETTLE_MS);
  }, [refresh]));
  useEffect(() => () => clearTimeout(settle.current), []);

  const openImport = useCallback((seed: ImportSeed) => {
    setImporting(current => ({ seed, key: (current?.key ?? 0) + 1 }));
  }, []);
  const closeImport = useCallback(() => setImporting(null), []);

  useEffect(() => {
    importListener = openImport;
    if (pendingImport) {
      openImport(pendingImport);
      pendingImport = null;
    }
    return () => {
      importListener = null;
    };
  }, [openImport]);

  // Paste or drop anywhere (outside text fields) starts an import. The open modal handles its own.
  const modalOpen = importing !== null;
  useEffect(() => {
    if (modalOpen) return;
    const onPaste = (event: ClipboardEvent) => {
      if (isEditable(event.target)) return;
      const seed = readClipboard(event.clipboardData);
      if (!seed) return;
      event.preventDefault();
      openImport(seed);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [modalOpen, openImport]);

  useEffect(() => {
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;
    const onDragOver = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    // Without this the browser would open the dropped file in place of the app.
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!modalOpen && files.length) openImport({ files });
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [modalOpen, openImport]);

  const lost = down && library !== null;
  useEffect(() => {
    if (!lost) return;
    const timer = setInterval(retry, RECONNECT_MS);
    return () => clearInterval(timer);
  }, [lost, retry]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  if (down && !library) return <ServerDown onRetry={retry} checking={checking} />;
  if (!library) return <div className="app-loading" aria-busy="true" />;

  const { counts, families } = library;
  const page = (category?: (typeof CATEGORIES)[number]) => (
    <LibraryPage
      key={category ?? 'all'}
      category={category}
      counts={counts}
      families={families}
      version={version}
      onAdd={() => openImport({})}
    />
  );

  return (
    <div className="app">
      {lost && <p className="offline-bar" role="status">Server unreachable — retrying</p>}
      <a className="skip-link" href="#content">Skip to refs</a>
      <InstallBanner />
      <Header refs={counts.total} families={families.length} awaiting={counts.pending} onAdd={() => openImport({})} />
      <div id="content" tabIndex={-1}>
        <Routes>
          <Route path="/" element={page()} />
          {CATEGORIES.map(category => (
            <Route key={category} path={CATEGORY_ROUTES[category]} element={page(category)} />
          ))}
          <Route path="/ref/:id" element={<RefDetailPage families={families} />} />
          <Route path="/family/:slug" element={<FamilyPage families={families} />} />
          <Route path="/queue" element={<QueuePage />} />
          <Route path="/search" element={<SearchPage families={families} />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </div>

      {importing && (
        <AddRefModal
          key={importing.key}
          seed={importing.seed}
          onClose={closeImport}
          onCreated={ids => {
            closeImport();
            setToast(ids.length === 1 ? 'Saved. Capturing it now.' : `Saved ${ids.length} refs. Capturing them now.`);
            void refresh();
          }}
          onOpenExisting={id => {
            closeImport();
            navigate(`/ref/${id}`);
          }}
        />
      )}

      <div className="toast-region" role="status" aria-live="polite">
        {toast && <p className="toast">{toast}</p>}
      </div>
    </div>
  );
}

function NotFound() {
  return (
    <main className="notice">
      <p className="notice__title">Nothing lives at this address</p>
      <Link to="/" className="link-button">Back to the library</Link>
    </main>
  );
}
