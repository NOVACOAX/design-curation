## Template: Web

Palette and fonts come from `styles.json` and are `measured` / `confirmed`; layout and motion you read from the screenshots, the scroll recording and the CSS.

Sections (all required):

- `layout`: grid and composition. Column count, max width, outer margins, gutter, vertical rhythm, what the first screen shows, how hierarchy is built (sizes and ratios). Good: "12 columns, 1200px max, 96px margins at 1440; hero headline spans 8 columns".
- `type`: each text role with family, size, weight, line height and tracking. Good: "H1 Instrument Serif 72px / 1.05, -0.01em; body 16px / 1.5".
- `components`: buttons, cards, nav, inputs, tags, with radius, height, padding, border and fill. Good: "Pill button 44px tall, 999px radius, ink fill, 20px side padding".
- `motion`: what moves, duration, easing and trigger (load, scroll, hover). Good: "Hero lines rise 14px and fade over 600ms ease-out on load; cards lift 4px on hover over 200ms".
- `responsive`: what changes at about 390, 768 and 1440. Good: "At 390 the headline is 40px and the grid is one column".

Also fill `palette` (with roles), `fonts`, and `direction_web_app`.
Tool settings: none for Web. Leave `tool_settings` out.
