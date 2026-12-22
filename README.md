<a id="top"></a>

<p align="center">
  <img src="docs/icon.png" width="200" alt="WindowSweep icon: a drag-select box catching two windows">
</p>

<h1 align="center">WindowSweep</h1>

<p align="center">
  <img src="https://img.shields.io/badge/macOS-000000?style=for-the-badge&logo=apple&logoColor=white" alt="macOS">
  <img src="https://img.shields.io/badge/Apple%20silicon-7A45E0?style=for-the-badge" alt="Apple silicon">
  <img src="https://img.shields.io/badge/Swift-F05138?style=for-the-badge&logo=swift&logoColor=white" alt="Swift">
  <img src="https://img.shields.io/badge/Electron-2B2E3A?style=for-the-badge&logo=electron&logoColor=9FEAF9" alt="Electron">
</p>

<p align="center"><b>Seventy windows open. One drag to deal with them.</b></p>

<p align="center">
  See every window on your Mac at once, drag a box around the ones you're done with,<br>
  and close, group, minimize or tile them in a single move.
</p>

<p align="center">
  <img src="docs/img/hero.jpg" alt="WindowSweep overlay: eight windows caught in a drag-select box, ready to close, group or tile">
</p>

## Table of Contents

1. [About](#about)
2. [Features](#features)
3. [What Mission Control can't do](#what-mission-control-cant-do)
4. [Shortcuts](#shortcuts)
5. [Install](#install)
6. [Privacy](#privacy)
7. [Good to know](#good-to-know)
8. [How it's built](#how-its-built)

## About

**WindowSweep** is a menu bar app for people who open far too many windows.

Mission Control shows you the mess. Window switchers help you find *one* window. Neither helps when the real job is getting rid of thirty Finder windows, or pulling the five that belong to one project out of the pile.

WindowSweep treats windows the way Finder treats files: select as many as you like, then act on all of them together. It opens over every screen with a shortcut or a four-finger swipe, and gets out of the way as fast as it came.

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## Features

### Drag to select, one key to close

Drag a box across the windows you're finished with and press <kbd>⌫</kbd>. That's the whole workflow. The selection also takes **Bring forward**, **Side by side**, **Minimize** and **Group**.

Closing presses each window's real close button, so an app with unsaved work still asks before it loses anything.

In more of a hurry? Hold <kbd>⌥</kbd> and click, or swipe a tile sideways with two fingers, and that window is gone.

### THE BUTTON YOU ALWAYS WANTED

Mission Control shows you a window you don't need and gives you no way to get rid of it. WindowSweep puts a close button on every single one.

Point at a window and it grows so you can read it, with a red **×** in its corner. One click and that window is closed, without ever switching to it.

<p align="center">
  <img src="docs/img/close.jpg" alt="Pointing at a window: it grows, and a red close button appears in its corner">
</p>

### Every window on one screen

**Floating** view fits every open window on screen at once. No scrolling and no paging, however many there are: they shrink to fit and sit loosely, not in a rigid grid.

<p align="center">
  <img src="docs/img/float.jpg" alt="Floating view: all 31 windows visible on one screen">
</p>

### A 3D deck you can flick through

**3D** view lines your windows up into the distance, front one large, the rest trailing behind it. Scroll or use the arrow keys to fly through them.

<p align="center">
  <img src="docs/img/deck.jpg" alt="3D view: one large window in front, the others receding behind it">
</p>

Prefer something plainer? There's a **Grid** grouped by app and a compact **List** too. One click switches between all four.

### Your desktops in a row

Every desktop and full-screen app sits along the top, drawn small with its windows in place. Click one to go there, or <kbd>⌘</kbd> click to see only its windows. You can turn the row off in Settings.

### Groups for each project

Select the windows for one project, name the group, and it stays in the bar at the top. One click shows exactly those windows, across apps, ready to raise together or tile side by side. A group lasts for as long as its windows stay open, or longer with **Groups survive a restart** switched on.

<p align="center">
  <img src="docs/img/groups.jpg" alt="The Client work group filtered: five windows from four apps, all selected">
</p>

### Find it by typing

Start typing and the pile shrinks to what matches the window title or app name. Press <kbd>↩</kbd> to jump straight to it.

<p align="center">
  <img src="docs/img/search.jpg" alt="Typing 'notes' narrows 31 windows down to four">
</p>

### Opens the way you want, on every screen

- **Four-finger swipe up** on the trackpad, **⌃⌘W**, or the menu bar icon.
- **One overlay per display**, each showing the windows that live on that screen.
- **Fades in and out** with the blur, so nothing jumps at you.
- **Real window pictures** that grow when you point at them, so you can read a window before you pick it.
- **Sort** by app, most recently used, newest, or name.
- **Pick duplicates**: select the extra windows that share a title in one click.

### Ten extras, off until you want them

Open **Settings** and scroll to **Extras**. Each has its own switch, and one that is off runs nothing in the background.

| Extra | What it does |
|---|---|
| **Undo close** | <kbd>⌘</kbd><kbd>Z</kbd> brings back the files, folders and browser tabs you just closed. Files and folders open where they were |
| **Workspaces** | Save a set of windows under a name. One click opens its files, folders and apps again |
| **Groups survive a restart** | A group finds its windows again when their app, or your Mac, comes back |
| **Clean up** | Points out windows you haven't used for days, and picks them all in one click |
| **Peek** | Hold <kbd>Space</kbd> over a window to see it full size |
| **Search inside windows** | Finds a window by the text in it, English and Arabic |
| **Snap layouts** | Drag windows onto halves, thirds or quarters |
| **Browser tabs** | See, search and close Chrome and Safari tabs |
| **Pin** | A pinned window can't be closed from WindowSweep |
| **Memory view** | Shows which apps are heavy, with one click to quit them |

<p align="center">
  <img src="docs/img/snap.jpg" alt="Snap layouts: dragging a window onto a quarter of the screen">
</p>

<p align="center">
  <img src="docs/img/memory.jpg" alt="Memory view: apps sorted by the memory they use, each with a Quit button">
</p>

### Make it look like yours

A settings panel inside the overlay: background darkness, background blur, how far a window grows on hover, tile size, the shortcut, the gesture, and which screens it opens on. Changes apply live and save themselves.

<p align="center">
  <img src="docs/img/settings.jpg" alt="Settings panel with sliders for darkness, blur, hover zoom and tile size">
</p>

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## What Mission Control can't do

| | Mission Control | WindowSweep |
|---|:---:|:---:|
| See all open windows | ✅ | ✅ |
| A close button on every window in the overview | ❌ | ✅ |
| Select many windows and act on them together | ❌ | ✅ |
| Save a set of windows as a named group | ❌ | ✅ |
| Search windows by typing | ❌ | ✅ |
| Sort by app, recent, newest or name | ❌ | ✅ |
| Tile the chosen windows side by side | ❌ | ✅ |
| Choose how windows are laid out | ❌ | ✅ Grid, Floating, 3D, List |
| Window titles always visible | ❌ | ✅ |
| Adjustable blur, darkness and size | ❌ | ✅ |
| Search the text inside windows | ❌ | ✅ (extra) |
| Bring back what you just closed | ❌ | ✅ (extra) |

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## Shortcuts

| Do this | To |
|---|---|
| <kbd>⌃</kbd><kbd>⌘</kbd><kbd>W</kbd> or four-finger swipe up | Open or close WindowSweep |
| Drag | Select every window the box touches |
| Click | Go to that window |
| <kbd>⌘</kbd> click | Select or unselect one window |
| Pinch on a window | Zoom into it |
| <kbd>⌥</kbd> click, or two-finger sideways swipe | Close that window |
| <kbd>⌥</kbd> drag | Close every window the box touches |
| <kbd>⌫</kbd> | Close the selection |
| <kbd>↩</kbd> | Bring the selection forward |
| <kbd>⌘</kbd><kbd>G</kbd> | Group the selection |
| <kbd>⌘</kbd><kbd>T</kbd> | Tile the selection side by side |
| <kbd>⌘</kbd><kbd>M</kbd> | Minimize the selection |
| <kbd>⌘</kbd><kbd>A</kbd> / <kbd>⌘</kbd><kbd>I</kbd> | Select all / invert the selection |
| <kbd>⌘</kbd><kbd>,</kbd> | Settings |
| <kbd>⌘</kbd><kbd>Z</kbd> | Bring back what you just closed (extra) |
| Hold <kbd>Space</kbd> | Peek at the window under the pointer (extra) |
| Drag a window | Snap it to a part of the screen (extra) |
| <kbd>⌘</kbd><kbd>P</kbd> | Pin or unpin the selection (extra) |
| <kbd>esc</kbd> | Clear, then close |

The shortcut can be changed in Settings.

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## Install

**[Download WindowSweep.zip](https://github.com/abo123v-glitch/window-rodeo/releases/latest/download/WindowSweep.zip)** (Apple silicon Macs), or pick a version from the [Releases page](https://github.com/abo123v-glitch/window-rodeo/releases).

1. Unzip it and drag **WindowSweep** into your Applications folder.
2. Open it. macOS will block it, because the app is not notarized by Apple.
3. Go to **System Settings > Privacy & Security**, scroll down, and press **Open Anyway**. You only do this once.
4. Grant the two permissions it asks for:
   - **Accessibility**, to list, close and move windows.
   - **Screen Recording**, for the window pictures. Without it you still get icons and titles.

It then lives in the menu bar (▦). Open it with <kbd>⌃</kbd><kbd>⌘</kbd><kbd>W</kbd>.

### Build it yourself

You need [Node.js](https://nodejs.org) and Apple's Command Line Tools (`xcode-select --install`).

```sh
git clone https://github.com/abo123v-glitch/window-rodeo.git
cd window-rodeo
npm install
npm run build
```

`npm run build` compiles the Swift helper, packages the app and installs it in `~/Applications`. To run it without packaging: `npm run helper`, then `npm start`.

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## Privacy

Nothing leaves your Mac. WindowSweep has no account, no analytics and no network code. Window pictures are written to a temporary folder on your own disk and replaced each time the overlay opens.

The extras keep to that too. The text in your windows is read by macOS on your own Mac and only ever kept in memory. Workspaces, pins and the days a window was last used are small files in the app's own folder. Browser tabs are read when you open the Tabs view, and not stored.

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## Good to know

- **The swipe is shared with Mission Control.** To give four-finger swipe up to WindowSweep, turn Mission Control's gesture off in System Settings > Trackpad > More Gestures.
- **It leans on private macOS calls** for window ids, window pictures, background blur and raw trackpad touches. That is what makes it possible, and also why a macOS update could break parts of it.
- **Built and used on one Mac so far.** It is not notarized, which is why the first launch needs the Open Anyway step above.
- **Browser tabs need one more permission.** The first time, the Tabs view shows an **Allow** button and macOS asks if WindowSweep may control that browser. It is only used to list, open and close tabs.
- **Search inside windows warms up once.** The first time, macOS prepares its text reader, which can take half a minute. After that it is quick.
- **Undo close brings back files, folders and tabs.** A window without a file behind it, such as a chat, cannot be opened again from outside.
- **A workspace remembers files, folders and apps.** For a browser window, or a window without a file, it brings an open window of that app forward, or starts the app.
- **Rebuilding resets permissions** unless the build finds a local signing certificate at `~/Library/Application Support/WindowSweepSigning/ws.keychain-db`. With one, macOS keeps the permissions across rebuilds.

<p align="right"><a href="#top">Back to top ⬆️</a></p>

## How it's built

- `native/winctl.swift`: a small Swift helper that talks to macOS. It lists, closes, raises, minimizes and moves windows, captures their pictures and listens to the trackpad.
- `src/main.js`: the Electron main process. Overlay windows per display, the shortcut, settings and groups.
- `src/extras.js` and `src/ui/extras.js`: the optional extras.
- `src/ui/`: the overlay itself, in plain HTML, CSS and JavaScript.
- `scripts/build.js`: packaging, signing and install. `npm test` and `npm run test:main` check everything with made-up windows.
- `docs/`: this page's pictures. The screenshots show made-up demo windows, rendered by `docs/src/make.js` through the app's `WS_DEMO` mode; the backdrop is generated artwork.

<p align="right"><a href="#top">Back to top ⬆️</a></p>
