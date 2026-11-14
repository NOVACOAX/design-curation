# Design Curation

A private library of design references on your Mac, sorted into six categories: Web, App, Photography, Videography, Graphic and Motion Graphics. You add refs in a small app. It saves the media straight away, and Claude Code writes the breakdowns: palette, type, layout, motion, tool settings and direction for web/app. Any Claude Code project can then search the library and work from a ref ("redesign the hero using ref Stillpage", "grade these photos like ref 14").

Everything stays on this Mac as plain files in `library/`. `cat library/refs/0012-*/ref.md` is a readable brief even without the app.

## Setup

You need macOS, Node 24, pnpm, Claude Code, and these tools: `brew install ffmpeg yt-dlp` (`sips` comes with macOS).

```bash
pnpm install
```

```bash
pnpm run setup
```

Setup checks the tools and says what to install if any are missing. It then installs the capture browser (Playwright Chromium), creates `library/`, builds the app and registers the `design-curation` MCP server with Claude Code for all your projects. Running it again is safe: it replaces the registration and leaves your refs alone.

Then install the app:

1. Start the server: `pnpm run server`
2. Open http://127.0.0.1:4637 in Chrome.
3. Click **Install** in the address bar. The app gets its own window and Dock icon.
4. Stop the server (Ctrl-C) and install the launcher:

   ```bash
   pnpm run install-launcher
   ```

   This puts **Design Curation** in `/Applications`. Opening it (from Spotlight, Launchpad or Finder) starts the server if it isn't running, then opens the app window. Chrome's own copy of the app is moved out of Spotlight's way, so searching shows only this one. The launcher has no Dock icon of its own; the app window keeps Chrome's.

   Run it again after moving this folder or changing Node versions. `pnpm run install-launcher --remove` takes the launcher away (to the Trash) and puts Chrome's app back.

## Daily use

1. **Open Design Curation** from Spotlight. It starts the server if needed. Two minutes after you close the last app window, the server stops itself, unless a capture or a sign-in window is still running. Only the app window counts: a browser tab open on the library doesn't keep the server up. Claude Code's MCP doesn't need the server, so analysis works either way. To keep the server up while you work, run `pnpm run server` in a terminal instead; that one runs until you stop it. The server log is in `~/Library/Logs/Design Curation/server.log`.
2. **Add refs** with **Add ref** in the header.
3. **Analyse them.** In any Claude Code session, say **"analyse new refs"**. Claude reads each new ref, writes its breakdown and files it into a style family. The app updates while it works. New families show as *proposed* (◇) until you accept, rename or merge them on the family page.
4. **Use them.** In any project, ask Claude for a ref by number, name or family. **Copy brief** on a ref's page copies the same markdown brief Claude gets. Motion Graphics refs also have **Style guide**, which is shaped for the HyperFrames `docs/style_guide.md` in `../Motion Graphics`.

The **Queue** page lists refs that are still capturing, waiting for analysis, need a sign-in, or failed.

## Importing

Add ref takes:

- files dropped onto the window: images (jpg, png, webp, gif, heic) and videos (mp4, mov, webm)
- a pasted image or link
- a link typed into the URL field
- **Open with → Design Curation** from Finder (once the app is installed, and while the server is running: open the app first)

You pick the category. It's pre-selected where the source makes it obvious: YouTube is Videography, whatships.com is Motion Graphics, a website is Web. An optional title and note go with the ref; your notes are never overwritten.

What gets captured:

- **Websites:** desktop and mobile screenshots, a full-page screenshot, a short scroll recording, the fonts and colours in use, and the page text.
- **YouTube, Vimeo, X and Instagram videos:** the video (up to 1080p) and frames from it.
- **Instagram, Pinterest, Dribbble and Behance posts:** the post's images.
- **whatships.com videos:** the video and the original X post.
- **Long videos** (over 90 s): the import form asks which part you like; detailed frames cover that part.

Importing the same link or file twice asks whether to open the existing ref or add it anyway.

### Changing a ref

On a ref's page you can edit its title, category, tags, family and notes. Claude's next analysis keeps whatever you changed. To correct a breakdown ("in ref 12 the accent is actually #D16D59"), ask Claude. **Re-analyse** sends a ref back to the queue and keeps the old breakdown until the new one is saved. **Delete** moves the ref to `library/trash/`; nothing is deleted for good.

## Sign-ins

Some sites (Instagram, Pinterest and others) show posts only to signed-in visitors. Those refs show **Sign-in needed**. Click **Open browser to sign in**: a browser window opens, you sign in yourself, close it, and the capture runs again. The sign-in is kept in `browser-profile/` and reused next time. Design Curation never sees or stores your passwords.

If a capture still fails (a deleted post, a site that can't be read), the ref is kept with its link. Drop a screenshot or the file onto it, or click **Retry capture**.

## Moving the library

The library lives in `library/` in this folder. To keep it somewhere else, such as iCloud Drive or an external disk:

1. Stop the server.
2. Move the `library/` folder to its new place.
3. Set `DC_LIBRARY_DIR` to the new path in your shell profile, for example in `~/.zshrc`:

   ```bash
   export DC_LIBRARY_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Design Curation/library"
   ```

4. Open a new terminal and run `pnpm run setup` again, so the MCP server gets the same path.
5. Start the server.

`DC_PROFILE_DIR` moves the sign-in browser profile the same way.

## Maintenance

| Command | When |
|---|---|
| `pnpm run reindex` | You edited `ref.md` files by hand and search looks out of date. The server also reindexes when it starts |
| `pnpm run uninstall-mcp` | Remove the MCP server from Claude Code. Your library is untouched |
| `pnpm run install-launcher` | Reinstall the launcher app after moving this folder or changing Node. `--remove` uninstalls it |
| `pnpm test` | Run the tests |
| `pnpm run test:smoke` | Try real captures (needs the network) |
