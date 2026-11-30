# Installing Design Curation on this computer

**This guide is for an AI coding agent, such as Claude Code**, that a person asked to "install and set this up". The person may not be technical. Do every step you can yourself. When a step needs them (a password, a click in the browser, a Windows permission prompt), stop and explain it in plain words: one step at a time, what to click, and what they'll see. Then wait until they say it's done.

What they get:

- **Design Curation as an app** on their computer, installed from Chrome, Edge or Brave. Opening the app starts the library by itself, and the library stops 2 minutes after they close the app.
- **The library's tools in Claude Code**, in every project, through the `design-curation` MCP server.
- **A sign-in helper** for refs from sites that need a login (Instagram, Pinterest).

| Platform | Status |
|---|---|
| macOS | Supported and tested |
| Windows 10 / 11 | **New and not tested yet.** Tell the person, and if anything fails, invite them to report it at https://github.com/NOVACOAX/design-curation/issues. Feedback and pull requests are welcome |
| Linux, or an always-on home server | Not covered here. See "Self-hosting on a home server" in [README.md](README.md) |

## Rules for the agent

- **Never type or ask for the person's password.** Commands that need one (installing Homebrew, anything with `sudo`) are theirs to run. Give them the exact command and tell them what to expect.
- **Ask before you install something they didn't expect.** "Install and set this up" covers everything listed below. Anything else needs their OK first.
- **Never delete their library.** It's `library/` inside the project folder. Not even when uninstalling.
- After each manual step, check the result with `pnpm run install-local --check` before moving on.
- **Every step can be repeated safely.** If something fails half-way, fix the cause and run the same command again.

## macOS

### 1. Homebrew

Check for it:

```bash
brew --version
```

If the command isn't found, Homebrew needs to be installed. **This is a manual step**: the installer asks for the Mac's password, which you must not handle. Tell the person:

> Open the **Terminal** app (press ⌘ Space, type "Terminal", press Return). Paste this line, then press Return:
>
> `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"`
>
> When it asks for your password, type your Mac login password and press Return. Nothing appears while you type; that's normal. If it asks you to press Return to continue, press Return. It can take several minutes. When it finishes, tell me.

The installer may also install Apple's Command Line Tools, which shows its own dialog. Tell them to click **Install** if it does.

Afterwards, put Homebrew on the PATH in your own shell. On Apple silicon it lives in `/opt/homebrew`, on Intel Macs in `/usr/local`:

```bash
eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
```

If Homebrew's output says to add a `brew shellenv` line to `~/.zprofile`, do that for them, so new Terminal windows find it too.

### 2. Tools

Install whatever is missing. Re-running this is harmless:

```bash
brew install node pnpm ffmpeg yt-dlp git
```

Then check that `node --version` is **v24 or later**. If an older Node comes first on the PATH (from nvm, say), use Homebrew's: run `brew link --overwrite node`, or put `$(brew --prefix)/bin` first on the PATH.

### 3. A browser that can install apps

Chrome, Edge or Brave works. Check:

```bash
ls -d "/Applications/Google Chrome.app" "/Applications/Microsoft Edge.app" "/Applications/Brave Browser.app" 2>/dev/null
```

If none is there, install Chrome:

```bash
brew install --cask google-chrome
```

### 4. Get the project and install it

If the person didn't name a folder, use `~/design-curation`:

```bash
git clone https://github.com/NOVACOAX/design-curation.git ~/design-curation
```

If the folder already exists, update it instead: `git -C ~/design-curation pull`. Then install:

```bash
cd ~/design-curation && pnpm install && pnpm run install-local
```

`install-local` does the following:
1. checks ffmpeg and yt-dlp
2. installs the browser it captures with (Playwright Chromium)
3. creates the library and builds the app
4. installs the **Design Curation Starter** (it starts the library when the app opens) and the **Design Curation Sign-In** helper
5. registers the MCP server with Claude Code
6. starts the library and opens it in the browser

It ends with a "What you need to do now" list. Go on to "Finish with the person" below.

## Windows (not tested yet)

Claude Code on Windows runs commands in Git Bash, which comes with Git for Windows.

### 1. Tools, with winget

`winget` comes with Windows 10 and 11. Check it with `winget --version`. If it's missing, ask the person to install **App Installer** from the Microsoft Store.

The `--accept-…-agreements` flags accept each package's license on the person's behalf. Tell them that's what happens before you run this:

```bash
for id in OpenJS.NodeJS.LTS pnpm.pnpm Gyan.FFmpeg yt-dlp.yt-dlp Git.Git; do winget install --id "$id" -e --accept-source-agreements --accept-package-agreements; done
```

Node's installer may show a Windows permission prompt ("Do you want to allow this app to make changes?"). Tell the person to click **Yes**. Node must be **v24 or later**.

**New programs aren't on the PATH of the running session.** If `node`, `pnpm`, `ffmpeg` or `yt-dlp` isn't found after installing, ask the person to quit Claude Code, open it again, and say "continue installing Design Curation". Then pick up where you left off.

### 2. A browser

Microsoft Edge comes with Windows and can install apps, so nothing is needed. If the person prefers Chrome: `winget install --id Google.Chrome -e`.

### 3. Get the project and install it

```bash
git clone https://github.com/NOVACOAX/design-curation.git ~/design-curation
```

```bash
cd ~/design-curation && pnpm install && pnpm run install-local
```

It does the same as on macOS. The starter and sign-in helper are registered for the current user only (no administrator rights needed), and they run without a console window.

## Finish with the person

Relay the "What you need to do now" list that `install-local` printed, one step at a time:

1. **Install the app.** In the browser window that opened, click the install icon at the right end of the address bar (a screen with a small arrow), then **Install**. If they can't see it:
   - Chrome: ⋮ menu → **Cast, save and share** → **Install page as app**
   - Edge: … menu → **Apps** → **Install this site as an app**

   The app opens in its own window, and they can keep it in the Dock (macOS) or pin it to the taskbar (Windows).

2. **Open it from now on** from Launchpad, Spotlight, the Dock or the Start menu. The first time the library isn't already running, the browser asks whether to open **Design Curation Starter**. They should tick **Always allow** and click **Open**. A few seconds later the library appears.

3. **Restart Claude Code** so it loads the library's tools. After that, in any project, they can add refs in the app and then say **"analyse new refs"** to Claude.

When they say the app is installed, confirm:

```bash
pnpm run install-local --check
```

Every line should be ✓. "Server running now" may show ✗ once the library has stopped itself; that's fine.

If a ref shows **Sign-in needed**, they click **Sign in** on it, log in to the site in the window that opens, and close it. The capture then runs again by itself.

## Updating

```bash
cd ~/design-curation && git pull && pnpm install && pnpm run install-local --no-open
```

## If something goes wrong

| What the person sees | What to do |
|---|---|
| "Starting your library…" that never finishes, or nothing happens on **Start library** | Run `pnpm run install-local --check`. If the starter shows ✗, run `pnpm run install-local --no-open`. Read the logs (below). To start it by hand: `pnpm run start --open` |
| The browser never asked to open Design Curation Starter | They may have clicked "Cancel" or left "Always allow" unticked earlier. Have them click **Start library** on that page and choose **Open** |
| "Port 4637 is in use" in the server log | Something else uses the port. Find it with `lsof -i :4637` (macOS) or `netstat -ano \| findstr 4637` (Windows) |
| The project folder was moved or renamed | Run `pnpm run install-local --no-open` again from the new place |
| Claude Code doesn't have the library's tools | Run `claude mcp get design-curation`. If it's missing, run `pnpm run install-local --no-open`, then restart Claude Code |

Logs:
- macOS: `~/Library/Logs/Design Curation/` (`server.log`, `starter.log`, `signin.log`)
- Windows: `%LOCALAPPDATA%\Design Curation\Logs\`

## Uninstalling

```bash
pnpm run install-local --remove
```

This removes the starter, the sign-in helper and the Claude Code registration. It never touches the library. The person removes the app itself from the browser: open it, then use its menu (⋮ or …) → **Uninstall Design Curation**. Delete the project folder only if they ask you to, and confirm first that they want their library (`library/` inside it) gone for good.
