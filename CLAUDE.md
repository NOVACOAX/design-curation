# Design Curation

A self-hosted library of design references in six categories (Web, App, Photography, Videography, Graphic, Motion Graphics). It runs locally on loopback, or as an always-on Docker app on a home server (the deploy script targets CasaOS). The user imports refs in the web app or the Chrome extension, the server captures their media, and Claude Code analyses them through the `design-curation` MCP at `/mcp`. Any Claude Code project on a machine where the MCP is registered can then search and read the refs.

- **Asked to install or set this project up** ("install and set this up: <link>")? Follow [INSTALL.md](INSTALL.md) step by step. It's written for you, for people who may not be technical.
- Design notes, if present, live in `docs/superpowers/` (git-ignored, not published). Read them before changing behaviour.
- Analysis rules: `src/core/guide/analysis-guide.md`, plus a template per category in `src/core/guide/templates/`.

## Commands

| Command | What it does |
|---|---|
| `pnpm run deploy` | Copies this repo to the server, builds the image there, and installs the app (first time, through CasaOS) or recreates the container on the new image. Reads `deploy/server.env` |
| `pnpm run migrate-library` | Copies the Mac's `library/` to the server and checks the ref counts match. Stop the container first |
| `pnpm run register-mcp` | Registers the server's MCP (`<public URL>/mcp`, Bearer token) with Claude Code at user scope |
| `pnpm run install-signin-helper` | Installs `/Applications/Design Curation Sign-In.app`, which handles the app's "Sign in on your Mac" links. `--remove` undoes it |
| `pnpm run signin-helper -- --set-token` | Sets the server address and token the sign-in helper uses |
| `pnpm run install-local` | Installs on this computer (macOS; Windows is untested): setup, the Design Curation Starter (`design-curation-start://` → starts the server), the sign-in helper set to the local server, the stdio MCP at user scope (in `~/.claude.json` when there's no `claude` command), the extension build, then starts the server and opens the app. `--check` reports, `--remove` undoes (never the library), `--no-open` skips the browser. On Windows inside an MSIX package (the Claude desktop app) it reruns itself outside the package through `explorer.exe` |
| `pnpm run start` | Starts the server detached with `DC_AUTO_STOP=1` if it isn't running. `--open` also opens the app |
| `pnpm install && pnpm run setup` | Local dev setup: checks ffmpeg/ffprobe/yt-dlp, installs Playwright Chromium, creates `library/`, builds the app |
| `pnpm run server` | Builds `web/` and serves the app and API on http://127.0.0.1:4637 (auth off on loopback). Runs until stopped |
| `pnpm run dev:web` | Vite dev server on 4638, proxying the API to 4637 |
| `pnpm run build:extension` | Builds the Chrome extension to `extension/dist/`; load it unpacked at `chrome://extensions` |
| `pnpm test` | Unit and web tests (vitest) |
| `pnpm run test:smoke` | Smoke tests: capture against real sites (network, slow), and the Chrome extension end to end in headless Chromium against a local server |
| `pnpm run reindex` | Rebuilds `library/index.sqlite` from the `ref.md` files |
| `pnpm run mcp` | Runs the stdio MCP server directly. Before each tool call it makes sure the local server is up, since media links point at it |
| `pnpm run uninstall-mcp` | Removes the MCP registration. Never touches `library/` |
| `pnpm run import-recipes <folder>` | Adds prepared bundles (refs with recipes) through a server's API and MCP. `--check` validates and sends nothing, `--only <key>`, `--server <url>` (token from `DC_TOKEN` or a prompt off loopback). Skips keys already imported and finishes half-made refs |

Node 24 runs the TypeScript directly (type stripping), so there is no backend build. Use explicit `.ts` import extensions, and no enums, namespaces or parameter properties.

## Where things live

- **On the server:** `DC_REMOTE_DIR` from `deploy/server.env` (the compose template mounts `/DATA/AppData/design-curation/`), mounted at `/data` in the container: `library/`, `browser-profile/`, `src/` (the rsync'd repo the image is built from) and `docker-compose.yml` (mode 600, holds the token). The SSH host and the server's LAN and public addresses are in `deploy/server.env`.
- **Image:** `Dockerfile`, built on the server as `design-curation:local`; container `design-curation`. CasaOS compose template: `deploy/casaos/docker-compose.yml`. Deploy settings: `deploy/server.env` (git-ignored; see `deploy/server.env.example`).
- `library/` (override with `DC_LIBRARY_DIR`): `refs/NNNN-slug/ref.md` plus `source/`, `capture/`, `frames/`, `thumb.webp`; `families/*.md`; `trash/`; `index.sqlite` (derived, rebuildable).
- **A ref can hold several items** (pages of one site, more images or videos). The first is `source` and `capture` in the front matter, with its files at the ref folder's top; each further one is in `items` (`n` from 2) with its own `source`, `capture`, `title` and `note`, and its files in `items/<n>/`, laid out the same way. Each item is captured on its own. `fm.capture` is the first item's; `overallCapture()` in `src/core/captureState.ts` sums them up. A removed item's folder goes to `trash/`. Change a ref with `updateRef()` (or the functions built on it), which serialises writes per ref so a capture can't drop an item being added.
- **A ref can hold a recipe:** `fm.recipe` (`made_with`, `key`, `credit`, `licence`, `upstream`, `updated`) plus a `recipe/` folder with `guide.md` (at most 45,000 characters), `code/` and `code.zip`. Read and write it only through `src/core/recipes.ts`; a new recipe is built in a staging folder and swapped in, and the old one goes to `trash/`. Everything under `recipe/` is served as plain text (`nosniff`, `CSP: sandbox`) except code images and the zip, so a demo's HTML never runs in the app.
- **Sound of a video** (Videography and Motion Graphics): `sound/` beside `frames/`, with `sound.json` (type `SoundReport` in `src/core/sound.ts`: loudness, silences, hits, tempo, cut sync, what plays when, transcript) and `map.jpg`. Capture writes it after the frames, in a child process (`src/capture/soundWorker.ts`) with its own time limit; a failure never fails the capture. Refs without one are measured when opened for analysis (`src/capture/measure.ts`). The maths is in `soundMath.ts`, the models (Whisper base and an AudioSet tagger, run locally through the optional `@huggingface/transformers`) in `listen.ts`.
- `models/` (git-ignored; override with `DC_MODELS_DIR`, `/data/models` in the image): the listening models, about 250 MB, downloaded on first use.
- `frames/frames.json` also holds `cuts` (every cut over the whole runtime) and, for videos over 90 seconds, `overview` sheets covering all of it.
- `imports/` (git-ignored, left out of deploys and the image): third-party material prepared for `import-recipes`. Never commit it.
- `browser-profile/` (override with `DC_PROFILE_DIR`): the Playwright profile captures use. No passwords are stored anywhere.
- `extension/`: the Chrome extension that saves pages, images, videos, snapshots and recordings to the server. `extension/README.md` has the install steps and the manual checklist.
- Read paths through `paths()` in `src/core/config.ts` at call time, never at import time. The port (4637) is defined once there.
- **On the user's computer** (`appDirs()` in `scripts/platform.ts`): macOS `~/Library/Application Support/Design Curation/` and `~/Library/Logs/Design Curation/`; Windows `%APPDATA%\Design Curation\` and `%LOCALAPPDATA%\Design Curation\Logs\`. The support folder holds the starter, the sign-in helper's `signin.json` (mode 600; no token needed for a loopback server) and its own `browser-profile/`. Logs: `server.log`, `starter.log`, `signin.log`.
- Link handlers: macOS uses AppleScript applets (links arrive as Apple Events); Windows uses `HKCU\Software\Classes\<scheme>` plus a hidden VBScript that only passes plain links.

## Rules

- On a server, the container restarts unless stopped. Locally the server runs on demand: with `DC_AUTO_STOP=1` it stops once no window (an `/api/events` stream) has been open and nothing has been capturing for 2 minutes. `/healthz` doesn't count as use. The env names are `DC_HOST`, `DC_TOKEN`, `DC_PUBLIC_URL`, `DC_LIBRARY_DIR`, `DC_PROFILE_DIR`, `DC_YTDLP`, `DC_MODELS_DIR`, `DC_SOUND_LISTEN` (`off` skips the listening models), `DC_AUTO_STOP` and `DC_AUTO_STOP_GRACE_MS` (tests).
- **`DC_TOKEN` is required off loopback.** The server refuses to listen beyond `127.0.0.1`/`localhost`/`::1` without it. The browser uses the `dc_session` cookie, while the MCP and the sign-in helper send `Authorization: Bearer`. Media links in MCP output are signed and last 7 days. `/healthz`, `/login`, the manifest and `/icons/*` are open.
- **Analysis is written only through the MCP** (`save_analysis`, `update_ref`). The app never analyses and never calls an Anthropic API.
- `ref.md` front matter is the source of truth; the body is regenerated from it on every save.
- Fields in a ref's `locked_fields` (the user's edits) are never overwritten by analysis. `user_notes` are the user's.
- Families proposed by analysis stay `proposed` until the user accepts them. Merging and renaming happen only on the user's confirmation.
- Deleting a ref moves it to `library/trash/`. Nothing hard-deletes.
- Mark estimated values (fonts guessed from an image, Lightroom settings guessed from a JPEG) as estimated.
- A Videography analysis has a `sound` section and ends with a script-to-export recipe (`src/core/guide/video-recipe.md`), saved with `save_recipe`. Never replace an existing recipe unless the user asks.
- No image or video generation prompts.
- **Sign-ins happen in the sign-in helper on the user's computer**, never in the server (a home server has no screen). The helper opens the ref's site, then uploads that site's cookies to `POST /api/refs/:id/cookies`, and the capture runs again.
- **Windows support is untested.** Keep it working in code and tests, and say so wherever it's offered.
- Anything that changes the server (deploy, migrate, restart) needs the user's go-ahead first.

## Using the MCP

When the user says **"analyse new refs"**: `list_pending` → `get_ref_for_analysis` (paged) → `save_analysis` for each (and `save_recipe` for each Videography ref without a recipe), then `update_family` where a family changed and `review_families` at the end. The same steps are in the `analyse-new-refs` MCP prompt. `get_ref_for_analysis` may answer that a video's sound is still being measured: wait a minute and call it again. Media comes as signed download links, not file paths. With the local stdio MCP, the links point at `http://127.0.0.1:4637`, and the MCP starts that server when needed.
