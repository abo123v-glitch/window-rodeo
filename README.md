# Window Rodeo

Lasso your Mac windows. See every open window at once, select many, then close, group, minimize or tile them in one move.

The app itself is called **WindowSweep**. It lives in the menu bar (▦).

## What it does

- Opens over every screen with **⌃⌘W**, the ▦ menu, or a four-finger swipe up.
- Shows each window as a live thumbnail, per screen.
- **Drag** to select many windows, **⌫** to close them. **⌥ click** or a two-finger sideways swipe closes one.
- **Groups**: save a selection under a name and bring those windows back together later.
- **Views**: Grid, Floating (everything on one screen, no scrolling), 3D deck, List.
- **Sort**: by app, recently used, newest, name.
- Type to find a window, Enter to jump to it.
- Settings panel: background darkness and blur, hover zoom, tile size, shortcut, gesture, screens.

## Requirements

- Apple silicon Mac.
- Two permissions: **Accessibility** (to list and close windows) and **Screen Recording** (for thumbnails).
- Built and used on a single Mac so far. It relies on a few private macOS calls (window ids, window capture, blur, raw trackpad touches), so a macOS update can break parts of it.

## Build

```sh
npm install
npm run build   # compiles the Swift helper, packages the app, installs it in ~/Applications
```

`npm start` runs it without packaging.

The build signs with a local certificate if one exists at
`~/Library/Application Support/WindowSweepSigning/ws.keychain-db`, so macOS keeps the app's
permissions across rebuilds. Without it the build falls back to an ad-hoc signature and the
permissions have to be granted again after each rebuild.

## Layout

- `native/winctl.swift` — helper that talks to macOS: list, close, raise, minimize, move, thumbnails, trackpad gesture.
- `src/main.js` — Electron main process: overlay windows, hotkey, settings, groups.
- `src/ui/` — the overlay itself.
- `scripts/build.js` — packaging, signing, install.

## Trackpad gesture

The four-finger swipe up also belongs to Mission Control. To use it here, set Mission Control to Off in
System Settings > Trackpad > More Gestures.
