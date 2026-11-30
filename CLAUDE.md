# Notch — project instructions for Claude

Notch is my Dynamic Island for Windows (Electron): a black pill at the
top-center of the screen that grows when something happens and opens into
tiles on hover. I also call it "BJ" or "the BJ notch"; the name users see
is **Notch** (the rename to BJ in 1.83.0 was reverted in 1.83.1). The
repo, `appId` (`com.fjbc.notch`) and data folder (`%APPDATA%\Notch`) stay
as they are, so updates and settings keep working.

The README describes what the app does for a user. This file describes how
to work on it.

## Product decisions (respect these)

- **Local first.** Nothing leaves the PC except the services listed under
  Privacy in the README. A new outside service is added to that list in the
  same commit, and only if it is free and needs no account or key. No
  analytics.
- **Planned: LocalSend-style sharing.** Sending files to other devices on
  the home network, built into Notch, to replace LocalSend. Local network
  only, the receiver accepts each transfer, no cloud relay.
- **Planned: server tile.** A tile for my ARK server "LuFri" on the NAS,
  using the same SSH route as the Server Manager app (Windows' own OpenSSH,
  a key the app creates, limited on the NAS to `ark-ctl`). Commands come
  from a fixed list; no free text into a shell.
- Tiles can be shown, hidden, resized (1–3 cells) and reordered in
  Settings. A new tile follows that pattern.
- While the League panel is open it is the only tile. League data uses only
  the local client plus OP.GG's open data and Riot's Data Dragon, never a
  Riot account key, and never reveals hidden names in champ select.

## This repo is public

Nothing about my own setup goes into the repo: no IP addresses, hostnames,
user names, passwords, keys, tokens, Azure client IDs tied to my account or
file paths from my PC. Not in code, comments, commit messages or test data.
Settings and sign-ins live on the PC (`%APPDATA%\Notch`; the Microsoft To
Do sign-in is stored encrypted). If you find such a value in the code or
history, say so at the top of your report. Rotating credentials is
something I do myself.

## Folder layout

```
notch-setup/
├── main.js            ← main process: island window, tray, settings, weather, lyrics, messages, updater
├── preload.js         ← bridge between windows and main process
├── league.js · opgg.js← League client and OP.GG data
├── todo.js            ← Microsoft To Do sync
├── taskbar.js         ← see-through taskbar (TranslucentTB)
├── nativedrag.js      ← native drag-out for the shelf (koffi)
├── helper/helper.ps1  ← hidden PowerShell helper: media, Wi-Fi/Bluetooth, volume, brightness, dark mode, peeks
├── renderer/          ← island (index.html, style.css, app.js, icons.js), settings, overlay, assistant
├── assets/            ← icons, logo, fonts/
├── .github/workflows/release.yml
└── package.json       ← version + electron-builder config
```

- A new top-level `.js` file must be added to `build.files` in
  `package.json`, otherwise the installer leaves it out.
- No `.bak`, `-v2`, `-old` or dated copies. Git history is the backup.
- Remove dead code in the same session as the change that orphaned it.
- **Ask before removing a file**, and name it in the report.
- Scratch scripts go outside the repo.

## Security rules

- Keep `contextIsolation: true` and `nodeIntegration: false` on every
  window. Renderers only reach the main process through `preload.js`.
- Arguments to `helper.ps1`, winget or any other process are built from
  fixed values or checked first; never pass raw text from a window, a
  notification or a web response into a command.
- The Assistant asks for approval per file action. Keep it that way.
- File sharing: check incoming file names for path traversal, don't open a
  port when sharing is off, and keep transfers on the local network.
- Notch runs all the time: watch CPU, memory and polling intervals.

## Design

- Font: **BDO Grotesk** (300–900) from `assets/fonts/`, loaded with
  `@font-face`. Geist Mono only where a monospace is needed. No other
  fonts and no CDN.
- Use the variables in `renderer/style.css` (`:root` and the
  `html[data-theme="white"]` / `html[data-theme="dark"]` blocks) instead of
  loose values. Both themes get every change. A missing colour gets a new
  variable in both themes.
- Current look: warm palette with accent `#FF6D29`, brown `#453027`,
  near-black `#161316`, frosted panels and capsule pills (1.81–1.82).
- Motion uses `--spring`, `--ease` and `--open`.

## Copy

UI text, reports and commit messages follow my tone of voice: factual,
concrete, short sentences, no exclamation marks, no emoji, no sales
language. The app's UI and README are in English.

## Releases and git workflow

The repo is `paramtric-design-3/Notch-setup`. GitHub is the source of
truth; there is no local copy to keep in sync.

- **A version change in `package.json` on `main` is a release.** The
  Release action builds the installer on Windows and publishes `vX.Y.Z`.
  Installed copies install it by themselves within about 10 minutes. A push
  that doesn't change the version publishes nothing.
- Start every task from the latest `main` and rebase again right before
  pushing.
- **One change per commit**, pushed straight to `main`. A user-visible
  change raises the version in the same commit: patch for a fix or small
  tweak, minor for a new feature. Commit subject: `X.Y.Z: what changed`.
  A change that doesn't touch the app (docs, this file) keeps the version.
- Stage files by name, never `git add -A`.
- Before pushing, at least run `node --check` on every changed `.js` file.
  The installer can't be built in a Linux sandbox without Wine, so say in
  the report what was and wasn't tested.
- Update the README when a tile, setting or outside service changes.
- Report the hash, the version and the files touched. A mistake is undone
  with a revert plus a new version, never with a force-push.
- Never change the Release workflow, the `appId`, the data folder or the
  `publish` block unasked: that can break updates for installed copies.
