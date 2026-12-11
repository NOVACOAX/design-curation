import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { headingId } from './recipeHeadings.ts';

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) return textOf((node.props as { children?: ReactNode }).children);
  return '';
}

const COMPONENTS: Components = {
  h2: ({ children }) => <h3 id={headingId(textOf(children))} className="recipe__h2">{children}</h3>,
  h1: ({ children }) => <p className="recipe__h1">{children}</p>,
  h3: ({ children }) => <h4 className="recipe__h3">{children}</h4>,
  table: ({ children }) => (
    <div className="recipe__table" tabIndex={0} role="group" aria-label="Table (scrolls sideways)">
      <table>{children}</table>
    </div>
  ),
  // react-markdown already drops unsafe protocols such as javascript:; links leave the app.
  a: ({ href, children }) => (href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>),
};

/**
 * The recipe guide as HTML. Raw HTML in the Markdown is never rendered: react-markdown leaves it out
 * unless a plugin adds it, and none does here. Loaded lazily so other pages don't carry the parser.
 */
export default function RecipeMarkdown({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>{text}</Markdown>;
}
