# Design Curation

A private library of design references in six categories (Web, App, Photography, Videography, Graphic, Motion Graphics). It runs as an always-on CasaOS app on the user's home server, `my-server`. The user imports refs in the web app, the server captures their media, and Claude Code analyses them through the `design-curation` MCP at `/mcp`. Any Claude Code project on a machine where the MCP is registered can then search and read the refs.

- Specs: `docs/superpowers/specs/2026-11-13-design-curation-design.md` (the app) and `docs/superpowers/specs/2026-11-18-home-server-design.md` (the server move). Read them before changing behaviour.
- Plans: `docs/superpowers/plans/2026-11-13-design-curation.md` and `docs/superpowers/plans/2026-11-18-home-server.md`. Status of the move: `docs/superpowers/plans/2026-11-18-home-server-status.md`.
- Analysis rules: `src/core/guide/analysis-guide.md`, plus a template per category in `src/core/guide/templates/`.

## Commands

| Command | What it does |
|---|---|
| `pnpm run deploy` | Copies this repo to the server, builds the image there, and installs the app (first time, through CasaOS) or recreates the container on the new image. Reads `deploy/server.env` |
| `pnpm run migrate-library` | Copies the Mac's `library/` to the server and checks the ref counts match. Stop the container first |
| `pnpm run register-mcp` | Registers the server's MCP (`<public URL>/mcp`, Bearer token) with Claude Code at user scope |
| `pnpm run install-signin-helper` | Installs `/Applications/Design Curation Sign-In.app`, which handles the app's "Sign in on your Mac" links. `--remove` undoes it |
| `pnpm run signin-helper -- --set-token` | Sets the server address and token the sign-in helper uses |
| `pnpm install && pnpm run setup` | Local dev setup: checks ffmpeg/ffprobe/yt-dlp, installs Playwright Chromium, creates `library/`, builds the app |
| `pnpm run server` | Builds `web/` and serves the app and API on http://127.0.0.1:4637 (auth off on loopback). Runs until stopped |
| `pnpm run dev:web` | Vite dev server on 4638, proxying the API to 4637 |
| `pnpm run build:extension` | Builds the Chrome extension to `extension/dist/`; load it unpacked at `chrome://extensions` |
| `pnpm test` | Unit and web tests (vitest) |
| `pnpm run test:smoke` | Smoke tests: capture against real sites (network, slow), and the Chrome extension end to end in headless Chromium against a local server |
| `pnpm run reindex` | Rebuilds `library/index.sqlite` from the `ref.md` files |
| `pnpm run mcp` | Runs the stdio MCP server directly (local dev) |
| `pnpm run uninstall-mcp` | Removes the MCP registration. Never touches `library/` |

Node 24 runs the TypeScript directly (type stripping), so there is no backend build. Use explicit `.ts` import extensions, and no enums, namespaces or parameter properties.

## Where things live

- **On the server:** `/DATA/AppData/design-curation/`, mounted at `/data` in the container: `library/`, `browser-profile/`, `src/` (the rsync'd repo the image is built from) and `docker-compose.yml` (mode 600, holds the token). At home `http://design.home` (Pi-hole local DNS record, plus Nginx Proxy Manager proxy host 24 → 192.168.1.50:4637), LAN `http://192.168.1.50:4637`, Tailscale `http://my-server.example-tailnet.ts.net:4637`, SSH host `my-server`.
- **Image:** `Dockerfile`, built on the server as `design-curation:local`; container `design-curation`. CasaOS compose template: `deploy/casaos/docker-compose.yml`. Deploy settings: `deploy/server.env` (git-ignored; see `deploy/server.env.example`).
- `library/` (override with `DC_LIBRARY_DIR`): `refs/NNNN-slug/ref.md` plus `source/`, `capture/`, `frames/`, `thumb.webp`; `families/*.md`; `trash/`; `index.sqlite` (derived, rebuildable).
- `browser-profile/` (override with `DC_PROFILE_DIR`): the Playwright profile captures use. No passwords are stored anywhere.
- `extension/`: the Chrome extension that saves pages, images, videos, snapshots and recordings to the server. `extension/README.md` has the install steps and the manual checklist.
- Read paths through `paths()` in `src/core/config.ts` at call time, never at import time. The port (4637) is defined once there.
- **On the Mac:** the sign-in helper's config is `~/Library/Application Support/Design Curation/signin.json` (mode 600), its own profile is `browser-profile/` beside it, and its log is `~/Library/Logs/Design Curation/signin.log`.

## Rules

- The server is always on (CasaOS restarts it). The env names are `DC_HOST`, `DC_TOKEN`, `DC_PUBLIC_URL`, `DC_LIBRARY_DIR`, `DC_PROFILE_DIR` and `DC_YTDLP`.
- **`DC_TOKEN` is required off loopback.** The server refuses to listen beyond `127.0.0.1`/`localhost`/`::1` without it. The browser uses the `dc_session` cookie, while the MCP and the sign-in helper send `Authorization: Bearer`. Media links in MCP output are signed and last 7 days. `/healthz`, `/login`, the manifest and `/icons/*` are open.
- **Analysis is written only through the MCP** (`save_analysis`, `update_ref`). The app never analyses and never calls an Anthropic API.
- `ref.md` front matter is the source of truth; the body is regenerated from it on every save.
- Fields in a ref's `locked_fields` (the user's edits) are never overwritten by analysis. `user_notes` are the user's.
- Families proposed by analysis stay `proposed` until the user accepts them. Merging and renaming happen only on the user's confirmation.
- Deleting a ref moves it to `library/trash/`. Nothing hard-deletes.
- Mark estimated values (fonts guessed from an image, Lightroom settings guessed from a JPEG) as estimated.
- No image or video generation prompts.
- **Sign-ins happen on the Mac.** The server has no screen. The helper opens the ref's site, then uploads that site's cookies to `POST /api/refs/:id/cookies`, and the capture runs again.
- Anything that changes the server (deploy, migrate, restart) needs the user's go-ahead first.

## Using the MCP

When the user says **"analyse new refs"**: `list_pending` → `get_ref_for_analysis` (paged) → `save_analysis` for each, then `update_family` where a family changed and `review_families` at the end. The same steps are in the `analyse-new-refs` MCP prompt. Media comes as signed download links, not file paths.
