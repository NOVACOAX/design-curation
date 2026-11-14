# Design Curation

A private, local library of design references in six categories (Web, App, Photography, Videography, Graphic, Motion Graphics). The user imports refs through a PWA, the app captures their media, and Claude Code analyses them through the `design-curation` MCP server. Any Claude Code project on this Mac can then search and read the refs.

- Spec: `docs/superpowers/specs/2026-11-13-design-curation-design.md`. Read it before changing behaviour.
- Plan: `docs/superpowers/plans/2026-11-13-design-curation.md` (global constraints, file layout).
- Analysis rules: `src/core/guide/analysis-guide.md`, plus a template per category in `src/core/guide/templates/`.

## Commands

| Command | What it does |
|---|---|
| `pnpm install && pnpm run setup` | One-time setup: checks ffmpeg/ffprobe/yt-dlp/sips, installs Playwright Chromium, creates `library/`, builds the app, registers the MCP at user scope |
| `pnpm run server` | Builds `web/` and serves the app and API on http://127.0.0.1:4637. Runs until stopped |
| `pnpm run install-launcher` | Installs `/Applications/Design Curation.app`, which starts the server on open (with auto-stop) and opens the Chrome app. Hides Chrome's own app from Spotlight. `--remove` undoes it |
| `pnpm run dev:web` | Vite dev server on 4638, proxying the API to 4637 |
| `pnpm test` | Unit and web tests (vitest) |
| `pnpm run test:smoke` | Capture smoke tests against real sites (network, slow) |
| `pnpm run reindex` | Rebuilds `library/index.sqlite` from the `ref.md` files |
| `pnpm run mcp` | Runs the stdio MCP server directly |
| `pnpm run uninstall-mcp` | Removes the MCP registration. Never touches `library/` |

Node 24 runs the TypeScript directly (type stripping), so there is no backend build. Use explicit `.ts` import extensions, and no enums, namespaces or parameter properties.

## Where things live

- `library/` (override with `DC_LIBRARY_DIR`): `refs/NNNN-slug/ref.md` plus `source/`, `capture/`, `frames/`, `thumb.webp`; `families/*.md`; `trash/`; `index.sqlite` (derived, rebuildable).
- `browser-profile/` (override with `DC_PROFILE_DIR`): the Playwright profile the user signs into. No passwords are stored anywhere.
- Both are git-ignored. Read paths through `paths()` in `src/core/config.ts` at call time, never at import time.
- The port (4637) is defined once, in `src/core/config.ts`.
- Launcher: `scripts/launcher.ts` (install), `scripts/launch.ts` (what the app runs). Chrome's PWA app is moved to `~/Library/Application Support/Design Curation/Chrome App.noindex/`; server log in `~/Library/Logs/Design Curation/server.log`.

## Rules

- The server starts only when the user opens the launcher app or runs `pnpm run server`. No launchd agent, no login item. With `DC_AUTO_STOP=1` (set by the launcher) it stops itself 2 min after the last app window closes, unless a capture or sign-in window is running. Only the installed app window keeps it up (its SSE stream sends `?app=1` in display-mode standalone); browser tabs and preview panes don't.
- **Analysis is written only through the MCP** (`save_analysis`, `update_ref`). The app never analyses and never calls an Anthropic API.
- `ref.md` front matter is the source of truth; the body is regenerated from it on every save.
- Fields in a ref's `locked_fields` (the user's edits) are never overwritten by analysis. `user_notes` are the user's.
- Families proposed by analysis stay `proposed` until the user accepts them. Merging and renaming happen only on the user's confirmation.
- Deleting a ref moves it to `library/trash/`. Nothing hard-deletes.
- Mark estimated values (fonts guessed from an image, Lightroom settings guessed from a JPEG) as estimated.
- No image or video generation prompts.

## Using the MCP

When the user says **"analyse new refs"**: `list_pending` → `get_ref_for_analysis` (paged) → `save_analysis` for each, then `update_family` where a family changed and `review_families` at the end. The same steps are in the `analyse-new-refs` MCP prompt.
