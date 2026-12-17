# Design Curation

A self-hosted library of design references for people who work with [Claude Code](https://claude.com/claude-code).

You save references (websites, app screens, photos, videos, graphics, motion pieces) in a small web app or from a Chrome extension. The server captures their media right away. Claude Code then writes a breakdown of each one (palette, type, layout, motion, tool settings, direction) through an MCP server, and files it into a style family. After that, any Claude Code project can search the library and work from a ref: "redesign the hero using ref Stillpage", "grade these photos like ref 14".

- **Six categories:** Web, App, Photography, Videography, Graphic and Motion Graphics, each with its own analysis template.
- **Plain files:** every ref is a folder with a readable `ref.md` plus its media. The SQLite index can always be rebuilt from those files.
- **Sound too:** for videos and motion graphics, the app measures the soundtrack (loudness, beat, silences, how cuts fall on the sound), recognises what plays when, and writes a transcript. Claude turns that into a Sound section.
- **From reference to your own video:** each Videography ref gets a recipe, a step-by-step guide to making a similar video, from script to export.
- **Your edits win:** fields you change in the app are locked, and later analyses never overwrite them.
- **No calls to AI services from the app:** the app captures media and stores what you give it, and its sound models run on your own machine. All analysis is done by your own Claude Code session through the MCP.
- **Nothing is hard-deleted:** deleting a ref moves it to `library/trash/`.

![The library: refs as cards, filtered by category and style family, with the "Install app" banner at the top](docs/screenshots/library.webp)

<sub>The banner at the top installs Design Curation as an app in one click. On your own computer, opening that app starts the library.</sub>

## Install it

Open [Claude Code](https://claude.com/claude-code) and say:

> install and set this up: https://github.com/NOVACOAX/design-curation

Claude installs what's missing (Node, pnpm, ffmpeg, yt-dlp), installs the library, and walks you through the few clicks it can't do for you:
- installing the app from your browser
- adding the extension to the same browser
- on a Mac without Homebrew, typing your password once

After that, Design Curation is an app on your computer. Opening it starts the library, and closing it stops the library 2 minutes later. The extension saves what you're looking at straight into the library.

On Windows this works from the Claude desktop app too. The installer notices that it's running inside the app's package and runs itself again outside it, so your browser can see what it installed.

The steps Claude follows are in [INSTALL.md](INSTALL.md), so you can also follow them by hand.

- **macOS:** supported and tested.
- **Windows 10 / 11:** supported, but **not tested yet**. If something doesn't work, please [open an issue](https://github.com/NOVACOAX/design-curation/issues). Feedback and pull requests are very welcome.
- **Linux, or an always-on home server:** use Docker. See [Self-hosting on a home server](#self-hosting-on-a-home-server).

## Screenshots

**A ref after Claude analysed it.** You see the captured screenshots (desktop, tablet, mobile, full page and the scroll video), the measured palette and type, and a breakdown of layout, components, motion and responsive behaviour.

![A web ref's detail page with palette, type, layout and motion breakdown](docs/screenshots/ref-detail.webp)

**A style family.** It shows the traits its refs share, how to apply them, and every member.

![The Swiss modernist family page with traits, how to apply and members](docs/screenshots/family.webp)

**Adding a ref.** Drop files, paste an image, or give a link.

![The Add a ref dialog](docs/screenshots/add-ref.webp)

<sub>The refs in these screenshots are demo pages and posters made for this README.</sub>

## How it works

```
 Web app / Chrome extension ──▶ Server (Node 24, Hono) ──▶ library/refs/NNNN-slug/
                                   │  captures with Playwright, ffmpeg, yt-dlp
                                   │
 Claude Code ◀── MCP at /mcp ──────┘  list_pending, get_ref_for_analysis, save_analysis, search_refs, …
```

The server runs in one of two ways:
- **On your own computer**, the default from [Install it](#install-it): loopback only, no auth. It runs only while the app is open.
- **On an always-on home server** in Docker, with token auth. The repo has a deploy script for a [CasaOS](https://casaos.io) host, but the compose file works with plain `docker compose` too.

## Requirements

- Node 24 or later (it runs the TypeScript directly, so there is no backend build) and pnpm
- ffmpeg, ffprobe and yt-dlp on the machine that captures (`brew install ffmpeg yt-dlp` on macOS, `winget install Gyan.FFmpeg yt-dlp.yt-dlp` on Windows). The Docker image ships with them
- About 250 MB for the sound models, which download when the first video is captured. They run on your machine, and no audio leaves it. Expect roughly half the video's length in extra capture time on an older home server
- Chrome, Edge or Brave, to install the app
- Claude Code, to analyse and search refs

[INSTALL.md](INSTALL.md) installs all of these.

## Manual setup (developers)

If you'd rather skip the guided install:

```bash
pnpm install && pnpm run install-local
```

`install-local` does everything the guided install does once the tools are in place:
- checks for ffmpeg, ffprobe and yt-dlp
- installs Playwright's Chromium and creates `library/`
- builds the web app
- installs the **Design Curation Starter** (a `design-curation-start://` link handler that starts the server) and the sign-in helper
- registers the stdio MCP server with Claude Code at user scope (with the `claude` command, or in `~/.claude.json` when there isn't one, as in the Claude desktop app)
- builds the Chrome extension into `extension/dist/`
- starts the server and opens the app in your browser

Then load `extension/dist/` at `chrome://extensions` (Developer mode → **Load unpacked**), and click **Save** in the settings page it opens. The address is already filled in, and the library on your computer needs no token.

`pnpm run install-local --check` reports what's in place, and `--remove` undoes it all except your library.

**How opening the app starts the library:** the app's service worker keeps the interface cached. When the app opens and finds no server, it follows a `design-curation-start://` link, and the starter runs `scripts/start.ts`. That script starts the server with `DC_AUTO_STOP=1`, so it stops once no window has been open and nothing has been capturing for 2 minutes. The local MCP server starts the library the same way whenever Claude calls one of its tools.

For development, `pnpm run server` runs the server in the foreground until you stop it, on http://127.0.0.1:4637 with auth off. `pnpm run dev:web` runs Vite on 4638 against it.

## Daily use

1. **Add refs** with **Add ref** in the header: drop files (jpg, png, webp, gif, heic, mp4, mov, webm), paste an image or link, or type links, one per line. You pick the category. It's pre-selected where the source makes it obvious: YouTube is Videography, a website is Web.
   - **Several pages or files in one ref.** When you add more than one, **Keep together as one ref** is on: they become one ref, analysed as one design (the pages of a website, say). Turn it off to get one ref each. On a ref's page, **Add more** adds further pages, images or videos to it. Each item is captured on its own and shows in a strip above the media, where you can also remove one.
2. **Analyse them.** In any Claude Code session, say **"analyse new refs"**. Claude reads each new ref, writes its breakdown and files it into a style family. The app updates while it works. New families stay *proposed* (◇) until you accept, rename or merge them on the family page.
3. **Use them.** In any project, ask Claude for a ref by number, name or family. **Copy brief** on a ref's page copies the same markdown brief Claude gets. Motion Graphics refs also have **Style guide**, a brief shaped as a style guide for a motion project.

The **Queue** page lists refs that are still capturing, are waiting for analysis, need a sign-in, or failed.

### What gets captured

- **Websites:** desktop and mobile screenshots, a full-page screenshot, a scroll recording as long as the page needs, the fonts and colours in use, and the page text.
- **YouTube, Vimeo, X and Instagram videos:** the video (up to 1080p) and frames from it.
- **Instagram, Pinterest, Dribbble and Behance posts:** the post's images.
- **whatships.com videos:** the video and the original X post.
- **Long videos** (over 90 s): the import form asks which part you like, and the detailed frames cover that part.

Importing the same link or file twice asks whether to open the existing ref or add it anyway.

### Changing a ref

On a ref's page you can edit its title, category, tags, family and notes. Claude's next analysis keeps whatever you changed. To correct a breakdown ("in ref 12 the accent is actually #D16D59"), ask Claude. **Re-analyse** sends a ref back to the queue and keeps the old breakdown until the new one is saved.

### Recipes

A ref can also hold a **recipe**: a full written guide to rebuilding it, plus the code where there is some. The guide sits in `recipe/guide.md` inside the ref's folder and the code in `recipe/code/` and `recipe/code.zip`. On the ref's page it shows as a **Recipe** section with jump links, the code files and **Download .zip**; **Copy recipe** copies the guide. The code is always shown as plain text and never runs in the app.

Claude gets the whole guide and a link to the code from `get_ref`, and `search_refs` with `recipe: true` lists only refs that have one. To give a ref a recipe, ask Claude to write one (it saves it with `save_recipe`).

To add many refs that come with recipes at once, prepare a folder of bundles and run `pnpm run import-recipes <folder>`. Each bundle is `refs/<name>/` with `meta.json`, `guide.md`, `clip.mp4`, an optional `code.zip` and `analysis.json`, and the folder has a `families.json` listing their families. `--check` validates every bundle and sends nothing; `--only <key>` imports one; `--server <url>` picks another library (it asks for the token, or reads `DC_TOKEN`). The import goes through the server's API and MCP, skips refs it has already added, and finishes any that a previous run left half-made. Keep prepared material in `imports/`, which git, deploys and the image all leave out.

## Self-hosting on a home server

The server refuses to listen beyond loopback unless `DC_TOKEN` is set. Browsers sign in once with the token and keep a session cookie. The MCP, the extension and the sign-in helper send it as `Authorization: Bearer`.

You need on your computer: Node 24, pnpm, rsync, and SSH access to the server without a password. On the server you need Docker, with your user in the `docker` group. CasaOS is optional. The image is built on the server, so your computer doesn't need Docker.

1. Say where the server is:

   ```bash
   cp deploy/server.env.example deploy/server.env
   ```

   Set the SSH host, the LAN and public addresses, and the data folder. `deploy/server.env` is git-ignored. The compose template, `deploy/casaos/docker-compose.yml`, mounts `/DATA/AppData/design-curation` (the CasaOS convention). If you pick another data folder, change the volume there too.

2. Deploy:

   ```bash
   pnpm run deploy
   ```

   This copies the repo to `<DC_REMOTE_DIR>/src/` and builds the image there. The image includes ffmpeg, yt-dlp, heif-convert and Chromium, so the first build takes a while. The first time, it also makes a token, writes the compose file (mode 600) and prints the token once. Save it in your password manager. On CasaOS it installs the app with `casaos-cli`, or tells you how to import the file. Without CasaOS, run `docker compose up -d` on the server with the written compose file.

   Later deploys rebuild the image and recreate the container in place.

3. Optional: move an existing local library to the server. Stop the container first, then run:

   ```bash
   pnpm run migrate-library
   ```

   It refuses to run while the container is up, and it checks that both sides have the same number of refs.

4. Register the MCP on each machine where you use Claude Code:

   ```bash
   pnpm run register-mcp
   ```

   It asks for the token and registers `design-curation` at user scope, using `DC_PUBLIC_URL` from the environment or `deploy/server.env`. Check it with `claude mcp list`. `pnpm run uninstall-mcp` removes it and never touches your library.

To change the token, edit `DC_TOKEN` in the server's compose file and restart the container. Then sign in again in the browser, and run `pnpm run register-mcp` and `pnpm run signin-helper -- --set-token` again.

### Environment variables

| Variable | What it does |
|---|---|
| `DC_HOST` | Address to listen on (default `127.0.0.1`) |
| `DC_TOKEN` | Required whenever the server listens beyond loopback |
| `DC_PUBLIC_URL` | The address clients use, for signed media links in MCP output |
| `DC_LIBRARY_DIR` | Where the library lives (default `./library`) |
| `DC_PROFILE_DIR` | The Playwright profile captures use (default `./browser-profile`) |
| `DC_YTDLP` | Path to yt-dlp |
| `DC_MODELS_DIR` | Where the sound models are kept (default `models/`; `/data/models` in the Docker image) |
| `DC_SOUND_LISTEN` | `off` skips the sound models: loudness, beat and silences are still measured, but there's no transcript or list of what plays |
| `DC_AUTO_STOP` | `1` stops the server once no window has been open and nothing has been capturing for 2 minutes (`pnpm run start` and the starter set it) |

## Sign-ins

Some sites (Instagram, Pinterest and others) only show posts to signed-in visitors. Those refs show **Sign-in needed**. Click **Sign in** on the ref, log in to the site in the window that opens, then close it. The sign-in helper sends that site's cookies to the library, and the capture runs again. Design Curation never sees or stores your passwords.

The local install sets the helper up for you. For a home server, which has no screen, install it on your Mac and point it at the server:

```bash
pnpm run install-signin-helper
```

This installs **Design Curation Sign-In** in `/Applications` and asks for the server address and the token. `pnpm run install-signin-helper -- --remove` uninstalls it.

If a capture still fails, the ref is kept with its link. Drop a screenshot or the file onto it, or click **Retry capture**.

## Chrome extension

The extension in `extension/` saves pages, links, images, videos, snapshots of an area, and recordings of an area straight to the library. `pnpm run install-local` builds it; otherwise run `pnpm run build:extension`. Load `extension/dist/` unpacked at `chrome://extensions`.
- **For the library on your computer**, keep the address the settings page shows (`http://127.0.0.1:4637`) and leave the token empty. Open the app before you save, since the library only runs while the app is open (and for 2 minutes after).
- **For a home server**, enter its address and its token.

[extension/README.md](extension/README.md) has the setup and a manual test checklist.

## Commands

| Command | What it does |
|---|---|
| `pnpm run install-local` | Installs the library on this computer (macOS; Windows untested): app build, starter, sign-in helper, MCP, extension build. `--check` reports, `--remove` undoes |
| `pnpm run start` | Starts the server if it isn't running, with auto-stop on. `--open` also opens the app |
| `pnpm run server` | Builds `web/` and serves the app and API on http://127.0.0.1:4637 until stopped |
| `pnpm run dev:web` | Vite dev server on 4638, proxying the API to 4637 |
| `pnpm run mcp` | Runs the stdio MCP server directly (it starts the local server when a tool needs it) |
| `pnpm run build:extension` | Builds the Chrome extension to `extension/dist/` |
| `pnpm test` | Unit and web tests (vitest) |
| `pnpm run test:smoke` | Real captures against live sites, and the extension end to end in headless Chromium (needs the network, slow) |
| `pnpm run reindex` | Rebuilds `library/index.sqlite` from the `ref.md` files |
| `pnpm run deploy` | Builds and (re)installs the app on the server in `deploy/server.env` |
| `pnpm run migrate-library` | Copies the local `library/` to the server |
| `pnpm run register-mcp` | Registers the server's MCP with Claude Code |
| `pnpm run uninstall-mcp` | Removes the MCP registration |
| `pnpm run import-recipes <folder>` | Adds prepared refs that carry recipes to a library. `--check` validates without sending |

## Project layout

- `src/server/`: the HTTP app and API (Hono)
- `src/mcp/`: the MCP server (stdio for local use, HTTP at `/mcp` on the server)
- `src/capture/`: capture strategies (Playwright, ffmpeg, yt-dlp)
- `src/core/`: refs, families, the index, and the analysis guide and templates in `src/core/guide/`
- `web/`: the React web app
- `extension/`: the Chrome extension
- `scripts/`: setup, deploy, migration, MCP registration and the sign-in helper
- `deploy/`: the compose template and the example server settings
- `tests/`: vitest suites (node, web, smoke)

## Contributing

Issues and pull requests are welcome. **Windows testers are especially wanted:** the Windows install path (`scripts/platform.ts`, `scripts/starter.ts`, the registry and VBScript handlers) hasn't been run on a real Windows machine yet. Reports from trying [INSTALL.md](INSTALL.md) there help a lot, even when everything works.

Before you open a PR, run `pnpm test` and `npx tsc -p .`. The code style:

- Node 24 strips the types at runtime, so imports use explicit `.ts` extensions, and the code avoids enums, namespaces and parameter properties.
- Read paths through `paths()` in `src/core/config.ts` at call time, never at import time.
- Analysis is written only through the MCP. The app itself never calls a model.

[CLAUDE.md](CLAUDE.md) has the rules Claude Code follows in this repo.

## License

[MIT](LICENSE)
