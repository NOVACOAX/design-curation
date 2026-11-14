import type { ReactNode } from 'react';
import { LIGHTROOM_KEYS, SECTION_SPECS } from '../../../src/core/categories.ts';
import type { RefFrontMatter } from '../api.ts';
import { EstimateMark } from '../components/EstimateMark.tsx';

type Props = { fm: RefFrontMatter };

/** Section keys the analysis may add beyond the category's own, labelled the same way. */
const labelFor = (key: string): string => {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

function Section({ title, wide = false, children }: { title: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <section className={`section${wide ? ' section--wide' : ''}`}>
      <h2 className="section__title">{title}</h2>
      {children}
    </section>
  );
}

function Lines({ items }: { items: string[] }) {
  return (
    <ul className="section__list">
      {items.map((item, i) => <li key={i}>{item}</li>)}
    </ul>
  );
}

/** Lightroom rows in the order the develop panel shows them; unknown keys follow, A–Z. */
function lightroomRows(settings: Record<string, number>): [string, number][] {
  const order = new Map(LIGHTROOM_KEYS.map((key, i) => [key, i]));
  return Object.entries(settings).sort(([a], [b]) =>
    (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity) || a.localeCompare(b));
}

/**
 * The breakdown of an analysed ref: palette and type first, then the category's sections in
 * SECTION_SPECS order, tool settings, notes, and the full-width "Direction for web / app" panel.
 */
export function SectionsFor({ fm }: Props) {
  const specs = SECTION_SPECS[fm.category];
  const known = new Set(specs.map(spec => spec.key));
  const sections = [
    ...specs.filter(spec => spec.key !== 'type').map(spec => ({ key: spec.key, label: spec.label })),
    ...Object.keys(fm.sections).filter(key => !known.has(key) && key !== 'type').map(key => ({ key, label: labelFor(key) })),
  ].filter(({ key }) => (fm.sections[key]?.length ?? 0) > 0);
  const typeNotes = fm.sections.type ?? [];
  const tools = fm.tool_settings ?? {};
  const lightroom = tools.lightroom && Object.keys(tools.lightroom).length > 0 ? lightroomRows(tools.lightroom) : null;
  const direction = fm.direction_web_app;

  return (
    <div className="sections">
      {fm.palette.length > 0 && (
        <Section title="Palette">
          <ul className="swatches">
            {fm.palette.map((entry, i) => (
              <li key={`${entry.hex}-${i}`} className="swatch">
                <span className="swatch__chip" style={{ background: entry.hex }} aria-hidden="true" />
                <span className="swatch__hex">{entry.hex}</span>
                <span className="swatch__role">
                  {entry.role}
                  {entry.confidence === 'estimated' && <> <EstimateMark /></>}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {(fm.fonts.length > 0 || typeNotes.length > 0) && (
        <Section title="Type">
          {fm.fonts.length > 0 && (
            <ul className="fonts">
              {fm.fonts.map((font, i) => (
                <li key={`${font.name}-${i}`} className="font">
                  <span className="font__name">{font.name}</span>
                  <span className="font__meta">
                    {[font.role, font.size_hint].filter(Boolean).join(' · ')}
                    {font.confidence === 'estimated' && <> <EstimateMark /></>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {typeNotes.length > 0 && <Lines items={typeNotes} />}
        </Section>
      )}

      {sections.map(({ key, label }) => (
        <Section key={key} title={label}>
          <Lines items={fm.sections[key]!} />
        </Section>
      ))}

      {lightroom && (
        <Section title={<>Lightroom starting point <EstimateMark /></>}>
          <table className="settings-table">
            <caption className="visually-hidden">Lightroom develop settings, estimated</caption>
            <tbody>
              {lightroom.map(([key, value]) => (
                <tr key={key}>
                  <th scope="row">{key}</th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="section__foot">Lightroom Classic develop-setting names, as in style.json.</p>
        </Section>
      )}

      {tools.photoshop && tools.photoshop.length > 0 && (
        <Section title="Photoshop notes">
          <Lines items={tools.photoshop} />
        </Section>
      )}

      {tools.davinci && tools.davinci.length > 0 && (
        <Section title={<>DaVinci grade notes <EstimateMark /></>}>
          <Lines items={tools.davinci} />
        </Section>
      )}

      {fm.analysis_notes && (
        <Section title="Analysis notes">
          <p className="section__text">{fm.analysis_notes}</p>
        </Section>
      )}

      <Section title="Your notes">
        {fm.user_notes
          ? <p className="section__text section__text--notes">{fm.user_notes}</p>
          : <p className="section__empty">No notes yet. Add them with Edit.</p>}
      </Section>

      {direction && (
        <Section title="Direction for web / app" wide>
          <div className="direction">
            {([['Carry over', direction.carry_over], ['Adapt', direction.adapt], ['Avoid', direction.avoid]] as const).map(([label, items]) => (
              <div key={label} className="direction__col">
                <h3 className="direction__title">{label}</h3>
                <Lines items={items} />
              </div>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
