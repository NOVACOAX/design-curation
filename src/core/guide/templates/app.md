## Template: App

Same as Web, with more about structure. Screenshots are often all you have, so mark every value read from pixels as `estimated`.

Sections:

- `layout`, `type`, `components`, `motion`, `responsive` (all required): as for Web, with values. Good: "Tab bar 49pt tall, 5 items, 24pt icons; content inset 16pt".
- `navigation` (required): the pattern and where each destination lives. Good: "Bottom tab bar with 4 tabs; detail screens push from the right; one floating action button bottom right, 56pt".
- `platform` (required): iOS, Android or desktop, and which conventions it follows or breaks. Good: "iOS: large title collapsing to 17pt on scroll, SF Pro, system sheet at 60 percent height".
- `states` (optional, include if visible): empty, loading, error. Good: "Empty state: 120pt illustration, 15pt grey caption, one primary button".
- For `responsive`, describe the phone / tablet / desktop breakpoints the screens show.

Also fill `palette`, `fonts`, and `direction_web_app`.
Tool settings: none for App. Leave `tool_settings` out.
