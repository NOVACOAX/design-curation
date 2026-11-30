import '@testing-library/jest-dom/vitest';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { InstallBanner } from '../../web/src/components/InstallBanner.tsx';
import { resetInstallPrompt, watchInstallPrompt } from '../../web/src/installPrompt.ts';

beforeAll(() => watchInstallPrompt(window));

afterEach(() => {
  cleanup();
  resetInstallPrompt();
  localStorage.clear();
});

/** What Chrome fires once the page can be installed. */
function offerInstall(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => undefined),
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

test('shows nothing until the browser offers to install', () => {
  render(<InstallBanner local />);
  expect(screen.queryByRole('region', { name: 'Install the app' })).not.toBeInTheDocument();
});

test('offers a one-click install that opens the browser dialog, then says what changed', async () => {
  render(<InstallBanner local />);
  const event = offerInstall();
  expect(event.defaultPrevented).toBe(true);
  expect(screen.getByText(/opening it starts the library/)).toBeInTheDocument();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Install app' }));
  });
  expect(event.prompt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('Installed. From now on, open Design Curation from your apps; it starts the library by itself.');
});

test('a declined install hides the banner', async () => {
  render(<InstallBanner local />);
  offerInstall('dismissed');
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Install app' }));
  });
  expect(screen.queryByRole('region', { name: 'Install the app' })).not.toBeInTheDocument();
});

test('"Not now" hides it and remembers', () => {
  render(<InstallBanner local={false} />);
  offerInstall();
  expect(screen.getByText('Install Design Curation as an app: it gets its own window.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
  expect(screen.queryByRole('region', { name: 'Install the app' })).not.toBeInTheDocument();
  expect(localStorage.getItem('dc-install-banner-dismissed')).toBe('1');
});
