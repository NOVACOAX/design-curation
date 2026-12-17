import { Suspense, lazy, useState } from 'react';
import type { RefFrontMatter, RefRecipe } from '../api.ts';
import { guideHeadings } from './recipeHeadings.ts';

const RecipeMarkdown = lazy(() => import('./RecipeMarkdown.tsx'));

const MADE_WITH: Record<string, string> = { remotion: 'Remotion', hyperframes: 'HyperFrames', 'davinci resolve': 'DaVinci Resolve', ffmpeg: 'FFmpeg', html: 'HTML' };

function byteSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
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

type Props = { fm: RefFrontMatter; recipe: RefRecipe };

/** A ref's full recipe: who made it, jump links, the guide (folded at first) and its code. */
export function RecipeSection({ fm, recipe }: Props) {
  const [open, setOpen] = useState(false);
  const meta = fm.recipe;
  const headings = guideHeadings(recipe.guide);
  const upstream = webUrl(meta?.upstream);
  const madeWith = (meta?.made_with ?? []).map(tool => MADE_WITH[tool.toLowerCase()] ?? tool).join(', ');

  const jump = (id: string) => {
    setOpen(true);
    // After the guide unfolds, bring the heading into view.
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView?.({ block: 'start' }));
  };

  return (
    <section className="recipe" aria-labelledby="recipe-title">
      <header className="recipe__head">
        <h2 id="recipe-title" className="section__title recipe__title">Recipe</h2>
        <p className="recipe__credit">
          {[meta?.credit, madeWith && `Made with ${madeWith}`].filter(Boolean).join(' · ')}
          {meta?.licence && (
            <>
              {' · '}
              {upstream
                ? <a href={upstream} target="_blank" rel="noreferrer">{meta.licence}<span aria-hidden="true"> ↗</span></a>
                : meta.licence}
            </>
          )}
        </p>
      </header>

      {headings.length > 0 && (
        <nav className="recipe__jumps" aria-label="Recipe contents">
          {headings.map(h => (
            <a key={h.id} href={`#${h.id}`} onClick={event => { event.preventDefault(); jump(h.id); }}>{h.text}</a>
          ))}
        </nav>
      )}

      <div id="recipe-guide" className={`recipe__guide${open ? '' : ' recipe__guide--folded'}`}>
        <Suspense fallback={<pre className="recipe__plain">{recipe.guide}</pre>}>
          <RecipeMarkdown text={recipe.guide} />
        </Suspense>
      </div>
      <button
        type="button"
        className="recipe__toggle"
        aria-expanded={open}
        aria-controls="recipe-guide"
        onClick={() => setOpen(o => !o)}
      >
        {open ? 'Show less' : 'Show all'}
      </button>

      {(recipe.files.length > 0 || recipe.zip) && (
        <div className="recipe__code">
          <h3 className="recipe__code-title">
            Code <span className="count">({recipe.files.length} {recipe.files.length === 1 ? 'file' : 'files'})</span>
          </h3>
          {recipe.files.length > 0 && (
            <ul className="recipe__files">
              {recipe.files.map(file => (
                <li key={file.path}>
                  <a href={file.url} target="_blank" rel="noreferrer">{file.path}</a>
                  <span className="recipe__size"> {byteSize(file.bytes)}</span>
                </li>
              ))}
            </ul>
          )}
          {recipe.zip && <a className="button" href={recipe.zip} download="code.zip">Download .zip</a>}
        </div>
      )}
    </section>
  );
}
