import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { RESTORE_FOR_MS, useScrollMemory } from '../../web/src/scrollMemory.ts';

// jsdom doesn't lay pages out or scroll: the page height and the scroll position are played here.
let pageHeight = 0;
let y = 0;
const scrollTo = vi.fn((_x: number, to: number) => {
  y = Math.max(0, Math.min(to, pageHeight));
  window.dispatchEvent(new Event('scroll'));
});
const scrollBy = (to: number) => act(() => scrollTo(0, to));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  sessionStorage.clear();
  pageHeight = 5000;
  y = 0;
  scrollTo.mockClear();
  Object.defineProperty(window, 'scrollY', { get: () => y, configurable: true });
  vi.stubGlobal('scrollTo', scrollTo);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function Shell() {
  useScrollMemory();
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>Back</button>
      <Routes>
        <Route path="/" element={<Grid />} />
        <Route path="/ref/:id" element={<p>Ref page</p>} />
      </Routes>
    </>
  );
}

/** Like the library, the grid's cards arrive a moment after it mounts. */
function Grid() {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), 500);
    return () => clearTimeout(timer);
  }, []);
  return loaded ? <Link to="/ref/19">Open ref</Link> : <p>Loading…</p>;
}

const renderApp = () => render(<MemoryRouter><Shell /></MemoryRouter>);

test('Back returns to where the grid was scrolled, once its cards are there', async () => {
  renderApp();
  await act(() => vi.advanceTimersByTimeAsync(500));
  scrollBy(2100);

  fireEvent.click(screen.getByRole('link', { name: 'Open ref' }));
  expect(screen.getByText('Ref page')).toBeInTheDocument();
  expect(y).toBe(0); // a new page opens at the top

  // Going back, the grid is short until its cards load; the position is reached after.
  pageHeight = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  expect(y).toBe(0);
  pageHeight = 5000;
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(y).toBe(2100);
});

test('scrolling by hand while going back stops the pull, and it gives up after a while', async () => {
  renderApp();
  await act(() => vi.advanceTimersByTimeAsync(500));
  scrollBy(3000);
  fireEvent.click(screen.getByRole('link', { name: 'Open ref' }));

  pageHeight = 0;
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  fireEvent.wheel(window);
  pageHeight = 5000;
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(y).toBe(0);

  scrollBy(3000);
  fireEvent.click(screen.getByRole('link', { name: 'Open ref' }));
  pageHeight = 1000;
  fireEvent.click(screen.getByRole('button', { name: 'Back' }));
  await act(() => vi.advanceTimersByTimeAsync(RESTORE_FOR_MS + 100));
  const calls = scrollTo.mock.calls.length;
  pageHeight = 5000;
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(scrollTo.mock.calls.length).toBe(calls);
  expect(y).toBe(1000);
});
