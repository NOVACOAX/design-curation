// Copying text over plain http. Browsers only offer navigator.clipboard in a secure context
// (https or localhost), and the home server is reached at http://<LAN or Tailscale address>.

/** Copies with the old `execCommand('copy')` through a hidden textarea. True when the browser copied. */
function copyWithCommand(text: string): boolean {
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.position = 'fixed';
  box.style.top = '0';
  box.style.left = '0';
  box.style.opacity = '0';
  document.body.append(box);
  const before = document.activeElement as HTMLElement | null;
  try {
    box.select();
    return typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    return false;
  } finally {
    box.remove();
    before?.focus?.();
  }
}

/**
 * Copies `text`: the clipboard API in a secure context, else the old copy command. `'manual'` means
 * neither worked, so the caller should show the text for the user to copy themselves.
 */
export async function copyText(text: string): Promise<'copied' | 'manual'> {
  if (window.isSecureContext !== false && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return 'copied';
    } catch {
      // Blocked (no focus, or no permission): try the old way.
    }
  }
  return copyWithCommand(text) ? 'copied' : 'manual';
}
