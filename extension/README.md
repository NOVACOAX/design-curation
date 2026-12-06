# Design Curation for Chrome

Saves pages, links, images, videos, snapshots of an area and recordings of an area to a Design Curation library: the one on your computer, or one on a home server.

## Build and install

1. From the repo root, run `pnpm run build:extension`. It builds to `extension/dist/`.
   - `pnpm run dev:extension` rebuilds on every change instead.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose `extension/dist`.
4. After a rebuild, click the reload arrow on the extension's card, then reload any tab you want to use it in.
   - Reload open tabs before using the extension in them. A tab left open across an extension reload keeps the old content script, which can no longer talk to the extension, so actions in that tab fail or skip the panel until the tab is reloaded.

## Settings

Until the settings are saved, every action opens the settings page. It also opens by itself when the extension is first loaded. Open it later from the extension's card (**Details → Extension options**) or by right-clicking the toolbar button → **Options**.

- **The library on this computer** (`pnpm run install-local`): keep the address it shows, `http://127.0.0.1:4637`, leave the token empty and click **Save**. That library runs only while the app is open, so open the app before you save. Otherwise the extension says "The library isn't running".
- **A home server.** Enter its address and token.
- **Server address.** Any of the server's addresses works, for example:
  - a local DNS name: `http://design.home`
  - the LAN address: `http://192.168.1.50:4637`
  - a Tailscale address: `http://my-server.example-tailnet.ts.net:4637`
- **Token.** This is the server's `DC_TOKEN`, the same token the MCP and the sign-in helper use. The first `pnpm run deploy` printed it for your password manager. It is also in the server's compose file (mode 600), and you can read it with `ssh <server> grep DC_TOKEN <DC_REMOTE_DIR>/docker-compose.yml`.
  - The token is kept only in `chrome.storage.local` on this computer. It is never synced.

**Save** checks the connection and shows "Connected · N refs", or the error.

## Using it

- **Right-click menu:** Add page, Add link, Add image and Add video to Design Curation, plus Snapshot area… and Record area….
- **Toolbar button:** Save page, Snapshot area and Record area.
- **Keyboard shortcuts:**
  - Save this page: ⌥⇧S
  - Snapshot an area: ⌥⇧A
  - Record an area: ⌥⇧R
  - Rebind them at `chrome://extensions/shortcuts`.

In an area selection, Esc cancels. A recording stops with Stop, Esc, or at 2:00.

**Several pages in one ref.** The panel's **Save to** list offers *New ref* and the library's newest refs. Pick a ref to add the save to it as a further item; the category then comes from that ref. Saving the next page of a website within 2 hours of a save from the same site picks that ref for you, so saving page after page builds up one ref. Images, videos and posts on social sites always start on *New ref*.

## Tests

- `pnpm test` runs the unit tests (`tests/extension/`).
- `pnpm vitest run --project smoke tests/smoke/extension.test.ts` runs the end-to-end smoke test.
  - It builds the extension and loads it into headless Chromium. It saves to a local server with a temp library, never the home server.
  - It covers a page save, an image save, a snapshot at 2× device scale, a duplicate with Save anyway, a wrong token, the panel on a hostile page (a full-screen max z-index overlay, `* { all: unset !important }` and a strict CSP), and a 3 s recording.

## Manual checklist

Run this in your own Chrome on the Mac before calling a change to capture or recording done. The smoke test can't cover these: Chrome's own menus and shortcuts, real audio, a real Retina display and page zoom.

1. Record a 5 s area on a page with a CSS animation. The clip loops in the panel with no frame or Stop bar visible, and saving creates a Motion ref whose frames were extracted.
2. Record on a page with sound. The audio is heard while recording and is present in the saved file.
3. A recording stops itself at 2:00.
4. Zooming mid-recording stops it and opens the panel.
5. Closing the tab mid-recording opens `save.html` with the clip.
6. Right-click a streamed (YouTube-style `blob:`) video and choose **Record it**.
7. Right-click on `chrome://extensions` → Add page shows an error notification. If Chrome doesn't offer the menu on that page, use the toolbar's **Save page** instead.
8. At 125% zoom on a 2× display, a snapshot matches the box.
9. The real right-click menu items (page, link, image, video, Snapshot area…, Record area…) and the three keyboard shortcuts each start the right action.
10. Esc cancels an area selection started from the toolbar popup. The page must have focus.
11. Right-click an SVG image: it is saved as a PNG.
12. On a recognised site (for example a Dribbble shot with an mp4), right-click the video. The panel defaults to Save page link and offers Save this file.
13. Type a note, then trigger an image whose bytes can't be fetched (it falls back to a snapshot) or **Record it**. The note and category carry into the new panel.
14. On the settings page, each of the server's addresses shows "Connected · N refs".
15. At 125% page zoom, record an area. The clip matches the box.
16. While recording in one tab, start Record area in another. The recording tab comes to the front with "Already recording in another tab."
17. Do one save, wait 6+ minutes without touching the extension, then record 5 s of a silent animated page: the clip plays smoothly (not a frozen frame).
18. Save a website's home page, then open another page on that site and press ⌥⇧S: **Save to** shows the first ref. Save: the panel says "Added to #N", and the ref's page in the app shows both pages in its item strip.
