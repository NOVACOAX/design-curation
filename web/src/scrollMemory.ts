import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const STORE = 'dc-scroll';
/** How long going back keeps trying to reach the old position while the page is still loading. */
export const RESTORE_FOR_MS = 3000;
/** Any of these means the user is moving the page themselves, so going back stops pulling it. */
const USER_INPUT = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;

type Positions = Record<string, number>;

function load(): Positions {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(STORE) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Positions) : {};
  } catch {
    return {};
  }
}

function persist(positions: Positions): void {
  try {
    sessionStorage.setItem(STORE, JSON.stringify(positions));
  } catch { /* storage full or blocked: positions still last until the tab reloads */ }
}

/**
 * Remembers how far each history entry was scrolled, and goes back there on Back and Forward (and on a
 * reload). A new page opens at the top. Pages that load their content after mounting are waited for.
 */
export function useScrollMemory(): void {
  const location = useLocation();
  const navigation = useNavigationType();
  const key = useRef(location.key);
  const positions = useRef<Positions | null>(null);
  const restoring = useRef(false);
  const stored = (): Positions => (positions.current ??= load());

  // The browser's own restoration runs before the page has its content, and lands short.
  useEffect(() => {
    if (!('scrollRestoration' in history)) return;
    const before = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => { history.scrollRestoration = before; };
  }, []);

  useEffect(() => {
    const onScroll = () => {
      if (!restoring.current) stored()[key.current] = window.scrollY;
    };
    const onHide = () => persist(stored());
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', onHide);
    };
  }, []);

  useLayoutEffect(() => {
    key.current = location.key;
    persist(stored());
    const target = navigation === 'POP' ? stored()[location.key] : undefined;
    if (target === undefined) {
      if (navigation === 'PUSH') window.scrollTo(0, 0);
      return;
    }

    restoring.current = true;
    const until = performance.now() + RESTORE_FOR_MS;
    let frame = 0;
    const stop = () => {
      restoring.current = false;
      cancelAnimationFrame(frame);
      for (const type of USER_INPUT) window.removeEventListener(type, stop);
    };
    const attempt = () => {
      window.scrollTo(0, target);
      if (Math.abs(window.scrollY - target) < 2 || performance.now() > until) stop();
      else frame = requestAnimationFrame(attempt);
    };
    for (const type of USER_INPUT) window.addEventListener(type, stop, { passive: true });
    attempt();
    return stop;
  }, [location.key, navigation]);
}
