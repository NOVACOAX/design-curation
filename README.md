# Design Curation

A private library of design references, sorted into six categories: Web, App, Photography, Videography, Graphic and Motion Graphics. You add refs in a small web app. It saves the media straight away, and Claude Code writes the breakdowns: palette, type, layout, motion, tool settings and direction for web/app. Any Claude Code project can then search the library and work from a ref ("redesign the hero using ref Stillpage", "grade these photos like ref 14").

It runs as an always-on app on the home server (`my-server`, under CasaOS). Everything stays there as plain files in `/DATA/AppData/design-curation/library/`. `cat library/refs/0012-*/ref.md` is a readable brief even without the app.

- At home: http://design.home (Pi-hole's local DNS plus Nginx Proxy Manager, like the other `.home` apps)
- On the LAN by address: http://192.168.1.50:4637
- Anywhere, over Tailscale: http://my-server.example-tailnet.ts.net:4637

The first visit asks for the token. Your browser then keeps a session cookie for a year, separately for each address.

## Installing on the server

You need, on the Mac: Node 24, pnpm, rsync and SSH access to the server (`ssh my-server` works without a password). On the server: Docker and CasaOS, and your user in the `docker` group. The image is built on the server, so the Mac doesn't need Docker.

1. Install the dependencies and say where the server is:

   ```bash
   pnpm install
   ```

   ```bash
   cp deploy/server.env.example deploy/server.env
   ```

   The example already has the server's SSH host, addresses and data folder. Edit it if any of them change.

2. Deploy:

   ```bash
   pnpm run deploy
   ```

   This copies the repo to `/DATA/AppData/design-curation/src/` and builds the image there. That includes ffmpeg, yt-dlp, heif-convert and Chromium, so the first build takes a while. The first time, it also:
   - makes a token
   - writes the CasaOS compose file
   - asks you to import that file in CasaOS (App Store → Custom Install → Import)
   - prints the token once. **Save it in your password manager.**

   Later deploys rebuild the image and recreate the container in place, keeping any settings you changed in CasaOS.

3. Move an existing library from the Mac (once). Stop the container, copy, start it again:

   ```bash
   ssh my-server docker stop design-curation
   ```

   ```bash
   pnpm run migrate-library
   ```

   ```bash
   ssh my-server docker start design-curation
   ```

   `migrate-library` refuses to run while the container is up, and checks that both sides have the same number of refs.

4. Register the MCP with Claude Code on the Mac (next section), and install the sign-in helper (see Sign-ins).

To change the token: edit `DC_TOKEN` in CasaOS and restart the app. Then sign in again in the browser, run `pnpm run register-mcp` again, and run `pnpm run signin-helper -- --set-token`.

## Registering the MCP (on any machine)

Claude Code reaches the library over HTTP. On each machine where you want it (with Claude Code installed and this repo checked out), run:

```bash
pnpm run register-mcp
```

It asks for the token and registers `design-curation` for all your projects. The address is `DC_PUBLIC_URL` (from the environment or `deploy/server.env`), else the Tailscale address. Check it with `claude mcp list`. `pnpm run uninstall-mcp` removes it.

## Daily use

1. **Open the app** at one of the addresses above. Chrome only installs web apps from https or localhost, so for a window of its own use Chrome's menu → **Cast, save and share → Create shortcut…** with **Open as window** ticked.
2. **Add refs** with **Add ref** in the header.
3. **Analyse them.** In any Claude Code session, say **"analyse new refs"**. Claude reads each new ref, writes its breakdown and files it into a style family. The app updates while it works. New families show as *proposed* (◇) until you accept, rename or merge them on the family page.
4. **Use them.** In any project, ask Claude for a ref by number, name or family. **Copy brief** on a ref's page copies the same markdown brief Claude gets. Motion Graphics refs also have **Style guide**, which is shaped for the HyperFrames `docs/style_guide.md` in `../Motion Graphics`. Over plain http some browsers won't copy; the brief then opens in a box, selected, for ⌘C.

The **Queue** page lists refs that are still capturing, waiting for analysis, need a sign-in, or failed.

## Importing

Add ref takes:

- files dropped onto the window: images (jpg, png, webp, gif, heic) and videos (mp4, mov, webm)
- a pasted image or link
- a link typed into the URL field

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

Some sites (Instagram, Pinterest and others) show posts only to signed-in visitors. Those refs show **Sign-in needed**. The server has no screen, so the sign-in happens on the Mac.

Once, on the Mac:

```bash
pnpm run install-signin-helper
```

This installs **Design Curation Sign-In** in `/Applications` and asks for the server address (Enter keeps the Tailscale one) and the token.

Then click **Sign in on your Mac** on the ref. A browser window opens at the post. Sign in yourself, then close the window. The helper sends that site's cookies to the server, a notification says so, and the capture runs again. Design Curation never sees or stores your passwords. The helper's log is `~/Library/Logs/Design Curation/signin.log`.

If a capture still fails (a deleted post, a site that keeps its login outside cookies, a site that can't be read), the ref is kept with its link. Drop a screenshot or the file onto it, or click **Retry capture**.

## Maintenance

| Command | When |
|---|---|
| `pnpm run deploy` | After changing the code, or to pick up a newer yt-dlp. Rebuilds the image on the server and recreates the container |
| `pnpm run register-mcp` | On a new machine, or after changing the token |
| `pnpm run signin-helper -- --set-token` | After changing the token or the server address |
| `pnpm run reindex` | You edited `ref.md` files by hand and search looks out of date. The server also reindexes when it starts |
| `pnpm run uninstall-mcp` | Remove the MCP server from Claude Code. Your library is untouched |
| `pnpm test` | Run the tests |
| `pnpm run test:smoke` | Try real captures (needs the network). On the server: `ssh my-server docker exec -e DC_PROFILE_DIR=/tmp/smoke-profile design-curation node node_modules/vitest/vitest.mjs run --project smoke --configLoader runner` |

Server logs: `ssh my-server docker logs design-curation`.

## Local development

`pnpm install && pnpm run setup` checks ffmpeg, ffprobe and yt-dlp (`brew install ffmpeg yt-dlp`), installs Playwright's Chromium, creates `library/` and builds the app. `pnpm run server` then serves it on http://127.0.0.1:4637 with auth off (loopback, no token). `pnpm run dev:web` runs Vite on 4638 against it.
