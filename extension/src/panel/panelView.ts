// The save panel's DOM. panel.ts owns the state and decides what is shown; this only builds elements.
import { CATEGORIES, CATEGORY_LABELS } from '../../../src/core/categories.ts';
import type { Category } from '../../../src/core/categories.ts';

/** Short chip labels so all six fit one row in 360 px. The full name is the chip's tooltip and accessible name. */
const CHIP_LABELS: Record<Category, string> = {
  web: 'Web',
  app: 'App',
  photography: 'Photo',
  videography: 'Video',
  graphic: 'Graphic',
  motion: 'Motion',
};

export type PanelView = {
  close: HTMLButtonElement;
  preview: HTMLElement;
  choice: HTMLElement;
  form: HTMLElement;
  /**
   * Where the save goes: a search box over the library's refs. Empty means a new ref; the chosen ref's id is in
   * `picker.dataset.target`.
   */
  target: HTMLInputElement;
  targetList: HTMLUListElement;
  picker: HTMLElement;
  chipRow: HTMLElement;
  chips: HTMLButtonElement[];
  notes: HTMLTextAreaElement;
  progress: HTMLElement;
  bar: HTMLElement;
  status: HTMLElement;
  save: HTMLButtonElement;
  done: HTMLElement;
  /** Errors that aren't about the save itself (Open failing), shown in any state. */
  notice: HTMLElement;
};

type Props = Record<string, string | boolean>;

/** Creates an element with attributes (true → present, false → absent) and children. */
export function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: Props = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === true) node.setAttribute(name, '');
    else if (value !== false) node.setAttribute(name, value);
  }
  node.append(...children);
  return node;
}

export function buildView(doc: Document): PanelView {
  const close = el(doc, 'button', { type: 'button', class: 'close', 'aria-label': 'Close', title: 'Close (Esc)' }, ['×']);
  const preview = el(doc, 'div', { class: 'preview' });
  const choice = el(doc, 'div', { class: 'choice', role: 'group', 'aria-label': 'What to save', hidden: true });
  const chips = CATEGORIES.map(category =>
    el(doc, 'button', { type: 'button', class: 'chip', 'data-category': category, 'aria-pressed': 'false', title: CATEGORY_LABELS[category], 'aria-label': CATEGORY_LABELS[category] }, [
      CHIP_LABELS[category],
    ]),
  );
  const target = el(doc, 'input', {
    type: 'search',
    name: 'target',
    role: 'combobox',
    'aria-label': 'Save to',
    'aria-autocomplete': 'list',
    'aria-expanded': 'false',
    'aria-controls': 'target-list',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: 'New ref · type to find one',
  });
  const targetList = el(doc, 'ul', { id: 'target-list', class: 'target-list', role: 'listbox', 'aria-label': 'Refs', hidden: true });
  const picker = el(doc, 'div', { class: 'picker', 'data-target': '' }, [target, targetList]);
  const chipRow = el(doc, 'div', { class: 'chips', role: 'group', 'aria-label': 'Category' }, chips);
  const notes = el(doc, 'textarea', { name: 'notes', rows: '3', placeholder: 'Notes (optional)', 'aria-label': 'Notes', spellcheck: 'true' });
  const bar = el(doc, 'div', { class: 'bar' });
  const progress = el(doc, 'div', { class: 'progress', hidden: true }, [bar]);
  const status = el(doc, 'div', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const save = el(doc, 'button', { type: 'button', 'data-action': 'save' }, ['Save ↵']);
  const form = el(doc, 'div', { class: 'form' }, [
    el(doc, 'div', { class: 'target' }, [el(doc, 'span', { class: 'label', 'aria-hidden': 'true' }, ['Save to']), picker]),
    chipRow,
    notes,
    progress,
    status,
    el(doc, 'div', { class: 'actions' }, [save]),
  ]);
  const done = el(doc, 'div', { class: 'done', role: 'status', hidden: true });
  const notice = el(doc, 'p', { class: 'notice', role: 'alert', hidden: true });

  doc.body.append(
    el(doc, 'main', { class: 'panel' }, [
      el(doc, 'header', { class: 'head' }, [el(doc, 'h1', { class: 'panel-title' }, ['Add to Design Curation']), close]),
      preview,
      choice,
      form,
      done,
      notice,
    ]),
  );
  return { close, preview, choice, form, target, targetList, picker, chipRow, chips, notes, progress, bar, status, save, done, notice };
}

/** A page or link: its title (or address) and host. */
export function pagePreview(doc: Document, title: string, url: string): HTMLElement {
  let host = url;
  try {
    host = new URL(url).host;
  } catch {
    // Keep the raw text.
  }
  return el(doc, 'div', { class: 'page' }, [el(doc, 'p', { class: 'page-title' }, [title || url]), el(doc, 'p', { class: 'label' }, [host])]);
}

/** A thumbnail or a looping, muted clip of the media being saved. */
export function mediaPreview(doc: Document, blob: Blob): HTMLElement {
  // jsdom has no createObjectURL; a real panel always does.
  const src = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : '';
  if (blob.type.startsWith('video/')) {
    const video = el(doc, 'video', { class: 'media', src, autoplay: true, loop: true, muted: true, playsinline: true });
    video.muted = true; // the attribute alone doesn't always count as muted for autoplay
    return video;
  }
  return el(doc, 'img', { class: 'media', src, alt: '' });
}
