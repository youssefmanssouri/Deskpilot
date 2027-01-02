<p align="center">
  <img src="docs/brand/deskpilot-app-icon.svg" width="88" alt="DeskPilot logo">
</p>

<h1 align="center">DeskPilot</h1>

<p align="center">
  <strong>A lightweight, private command center for Windows.</strong><br>
  Search and launch your apps, see what is running, and understand your system resources from one small, local-first desktop app. No account, no cloud, no telemetry.
</p>

<p align="center">
  <a href="https://github.com/youssefmanssouri/Deskpilot/actions/workflows/ci.yml"><img src="https://github.com/youssefmanssouri/Deskpilot/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <img src="https://img.shields.io/badge/License-MIT-blue" alt="License: MIT">
  <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D6?logo=windows&amp;logoColor=white" alt="Platform: Windows x64">
  <img src="https://img.shields.io/badge/Status-Developer%20Preview-orange" alt="Status: Developer Preview">
</p>

<p align="center">
  <img src="docs/media/launcher-demo.gif" width="640" alt="DeskPilot quick launcher: 'chr' finds Google Chrome, 'budget' finds an open Notepad window and files, 'blue' finds the Bluetooth settings page">
  <br>
  <sub>The real quick launcher, captured on a GitHub Actions Windows runner with its own apps and a few example files (<a href="scripts/capture-screenshots.mjs">capture script</a>).</sub>
</p>

<p align="center">
  <a href="https://github.com/youssefmanssouri/Deskpilot/releases/tag/v0.16.0"><strong>Download v0.16.0 (MSI, Windows x64)</strong></a>
  ·
  <a href="https://deskpilot.youssefmanssouri.site">Website</a>
  ·
  <a href="#building-from-source">Build from source</a>
</p>

> [!NOTE]
> Developer preview, **unsigned**: Windows may show an *Unknown publisher* / SmartScreen warning. Verify the SHA-256 first and read [Release status](#release-status) and [Unsigned binaries](#unsigned-binaries-smartscreen-and-application-control) before installing.

## Why DeskPilot

- **Small and quick.** A ~5.5 MB installer. The quick launcher opens with `Ctrl+Alt+Space`: type a few letters, press Enter. In a 31-minute run on the Windows 11 test PC (v0.1.1), memory stayed around 23–26 MB.
- **Private by design.** No accounts and no telemetry. The only automatic network use is a regular check for new versions of DeskPilot and, through winget, of your apps. You can turn both off. DeskPilot never ends a program by force: it can only ask an app to close, like its own X button, when you want that. Web searches are opened in your own browser. Settings, launch history, app choices and anything you keep from the clipboard are local files you can delete.
- **Auditable.** MIT licensed. 1,128 automated tests (522 Rust + 606 frontend), plus CodeQL, Semgrep, OSV-Scanner and Gitleaks on every change. Release builds publish SHA-256 checksums and a build manifest.

## Contents

- [Why DeskPilot](#why-deskpilot)
- [Screenshots](#screenshots)
- [Features](#features)
- [What DeskPilot does not do](#what-deskpilot-does-not-do)
- [System requirements](#system-requirements)
- [Release status](#release-status)
- [Installation](#installation)
- [Public preview testing](#public-preview-testing)
- [Privacy and network behavior](#privacy-and-network-behavior)
- [Security model](#security-model)
- [Architecture](#architecture)
- [Testing and validation](#testing-and-validation)
- [Building from source](#building-from-source)
- [Known limitations](#known-limitations)
- [Roadmap](#roadmap)
- [Contributing](#contributing)

---

## Screenshots

The captures below are real Windows screenshots of DeskPilot, with installed applications and real icons, captured on Windows via the [Real screenshots](.github/workflows/screenshots.yml) workflow.

![DeskPilot Home](docs/screenshots/redesign_home.png)

| Find a file and see its first page | Open everything for work at once | Free disk space |
| :---: | :---: | :---: |
| ![Finding a PDF in the quick launcher, with its first page next to it](docs/screenshots/launcher_preview.png) | ![A workspace opening from the quick launcher](docs/screenshots/launcher_workspace.png) | ![Freeing disk space from the quick launcher](docs/screenshots/launcher_clean.png) |

More screenshots are in [`docs/screenshots`](docs/screenshots).

---

## Features

DeskPilot combines a modern, monochrome command center with low-level Windows integration across five primary interfaces: **Home**, **Applications**, **Files**, **Processes**, and **System Intelligence**, supplemented by a global **Quick Launcher** and **System Tray** presence.

### Home: overview and quick actions
- **PC Summary:** Host system health, active Windows build, and real-time CPU and memory telemetry sparklines.
- **Recent Apps:** Shows recently launched applications with direct one-click or keyboard relaunching (stored locally in `launch-history.json`, disabled or cleared anytime).
- **Pinned Apps:** Up to 12 apps you choose, in the order you pinned them.
- **Needs Attention:** Apps whose program file is missing, and drives that are 75% full or more. For drive C:, **Free up space** opens the Files page.
- **Pip, the co-pilot:** A small animated pilot that reacts to the time of day, processor and memory. Names the program slowing the PC down, warns about drives that are 90% full, and suggests apps you usually open around this hour. Can be turned off in Settings.

### Applications: discovery, search, and safe launch
- **Discovery Sources:** Reads installed-application metadata from:
  - `HKLM\Software\Microsoft\Windows\CurrentVersion\Uninstall` (64-bit view)
  - `HKLM\Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall` (32-bit view)
  - `HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall`
  - Common Start Menu (`%ProgramData%\Microsoft\Windows\Start Menu\Programs`) and per-user Start Menu (`%APPDATA%\Microsoft\Windows\Start Menu\Programs`) `.lnk` shortcuts
  - Microsoft Store / MSIX apps listed in the Shell `AppsFolder` (can be turned off in Settings → Apps → *Microsoft Store apps*). Only entries with a valid packaged AppUserModelID are added.
- **Memory-Safe Shortcut Parsing:** `.lnk` files are parsed by a bounded binary parser (64 KiB read limit, Shell Link CLSID check, UTF-16LE and ANSI path support). No COM or shell handlers are invoked, and nothing is executed during discovery.
- **Deduplication with Stable IDs:** Entries found across multiple sources are merged under a deterministic `app_<32 hex>` identifier (first 128 bits of SHA-256 over normalized publisher, name, and executable metadata).
- **Availability States:** *Ready* (can be opened), *Missing* (program file gone) or *Listed only* (Windows lists it, but there is no program to open, as with drivers, runtimes and updates). Overlapping scans are prevented.
- **Real Application Icons:** Reads native 64×64 32bpp RGBA icons directly from `.exe` resources via Win32 Shell APIs (`SHDefExtractIconW`), rendered via HTML5 canvas. When a program has no icon, the one Windows lists for the app (`DisplayIcon` or the Windows Installer product icon) is used. Packaged (Store) apps get their icons from the Windows shell (`IShellItemImageFactory`). Entries without a usable icon show a two-letter monogram.
- **Search & Filter:** Instant keyboard-first filtering. Ranking: your own alias → exact name → prefix → start of a later word (including camelCase, `shell` → PowerShell) → acronym (`vsc` → Visual Studio Code) → substring → publisher. Accents are ignored. Typo-tolerant matching (3+ letters) is used only when nothing matches directly. Ties go to apps you launch more often (local history only). `Ctrl+K` focuses search, arrow keys move selection, `Enter` launches, `Esc` clears.
- **Pins, Aliases, Hidden Apps:** Pin an app to Home and the quick launcher, give it a short search alias (`ps` → Photoshop), or hide it from every list. Hidden apps stay available under the *Hidden* filter.
- **Already Open (v0.16.0):** open apps are marked and have their own filter. Opening one again asks whether to switch to it or open another window; Settings can remember the answer.
- **Safe Launching:** Target must be an existing local `.exe` (UNC, device, and temp/Downloads paths rejected); started directly with Rust's `std::process::Command` without shell interpretation. Start menu shortcuts open with their own arguments and working folder, as in Windows; these stay in the backend and the UI can neither see nor supply them. Packaged (Store) apps are started with Windows' `IApplicationActivationManager`, using only the identifier DeskPilot itself discovered.
- **Size and Screen Time (v0.14.0):** how much space each app takes, and how long it was in front today and over the last 7 days while DeskPilot was running. Click a column to sort by it. Screen time stays on this PC and has a switch in Settings.
- **Updates (v0.14.0):** apps with a newer version are marked and can be updated one by one through winget. A Windows notification tells you at most once a day. Nothing is updated by itself.
- **Uninstall (v0.14.0):** opens the app's own uninstaller after you confirm, or the Windows list of installed apps for Microsoft Store apps. DeskPilot deletes no files itself.

### Quick Launcher (`Ctrl+Alt+Space`)
- Borderless, centered floating palette accessible globally from any Windows application via customizable hotkey (`Ctrl+Alt+Space`).
- Win32 `SetForegroundWindow` activation and 400ms dismissal grace period to ignore transient creation blur events.
- Shows pinned and recent apps before you type.
- Calculator: type a sum such as `12*8` or `200+10%` and press `Enter` to copy the result.
- Files and folders: finds names in Desktop, Documents, Downloads, Pictures, Music and Videos (local drives only, up to 50,000 items and 8 levels deep, hidden items skipped). `Enter` opens the item with its default app, `Ctrl+Enter` shows it in its folder. Programs, scripts and shortcuts are never opened from here, only shown in their folder. The list is kept in memory, refreshed when the launcher opens, and can be turned off in Settings.
- Open windows: type part of a title or app name and press `Enter` to switch to it.
- Windows settings: type for example `bluetooth`, `display` or `windows update` to open that page.
- Clipboard history (optional, off until you turn it on): type `clip` to find the last 50 texts and pictures you copied and press `Enter` to paste one into the app you came from. `Ctrl+P` keeps an item after a restart, `Delete` removes it.
- PC commands: type `pc`, or for example `lock`, to lock, sleep, restart, shut down, sign out, mute or empty the recycle bin. Commands that close apps or delete something ask first.
- Web search: when nothing on the PC matches, `Enter` searches the web in your browser. `yt cats` searches YouTube directly; `g`, `map`, `w` and `gh` do the same for Google, Google Maps, Wikipedia and GitHub.
- Actions: `Tab` lists everything you can do with a result: run as administrator, show in its folder, copy the file or its path, pin, hide and more.
- Workspaces: save a word such as `work` in Settings, and typing it opens all the apps and folders you chose. Apps that are already open are not opened twice.
- Saved text: type its word, such as `mail`, to paste your email address, a reply or any other text.
- Conversions: `10 km in miles`, `70 kg in lb`, `30 °C in °F`, `2 GB in MB`, `90 min in hours`. Offline, so no currencies.
- Window layouts: `left`, `right`, `top`, `bottom`, `centre`, `full`, `left third`, `right third` or `next screen` move the window you came from; `move` shows them all.
- Emoji: `:happy` finds emoji by name, `Enter` pastes one.
- Timers: `timer 10 min tea` rings in a small window with Pip, while DeskPilot is running.
- Notes: `note buy a birthday card` saves a note, `note` lists them.
- Link to phone: `qr` shows the last link you copied as a QR code, drawn on your PC.
- Volume and brightness: `volume 40`, `brightness 75`. Brightness works on most laptops and on external screens that let Windows control it.
- Answers: `battery`, `space`, `ip`, `time in tokyo`, `days until 14 july`, `today + 45 days`, and `password 20` for a new password.
- Arrow keys to navigate, `Enter` to open, `Ctrl+Enter` to inspect an app in DeskPilot, `Ctrl+Shift+Enter` to run an app as administrator (Windows asks for permission; not available for Store apps), `Esc` to clear the query or close.

### More in the quick launcher (v0.11.0)
- **Apps:** `install vlc` and `update` run winget, after a confirmation. This needs the internet.
- **Files:** a preview of the selected picture, PDF or text, and `clean` for old downloads, temporary files and the Recycle Bin.
- **Browser:** bookmarks of Chrome, Edge, Firefox, Brave and Vivaldi, and your own words for websites, as in `amazon desk lamp`.
- **Screen:** `screenshot` with arrows, boxes, text and hiding, `copy text` to read text from the screen, and `color` to pick a colour.
- **Time:** `remind me tomorrow at 9 to call mum` and `focus 25`.
- **Windows and music:** `on top` and `music`.

### Files: free up space
- Shows how full drive C: is, and how much old downloads, the biggest files, temporary files and the Recycle Bin take.
- You choose the files; they go to the Recycle Bin. Temporary files and the Recycle Bin are deleted for good, and only after you confirm.

### Files: many at once
- Renames a group of files, or converts and resizes pictures as new files next to the originals. Shows every new name first, never overwrites a file, and can undo the last change.

### Processes: read-only monitor
- Enumerates running processes with a Toolhelp32 snapshot on a dedicated background worker pool.
- Shows PID, parent PID, name, executable path, start time, working-set memory, session ID, current CPU % (measured between refreshes from the same `GetProcessTimes` data, no extra access rights), and cumulative CPU time. Sorted by memory at first; click a column to sort by it.
- Queries each process with `PROCESS_QUERY_LIMITED_INFORMATION` only.
- **Read-only:** this page only shows processes. DeskPilot contains no code that ends, suspends or changes a process.

### Ask Pip (v0.16.0)
- Answers questions about DeskPilot in English and French from a guide on your PC, and opens the page it is about.
- **Online answers** are off until you turn them on. They understand any question, in any language. Your question, the last messages and, if you allow it, which settings are on go to [Pip's own service](services/ask-pip) on Cloudflare, which stores nothing and has a limit of answers a day. See [PRIVACY.md](PRIVACY.md).

### Security: virus check (v0.15.0)
- **Quick check** of running apps, Desktop, Downloads, Documents and USB drives, a check of the **whole PC**, or files and folders you choose. The check is done by Microsoft Defender, the antivirus of Windows; DeskPilot starts it and shows the result.
- A harmful file can be shown in its folder or removed after you confirm. Microsoft Defender puts it in quarantine; if it can't, DeskPilot checks the file once more and deletes it.
- **Check new downloads** (on by default) has each finished download checked and only tells you about harmful ones.
- It does not replace live protection, and it needs Microsoft Defender: with another antivirus, Defender may be off and the check says so.

### Battery: which apps use it most (v0.15.0)
- Ranks apps by what they used today and over 7 days, and can ask the thirstiest one to close. The numbers are estimates from processor time, counted while DeskPilot runs and the PC is on battery. The screen and Wi-Fi are not counted separately.

### Reminders and unused apps (v0.15.0)
- **Storage is almost full:** a Windows notification when a drive has less than 5, 10, 15 or 20 % left, at most once a day.
- **An app drains the battery:** a notification when one app uses a lot of the battery in half an hour, at most once a day.
- **Close unused apps (off until you turn it on):** closes apps you have not used for 2, 4 or 8 hours. Windows tells you 10 minutes before, with *Keep it open* and *Close now*. Apps that download, play sound, are in a call or run full screen stay open, and so do the apps you choose. Apps are asked to close normally, never forced.

### System Intelligence
- **CPU:** System-wide utilization calculated from successive `GetSystemTimes` samples.
- **Memory:** Physical RAM total, available, and in-use (`GlobalMemoryStatusEx`).
- **Storage:** Fixed drives only (`GetDriveTypeW` = fixed; optical and network shares excluded).
- **Uptime:** Monotonic system uptime (`GetTickCount64`) and session duration.
- Configurable refresh interval: manual, 3 s, or 5 s.

### Settings & Local Preferences
- Theme: Light, Dark, or matching Windows.
- Sky: five colour looks for the background, buttons and charts, or Auto, which follows the time of day.
- Quick Launcher global shortcut configuration, and switches for file search, clipboard history (with apps to leave out), PC commands, web search, bookmarks, file preview and installing apps.
- Optional "Start with Windows" per-user startup entry (`HKCU\...\Run`).
- Recent apps history toggle (clearing history deletes `launch-history.json`).
- Glass effect: translucent cards over the sky, drawn by DeskPilot, so it always matches the theme and works on Windows 10 and 11.
- **Microsoft Store apps (on by default since v0.5):** packaged apps listed in Start (for example Settings and Terminal) are added from the Shell `AppsFolder` and started through Windows' app activation manager — no shell commands, no subprocesses, no administrator rights. See [Known limitations](#known-limitations) for what has and has not been validated.

### Desktop Integration

- **Single Instance:** Launching DeskPilot again forwards focus to the existing window (via `tauri-plugin-single-instance`).
- **System Tray:** Notification area menu with *Show DeskPilot*, *Hide DeskPilot*, and *Quit DeskPilot*. Closing the window hides to tray; *Quit* exits.
- Window bounds: default 960×680, minimum 520×450.

<!--
Screenshots: The redesign_*.png images are real captures of the current build on a
GitHub Actions Windows runner (see .github/workflows/screenshots.yml).
-->

---

## What DeskPilot does not do

To set accurate expectations for this preview:

- **No process termination**, suspension, or priority changes. DeskPilot can ask an app to close, like its own X button, but never forces it.
- **No virus scanner of its own.** The virus check is done by Microsoft Defender.
- **No cloud accounts, sync, or telemetry** — all state is local, and only Ask Pip's optional online answers send what you type there; settings, launch history and app choices live in `%APPDATA%\com.deskpilot.app` (`settings.json`, `launch-history.json` and `app-preferences.json`), clipboard items you keep, saved texts, websites, workspaces, notes and reminders in `%LOCALAPPDATA%\com.deskpilot.app` (`clipboard` and `launcher-items.json`), screen time, battery use, the last notifications and the last virus check there too (`screen-time.json`, `battery-use.json`, `update-notices.json`, `reminders.json` and `security-check.json`), and all can be deleted anytime.
- **No Microsoft Store manifest parsing** — the optional Store-app source reads names and icons from the Windows shell, not from Appx manifests.
- **No custom launch arguments** (only those stored in a Start menu shortcut), no launching from Downloads or temp folders.
- **No silent updates.** DeskPilot tells you when a new version is out and installs it when you press Update now.
- **No ARM64 build.**

---

## System requirements

| Requirement | Details |
| :--- | :--- |
| Operating system | Intended target: 64-bit Windows (`x86_64`). Desktop runtime validated on **Windows 11 Pro 25H2**. **Windows 10 x64** has not been tested on physical or virtual desktop hardware (minimum supported Windows 10 build is undetermined). Windows 7, 8, 8.1, and Windows on ARM64 are outside scope. |
| WebView2 Runtime | Microsoft Edge WebView2 (Evergreen). Included by default on Windows 11; if missing on a target system, the installer runs the embedded bootstrapper — see below. |
| Install permissions | Administrator rights (the MSI installs per-machine). |
| Security policy | Your system must permit running **unsigned** software. Hosts enforcing Smart App Control or App Control for Business may block DeskPilot. |

---

## Release status

**Current release: [`v0.16.0`](https://github.com/youssefmanssouri/Deskpilot/releases/tag/v0.16.0)** (unsigned), built by the release workflow from commit `3a0d86e` ([run 53280612347](https://github.com/youssefmanssouri/Deskpilot/actions/runs/53280612347)).

| | v0.16.0 |
| :--- | :--- |
| MSI | `deskpilot_0.16.0_x64_en-US.msi`, 5,636,096 bytes, SHA-256 `931504bc01b2bf8b9e1bae1d6ee2146bb752d533b992424371e0ec8fa04cfdbd` |
| Portable executable | `deskpilot.exe`, 7,422,976 bytes, SHA-256 `65359508bfbb7d77c4d1d164043e57f15ffa297b4740957380f5c6caf6933b17` |
| New since v0.2.0 | Ask Pip and apps that are already open, virus check, battery ranking, storage reminder and closing unused apps, app sizes, uninstalling, screen time and update notifications, the opening animation, free up space on the Files page, installing apps, file preview, bookmarks, screen tools, reminders, focus, many files at once and disk space, actions menu, workspaces, saved text, conversions, window layouts, emoji, timers, notes and quick answers in the launcher, clipboard history, PC commands, web search, updates inside the app, colour skies and glass, Pip the co-pilot, files, open windows and Windows settings in the launcher, run as administrator, French, Store apps on by default, pinned apps, aliases, hidden apps, calculator (release notes: [v0.16.0](RELEASE_NOTES_v0.16.0.md), [v0.15.0](RELEASE_NOTES_v0.15.0.md), [v0.14.0](RELEASE_NOTES_v0.14.0.md), [v0.13.0](RELEASE_NOTES_v0.13.0.md), [v0.12.0](RELEASE_NOTES_v0.12.0.md), [v0.11.0](RELEASE_NOTES_v0.11.0.md), [v0.10.0](RELEASE_NOTES_v0.10.0.md), [v0.9.1](RELEASE_NOTES_v0.9.1.md), [v0.9.0](RELEASE_NOTES_v0.9.0.md), [v0.8.0](RELEASE_NOTES_v0.8.0.md), [v0.7.0](RELEASE_NOTES_v0.7.0.md), [v0.6.0](RELEASE_NOTES_v0.6.0.md), [v0.5.0](RELEASE_NOTES_v0.5.0.md), [v0.4.0](RELEASE_NOTES_v0.4.0.md), [v0.3.0](RELEASE_NOTES_v0.3.0.md)) |
| Automated checks | Windows CI, installer smoke test, CodeQL, Semgrep, OSV-Scanner and Gitleaks passed on the release commit |
| Physical desktop validation | **Not repeated for v0.16.0.** The Windows 11 desktop evidence below was gathered on v0.1.1. Store apps are verified only on Windows Server CI runners ([#48](https://github.com/youssefmanssouri/Deskpilot/issues/48)). |

### v0.1.1 validation record

> [!IMPORTANT]
> **v0.1.1 is a developer preview release.** Release binaries are **unsigned**, and source/release evaluation is intended for technical evaluation and developer testing on Windows 11 Pro 25H2. **Download:** the verified build (`effdb09971edf4746e0388fe714564ce477ee6a5`, GitHub Actions run `45693205561`) is published as the GitHub pre-release [`v0.1.1-preview.3`](https://github.com/youssefmanssouri/deskpilot/releases/tag/v0.1.1-preview.3) and offered on the [DeskPilot website](https://deskpilot.youssefmanssouri.site/#download); verify the SHA-256 before installing. DeskPilot has **not been tested on physical or virtual Windows 10 desktop hardware** (the exact minimum supported Windows 10 build is undetermined). Users may encounter *Unknown publisher* or SmartScreen warnings, and warning-free installation is not promised. If your policy requires signed binaries or blocks unsigned code, consult your system administrator. See [Known limitations](#known-limitations) before use.

| Area | Status |
| :--- | :--- |
| Version | `0.1.1` unsigned developer preview (commit `effdb09971edf4746e0388fe714564ce477ee6a5`) |
| Code signing | Not signed. Unsigned Developer Preview; SHA-256 checksums and build provenance (`build-manifest.json`) are provided for integrity verification. |
| Public download | [`v0.1.1-preview.3`](https://github.com/youssefmanssouri/deskpilot/releases/tag/v0.1.1-preview.3) (GitHub pre-release built from `effdb099`, run `45693205561`), also offered on the [DeskPilot website](https://deskpilot.youssefmanssouri.site/#download). MSI SHA-256 `b6e4001f44a9c05d7577e33ba0fab6ffa99b68e9e099b3a56d56d337e5dfd29f`. |
| Windows 11 x64 | **Physical desktop runtime acceptance validated** on Windows 11 Pro 25H2 (build `26200.9974`, Phase 18.4). All 15 permitted functional acceptance checks passed, including elevated MSI upgrade with preserved settings/history, 137 apps discovered, safe Win32 launch (`About Java`), Process Monitor, System Intelligence, `--autostart` tray launch, single-instance mutex, guarded startup states (`Disabled`, `Enabled`, `Stale`, `OtherInstall`, `Unrecognized`), and a 31-minute runtime observation without crashes or unexpected resource growth (`26.24 -> 23.48 MB` working set). (In isolated Windows 11 Enterprise Build 26100 Windows Sandbox testing, execution was blocked by container hypervisor WDAC policy `VerifiedAndReputableDesktop`). |
| Windows 10 x64 | **Untested on physical or virtual desktop hardware.** Exact minimum supported Windows 10 build is undetermined; empirical validation pending. (Windows 7, 8, and 8.1 are outside the intended support scope). |
| Windows Server 2022 (`windows-2022`) | Automated CI smoke test only (`installer-smoke-test.yml`, run `45692834602`: silent MSI install, 20-second process launch check, uninstall). Provides CI installer smoke-test evidence only, not desktop Windows compatibility evidence. |
| Windows on ARM64 | Not built, not tested. |
| Clean-machine install lifecycle | Elevated MSI upgrade, public shortcut placement (`%PUBLIC%\Desktop` and `%PROGRAMDATA%\...`), and retention of existing user data outside the MSI removal scope observed on physical Windows 11 Pro 25H2 (Phase 18.4); silent install/20s-run/uninstall smoke-tested on CI Windows Server 2022 (`45692834602`). Windows 10 physical or virtual desktop validation remains pending. |
| Automated tests | 511 total (260 Rust + 251 frontend) headless unit/integration tests; CI (`45692834705`), Installer Smoke Test (`45692834602`), CodeQL (`45692835764`), and Release Build (`45693205561`) passed. See [Testing and validation](#testing-and-validation). |

This table describes the `v0.1.1-preview.3` build; it is kept as the record of the physical Windows 11 validation.

---

## Installation

Choose one:

- **MSI installer (recommended):** download `deskpilot_0.16.0_x64_en-US.msi` from [v0.16.0](https://github.com/youssefmanssouri/Deskpilot/releases/tag/v0.16.0), check its SHA-256 (see [Verifying a download](#verifying-a-download)), then run it.
- **Scoop** (per-user, no administrator rights, uses the standalone `deskpilot.exe`; Scoop checks the SHA-256):
  ```powershell
  scoop install https://raw.githubusercontent.com/youssefmanssouri/Deskpilot/main/distribution/scoop/deskpilot.json
  ```
  Scoop remembers this URL, so `scoop update deskpilot` picks up new releases. This install path has not yet been tested on a Windows desktop; please report problems.
- **winget:** the package `YoussefManssouri.DeskPilot` has [version 0.11.0](https://github.com/microsoft/winget-pkgs/pull/522754). Versions [0.12.0](https://github.com/microsoft/winget-pkgs/pull/525228) and [0.14.0](https://github.com/microsoft/winget-pkgs/pull/525434) are waiting for review, and versions 0.15.0 and 0.16.0 have not been submitted yet, so use the MSI for the newest one.
- **From source:** see [Building from source](#building-from-source).

All binaries are **unsigned**: Windows may warn before running them (see [Unsigned binaries](#unsigned-binaries-smartscreen-and-application-control)).

> [!NOTE]
> The installer details below were validated on the v0.1.1 MSI (`effdb099`, run `45693205561`, [`v0.1.1-preview.3`](https://github.com/youssefmanssouri/Deskpilot/releases/tag/v0.1.1-preview.3)). The v0.16.0 MSI uses the same WiX template and upgrade code; only the file name and version differ.

### Installer behavior

- **Package:** `deskpilot_0.1.1_x64_en-US.msi` (WiX v3.14), per-machine install (`ALLUSERS=1`) to `C:\Program Files\deskpilot`.
- **Creates:** Public desktop shortcut (`%PUBLIC%\Desktop\DeskPilot.lnk`), Common Start Menu shortcut (`%ProgramData%\Microsoft\Windows\Start Menu\Programs\DeskPilot\DeskPilot.lnk`), an uninstall shortcut in the Start Menu folder, and one *Installed apps* entry. Erroneous legacy paths (`C:\Desktop`, `C:\deskpilot`) are completely eliminated.
- **Tested (Physical Windows 11 Host, Phases 16.38 & 18.4; Windows Sandbox, Phase 16.29; CI, Windows Server 2022):** Elevated in-place major upgrade (`msiexec /i ...`), public shortcut creation, single ARP registration, installed executable execution, and retention of existing user data were observed on **Windows 11 Pro 25H2** (build `26200.9974` in Phase 18.4; earlier preview in Phase 16.38). In **Windows 11 Enterprise Build 26100 Windows Sandbox** (Phase 16.29), MSI installer lifecycle passed while container WDAC policy blocked unsigned binary execution. GitHub Actions **Windows Server 2022** (`windows-2022`, `installer-smoke-test.yml`, run `45692834602`) provides automated installer smoke-test evidence (silent install, 20-second startup check, and uninstall), not desktop Windows compatibility evidence.

### Windows File Explorer installation walkthrough

For evaluators and testers installing DeskPilot via the Windows graphical shell:

1. **Download and Checksum Verification:** Download the MSI from [GitHub Releases](https://github.com/youssefmanssouri/deskpilot/releases) and verify its SHA-256 against the checksums published on that specific release (each release lists its own `SHA256SUMS.txt`). For `v0.1.1-preview.3` (commit `effdb09971edf4746e0388fe714564ce477ee6a5`, run `45693205561`), `Get-FileHash .\deskpilot_0.1.1_x64_en-US.msi -Algorithm SHA256` must match `b6e4001f44a9c05d7577e33ba0fab6ffa99b68e9e099b3a56d56d337e5dfd29f`.
2. **File Explorer Execution:** Double-click `deskpilot_0.1.1_x64_en-US.msi` in File Explorer.
3. **Microsoft Defender SmartScreen and Code Integrity:** Because preview binaries are unsigned (`NotSigned`), Windows Defender SmartScreen or system application control policies may present a warning:

   *"Windows protected your PC — Microsoft Defender SmartScreen prevented an unrecognized app from starting."*

   Do not bypass, override, or disable security warnings or application control policies. If Windows or your organizational security policy blocks execution, **stop installation immediately**. Do not attempt to bypass restrictions by building from source: locally compiled binaries remain unsigned and are subject to the same application-control policies. Source evaluation is appropriate only in environments where you are explicitly permitted to build and run unsigned software. If your environment requires signed software, consult your system administrator.
4. **User Account Control (UAC) Elevation:** If permitted by system policy, Windows will display a UAC elevation prompt requesting administrative permission for the Windows Installer. Click **Yes** to complete the per-machine installation into `C:\Program Files\deskpilot\`.
5. **Shortcuts & First Launch:** Setup registers:
   - Desktop shortcut: `%PUBLIC%\Desktop\DeskPilot.lnk`
   - Start Menu shortcut: `%ProgramData%\Microsoft\Windows\Start Menu\Programs\DeskPilot\DeskPilot.lnk`

   Launch DeskPilot from either shortcut.

> [!WARNING]
> **Do not bypass or disable security protections.** Never bypass security warnings or disable Microsoft Defender SmartScreen, Smart App Control, or organizational Application Control policies (such as WDAC) to run DeskPilot. If your environment blocks unsigned installers, stop installation immediately. Building from source is not a workaround for application-control restrictions, as locally built binaries remain unsigned and are subject to the same policies. If your system requires signed software, consult your system administrator.

### WebView2 runtime

The MSI embeds Microsoft's WebView2 **bootstrapper** (not the full runtime) and runs it silently during setup:

- If the WebView2 Runtime is already installed, setup completes **without network access**.
- If it is missing, the bootstrapper **downloads the runtime from Microsoft** — an internet connection is required in that case.
- The release build workflow (`build-release.yml`) extracts and verifies Microsoft Corporation's Authenticode signature, X.509 publisher identity (`CN`/`O`/`C`), and Code Signing EKU (`1.3.6.1.5.5.7.3.3`) on the embedded WebView2 bootstrapper before packaging provenance in `build-manifest.json`.

### Unsigned binaries, SmartScreen, and Application Control

`Get-AuthenticodeSignature` reports `NotSigned` for v0.1.1 binaries (both the MSI and `deskpilot.exe` are distributed as an unsigned Developer Preview; warning-free installation and publisher reputation are not promised). As a result:

- **SmartScreen** may show *"Windows protected your PC"* / *Unknown publisher*.
- **Windows Defender Application Control (WDAC) / Smart App Control** may block DeskPilot outright without an inline override prompt when signed-binary whitelisting is enforced. While the installed binary executed successfully on the physical developer host where UMCI was not enforced (Phases 16.38 & 18.4), execution of the unsigned installed binary inside Windows 11 Enterprise Sandbox was blocked by container WDAC policy `{0283ac0f-fff1-49ae-ada1-8a933130cad6}` (`VerifiedAndReputableDesktop`, Code Integrity Event IDs 3077/3089/3099, Win32 error 4551).
- Digital code signing is not configured for this preview; environments enforcing strict App Control policies will require explicit policy authorization or must not install unsigned binaries.

**Do not bypass or disable SmartScreen, Smart App Control, or organizational App Control policies to run DeskPilot. If Windows blocks execution, stop installation immediately.** Building from source is not an exemption or workaround for signature enforcement, as locally built binaries are also unsigned and may be blocked. Source evaluation is appropriate only in environments where you are explicitly permitted to build and run unsigned software. If your policy requires signed software or blocks unsigned code, consult your system administrator.

### Verifying a download

Obtain binaries only from this repository. Verify the SHA-256 before running:

```powershell
Get-FileHash -Algorithm SHA256 .\deskpilot_0.1.1_x64_en-US.msi
```

| File | Size (bytes) | SHA-256 |
| :--- | ---: | :--- |
| `deskpilot_0.1.1_x64_en-US.msi` | 4,472,832 | `b6e4001f44a9c05d7577e33ba0fab6ffa99b68e9e099b3a56d56d337e5dfd29f` |
| `deskpilot.exe` (standalone release binary) | 5,169,152 | `c1a15adfb3e9dc4be64182a96331a5691ab63ada8b93e410de1492a018ea5782` |
| `deskpilot.exe` (MSI payload / installed executable) | 5,169,152 | `a517c48dbdcc1f3fadad8bce8dbff2ca073361edcbfa5e15cb4b057f0a5c0501` |

Digests reflect the verified preview release compiled from commit `effdb09971edf4746e0388fe714564ce477ee6a5` (GitHub Actions run `45693205561`). (Note: The NSIS installer format was deprecated and discontinued in Phase 16.26; the preview release is strictly MSI-only). The `deskpilot.exe` installed by the MSI matches the extracted MSI payload byte-for-byte (`a517c48d...`) and has a distinct hash from the standalone CI binary (`c1a15adf...`) because the Tauri CLI bundler stamps a 3-byte package-type marker (`__TAURI_BUNDLE_TYPE_VAR_MSI` vs `__TAURI_BUNDLE_TYPE_VAR_UNK` at byte offset 4,873,967) into the MSI copy; executable logic and machine instructions are 100% byte-for-byte identical. Full details are in the [release notes](RELEASE_NOTES_v0.1.1_PREVIEW.md).

### Upgrading and downgrading

- Installing v0.1.1 over an existing installation performs a standard Windows Installer major upgrade (`msiexec /i ...`, observed in Phases 16.38 & 18.4).
- Normal MSI upgrades do **not** explicitly manage, migrate, or delete DeskPilot's persistent JSON data (`settings.json`, `launch-history.json` and `app-preferences.json` in `%APPDATA%\com.deskpilot.app\`), the WebView2 profile (`%LOCALAPPDATA%\com.deskpilot.app\EBWebView\`), or the optional startup registry value (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskPilot`); these items sit outside the MSI's upgrade-removal scope. Automatic migration across arbitrary future schema changes is not guaranteed.
- The v0.1.1 installer includes a downgrade guard, but **the older v0.1.0 MSI does not. Do not run the v0.1.0 MSI over v0.1.1** — in testing it downgraded the installation without warning.

### Uninstalling

Installers newer than v0.2.0 remove the **Start with Windows** entry of the user who uninstalls (see below). With v0.2.0 or older, or if another Windows user turned it on, disable **Start with Windows** in DeskPilot Settings **before** uninstalling. Uninstall from **Settings → Apps → Installed apps**, or:

```powershell
msiexec /x deskpilot_0.1.1_x64_en-US.msi
```

Uninstallation removes the program binaries (`C:\Program Files\deskpilot`), Start Menu and Desktop shortcuts, and the *Installed apps* entry, but does **not** automatically remove:

- **Application JSON data:** `settings.json`, `launch-history.json` and `app-preferences.json` in `%APPDATA%\com.deskpilot.app\`
- **WebView2 profile data:** `%LOCALAPPDATA%\com.deskpilot.app\EBWebView\` (managed by Microsoft Edge WebView2 via Tauri; about 8 MB / 192 files in historical Phase 10.9C testing)
- **Optional startup registry value:** `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskPilot` (present only if *Start with Windows* was enabled). Installers newer than v0.2.0 remove it for the user who uninstalls, and only when it starts the installation being removed; it is kept on upgrades. A per-machine uninstall cannot reach other users' values, and v0.2.0 and older installers never remove it. A leftover value points to the removed executable.

To remove leftover local data after uninstalling, delete `%APPDATA%\com.deskpilot.app\` and `%LOCALAPPDATA%\com.deskpilot.app\`, for example in PowerShell as the same user:

```powershell
Remove-Item -Recurse -Force "$env:APPDATA\com.deskpilot.app", "$env:LOCALAPPDATA\com.deskpilot.app" -ErrorAction SilentlyContinue
```

### Reinstalling

Any data left outside the MSI removal scope (`%APPDATA%\com.deskpilot.app\` JSON files, `%LOCALAPPDATA%\com.deskpilot.app\EBWebView\`, and an enabled `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskPilot` entry) may remain available when DeskPilot is reinstalled, provided the stored JSON files remain valid and compatible. Recovery of corrupted or incompatible application data is not guaranteed.

---

## Public preview testing

DeskPilot v0.1.1 Developer Preview is structured for empirical evaluation, compatibility verification, and community feedback.

### Testing scope and supported environments

- **Intended Scope:** Targets 64-bit Windows (`x86_64`). Windows on ARM64 is not compiled or supported, and Windows 7, 8, and 8.1 are outside the intended support scope.
- **Windows 11 Pro 25H2 (Empirically Validated Desktop):** Validated on physical Windows 11 Pro 25H2 hardware (Phase 16.38). Elevated in-place MSI upgrade, installed executable startup, WebView2 Evergreen runtime initialization, Quick Launcher, application discovery, safe launching, read-only Process Monitor, System Intelligence telemetry, system tray lifecycle, and single-instance mutex enforcement passed.
- **Windows 11 Enterprise Build 26100 Windows Sandbox (Installer Lifecycle Tested):** Used for container MSI lifecycle testing (Phase 16.29: install, shortcuts, multi-user provisioning, repair, uninstall), while execution of the unsigned binary was blocked by container WDAC policy.
- **GitHub Actions Windows Server 2022 (`windows-2022`):** `installer-smoke-test.yml` provides automated CI installer smoke-test evidence (silent install, 20-second startup check, and uninstall), not desktop Windows compatibility evidence.
- **Windows 10 x64 (Untested Environment):** Windows 10 has **not** been tested on physical or virtual desktop hardware, and the exact minimum supported Windows 10 build is **undetermined**. Windows 10 is not claimed as validated or supported in this preview; evaluator reports from Windows 10 environments are welcome.

### Core feature validation checklist

We encourage testers to exercise and report findings on these core capabilities:

1. **Application Discovery & Launching:** Verify that installed Win32 software is accurately detected in the **Apps** view with authentic extracted icons (`SHDefExtractIconW`), search filtering responds to user input, and launching executes cleanly.
2. **Global Quick Launcher:** Press `Ctrl+Alt+Space` from any active foreground window. Ensure the launcher palette appears centered, search operates smoothly, and pressing `Esc` dismisses the window cleanly.
3. **Read-Only Process Monitor:** Verify that running processes are enumerated with accurate CPU time and memory consumption in the **Processes** view. Confirm that DeskPilot acts strictly as a passive observer (no task-killing or termination features).
4. **System Intelligence:** Compare CPU load, physical RAM usage, and fixed storage volume readings in the **System** view against Windows Task Manager and report any discrepancies.
5. **System Tray Integration:** Confirm that closing the main window hides DeskPilot to the notification tray area, and right-clicking the tray icon surfaces *Show*, *Hide*, and *Quit*.

### Submitting feedback

- **Bug Reports:** If you encounter unexpected behavior, crashes, or rendering issues, please open an issue using the [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.md). Be sure to include your Windows edition and build (`winver`).
- **Feature Suggestions:** Share architectural ideas, usability suggestions, or workflow improvements using the [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.md).
- **Contributing Guide:** For detailed evaluation instructions and source contribution workflows, see the [Contribution and Testing Guide](CONTRIBUTING.md).

> [!IMPORTANT]
> **Privacy Reminder:** DeskPilot operates locally with zero telemetry. When opening public GitHub issues, never attach or disclose sensitive information, credentials, API keys, private tokens, or proprietary directory paths. All issue submissions are public.

---

## Privacy and network behavior

**Source-code inspection** (inspected DeskPilot Rust backend and React frontend code):

- identified no telemetry or crash reporting. It goes online itself for two things: a regular check of the latest GitHub release, which can be turned off, and the online answers of Ask Pip, which are off until you turn them on (see [PRIVACY.md](PRIVACY.md));
- writes no external database, remote telemetry, or disk-based event logs. Local state is confined strictly to three schema-bounded local JSON files (`settings.json`, `launch-history.json` and `app-preferences.json`) in the active user profile (`%APPDATA%\com.deskpilot.app\`), the clipboard items the user chose to keep (`%LOCALAPPDATA%\com.deskpilot.app\clipboard\`), `screen-time.json`, `battery-use.json`, `update-notices.json`, `reminders.json` and `security-check.json` in `%LOCALAPPDATA%\com.deskpilot.app\` and, only if explicitly enabled by the user, one per-user startup value in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (see [PRIVACY.md](PRIVACY.md));
- serves its UI from assets embedded in the executable, under a Content Security Policy that only allows same-origin resources and Tauri's local IPC protocol (`ipc.localhost` never leaves the app).

This is a source-inspection finding, not proof of runtime behavior across all execution conditions or platform dependencies.

**Empirically observed runtime results:**

- Before v0.8.0 (without the update check), during short interactive testing sessions and Phase 16.38 soak monitoring on Windows 11, no open TCP/UDP listening sockets or remote socket connections were observed from DeskPilot.
- These runtime observations reflect specific tested workloads and do not constitute a universal guarantee across all Windows configurations or execution conditions.

**Components DeskPilot depends on behave independently:**

- **WebView2 Runtime** is an underlying Microsoft system component updated and managed independently by Microsoft Edge / Windows. It may initiate its own network connections under Microsoft's policies, and stores profile data in `%LOCALAPPDATA%\com.deskpilot.app\EBWebView`.
- **The installer bootstrapper** will attempt to download the WebView2 Runtime from Microsoft over the internet only if the runtime is not already present on the machine (see [Installation](#webview2-runtime)).
- **Applications you launch** from the catalog run as independent OS processes with their own permissions, socket connections, and network behavior.

---

## Security model

The web UI is treated as untrusted; the Rust backend decides what is allowed.

| Control | Implementation |
| :--- | :--- |
| Minimal IPC surface | 35 typed commands: app status, intent validation, elevation check, discover applications, launch application, get application icon, get/clear launch history, get app choices, set pinned/hidden/alias, list applications, hide launcher, show main window, get/set launcher shortcut, run application as administrator, refresh file index, search files, open file, show file in folder, list open windows, switch to window, open Windows settings page, get/set settings (theme, language, history enabled, start with Windows, glass effect, Store apps, file search), list processes, get system metrics. |
| Minimal WebView permissions | Tauri capability set is `core:default` only — no filesystem, shell, or opener plugins. |
| Content Security Policy | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src ipc: http://ipc.localhost; object-src 'none'; base-uri 'self';` |
| Opaque application IDs | The UI receives application IDs, names, publishers, versions, sources, and availability — not executable paths. Launch requests carry only an ID, validated as `app_` + 32 lowercase hex characters. |
| Opaque file and window IDs | File results carry an ID, a name and a folder label, never a full path. Only an item that was just returned can be opened, after checking that it still exists inside a searched local folder. |
| No command interpreter | Processes are created directly without wrapping them in `cmd.exe`/PowerShell. `ShellExecuteExW` is used only for documents and folders, a fixed list of `ms-settings:` pages, and administrator starts of validated programs. Arguments come only from the Start menu shortcut that was opened, never from the UI. |
| Launch-target validation | See [Launching](#applications-discovery-search-and-safe-launch): local `.exe` only, canonicalized, temp/Downloads refused, re-checked at launch. |
| Least-privilege process queries | `PROCESS_QUERY_LIMITED_INFORMATION` only; no write or terminate access is requested. |
| Error sanitization | Backend errors are mapped to structured codes with messages stripped of filesystem paths and OS internals. |

**Scope of assurance:** these controls are backed by code review, unit/integration tests, and short sandboxed sessions (roughly 4–11 minutes). DeskPilot has **not** had a third-party penetration test, binary exploit analysis, or long-duration stability testing (multi-day runs, sleep/resume, memory pressure).

---

## Architecture

```mermaid
flowchart TB
    subgraph UI["Frontend — React 19 + TypeScript (WebView2)"]
        A[Applications view] --- P[Processes view] --- S[System view]
        IPC["Typed IPC client<br/>src/lib/ipc"]
    end
    subgraph Core["Backend — Rust (Tauri 2)"]
        C["Commands<br/>src-tauri/src/commands"]
        G["Input validation<br/>src-tauri/src/security"]
        D["Services<br/>discovery · identity · launcher · processes · system"]
        ST["In-memory state<br/>AppState (RwLock)"]
        W["Windows platform layer<br/>registry · .lnk parser · Toolhelp32 · system APIs"]
        T["Tray + single instance"]
    end
    OS[(Windows)]
    A & P & S --> IPC -->|Tauri IPC| C --> G --> D
    D <--> ST
    D --> W --> OS
```

### Technology stack

| Layer | Technology |
| :--- | :--- |
| Desktop shell | Tauri 2 (WebView2 on Windows) |
| Backend | Rust (edition 2024), `windows-sys`, `winreg`, `sha2`, `serde` |
| Frontend | React 19, TypeScript 6, Vite 8 |
| Tests | Vitest + Testing Library + jsdom; Rust built-in test harness |
| Installer | WiX Toolset 3.14 (MSI) with embedded WebView2 bootstrapper |
| CI | GitHub Actions, `windows-2022`, manually dispatched release workflow |

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Testing and validation

DeskPilot distinguishes **automated tests** (logic verified without a real desktop) from **runtime validation** (the actual app running on Windows). Passing automated tests do not imply the GUI was exercised.

### Automated tests

| Suite | Runner | Test cases defined | Where |
| :--- | :--- | ---: | :--- |
| Frontend components, launcher, search, and IPC contracts | Vitest (jsdom) | 606 in 47 files | `src/components/__tests__`, `src/launcher/__tests__`, `src/lib/ipc/__tests__` |
| Backend unit tests | `cargo test` | 354 | `#[cfg(test)]` modules in `src-tauri/src` |
| Backend integration tests | `cargo test` | 92 in 3 files | `src-tauri/tests` (one file also compiles some `src` modules, so their tests run twice) |

Total automated tests passing on the `v0.16.0` commit: **1128** (**522** Rust + **606** frontend), counted from its Windows CI log. The `v0.1.1-preview.3` release build passed **511** (**260** Rust + **251** frontend) in CI (`45692834705`) and pre-build release gates (`45693205561`), alongside CodeQL (`45692835764`).

The release workflow ([`build-release.yml`](.github/workflows/build-release.yml)) runs `npm test` and `cargo test --locked` as gates before building the MSI; any failure stops the build. The workflow runs on manual dispatch only — it is not triggered by pushes or pull requests.

These suites run headless (jsdom for the UI; the Rust harness for the backend). They verify logic, parsing, validation, state handling, and IPC contracts. They do **not** render the real WebView2 window, exercise the installer, or test behavior under Windows security policies.

### Runtime validation

| Scenario | Result |
| :--- | :--- |
| Windows 11 Pro 25H2 (build `26200.9974`) physical desktop: elevated MSI upgrade, installed binary execution, and 15/15 permitted functional acceptance checks | ✅ Passed (Phase 18.4; earlier build in Phase 16.38) |
| Windows 11 physical desktop: Quick Launcher (`Ctrl+Alt+Space`), native 64×64 icon extraction, live app discovery (137 apps), and safe launch (`About Java` -> `javaw.exe`) | ✅ Passed (Phase 18.4; earlier build in Phases 16.21 & 16.38) |
| Windows 11 physical desktop: read-only Process Monitor (253 processes) and System Intelligence (CPU, RAM, drives, uptime) | ✅ Passed (Phase 18.4; earlier build in Phase 16.38) |
| Windows 11 physical desktop: guarded startup registry states (`Disabled`, `Enabled`, `Stale`, `OtherInstall`, `Unrecognized`), `--autostart` tray launch, single-instance mutex, and 31-minute runtime observation (`26.24 -> 23.48 MB` working set, zero crashes) | ✅ Passed (Phase 18.4; ACL-denial `Unavailable` covered by unit tests, excluded from live ACL mutation) |
| Windows 11 Enterprise Build 26100, Windows Sandbox: silent MSI install → public desktop shortcut (`%PUBLIC%\Desktop`) → Common Start Menu shortcut (`%PROGRAMDATA%\...`) → clean uninstall | ✅ Passed (Phase 16.29) |
| Windows 11 Enterprise Build 26100, Windows Sandbox: secondary standard user provisioning (`TestUser2`) with public shortcut visibility | ✅ Passed (Phase 16.29) |
| Windows 11 Enterprise Build 26100, Windows Sandbox: runtime execution of unsigned installed binary | ❌ Blocked by container WDAC policy `{0283ac0f...}` (Phase 16.29, Event 3077) |
| Windows 11 Enterprise Build 26100, Windows Sandbox: upgrade from v0.1.0, repair, uninstall | ✅ Evaluated in Phase 10.9C / Phase 16.29 |
| Windows 11 Enterprise Build 26100, Windows Sandbox: interactive (non-silent) installer wizard | ⚠️ Not tested |
| Second-user interactive GUI login and application launch | ⏳ Pending (Windows Sandbox supports single session only) |
| Windows 10 (physical or virtual desktop hardware) | ⏳ Untested (no physical or VM desktop runs; minimum supported Windows 10 build is undetermined) |
| Windows Server 2022 (`windows-2022`), GitHub Actions CI (`installer-smoke-test.yml`, run `45692834602`): silent install, 20-second startup check, and uninstall | ✅ Passed (automated CI installer smoke-test evidence only; not desktop compatibility evidence) |

Physical host validation (Phase 18.4 on `effdb099`) demonstrated end-to-end functionality for the installed application on **Windows 11 Pro 25H2** (build `26200.9974`) across a 31-minute runtime observation without crashes or unexpected resource growth (`26.24 -> 23.48 MB` working set; not claimed as formal memory-leak proof). In isolated **Windows 11 Enterprise Build 26100 Windows Sandbox** testing (Phase 16.29), installer lifecycle and shortcut directory layout were verified with zero ICE errors, while container WDAC policies halted unsigned execution. Separately, GitHub Actions **Windows Server 2022** (`windows-2022`, `installer-smoke-test.yml`, run `45692834602`) provides automated installer smoke-test evidence (silent install, 20-second startup check, and uninstall), not desktop Windows compatibility evidence. **Windows 10** has not been tested on physical or virtual desktop hardware, and the exact minimum supported Windows 10 build is undetermined. Full details are in the [release notes](RELEASE_NOTES_v0.1.1_PREVIEW.md).

---

## Building from source

### Prerequisites

| Tool | Version |
| :--- | :--- |
| Windows | 64-bit Windows (`x86_64`); desktop runtime validated on Windows 11 Pro 25H2; CI runs on Windows Server 2022 (`windows-2022`) |
| Node.js / npm | CI uses Node **24.15.0** / npm **11.12.1** |
| Rust | MSVC toolchain `x86_64-pc-windows-msvc`. Edition 2024 requires **1.85 or newer**; CI uses **1.99.1**. |
| C++ build tools | Visual Studio 2022 Build Tools with MSVC v143 and a Windows 10/11 SDK |
| WebView2 Runtime | Required to run the app |
| WiX Toolset 3.14 | Only to build the MSI (`tauri build`) |

### Commands

On systems where PowerShell's execution policy blocks `npm`, use `npm.cmd` instead.

```powershell
git clone https://github.com/youssefmanssouri/deskpilot.git
cd deskpilot
npm ci
```

```powershell
# Run the desktop app in development mode (hot reload)
npm run tauri dev
```

```powershell
# Frontend tests
npm test
```

```powershell
# Backend tests
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

```powershell
# Type-check and build the web bundle
npm run build
```

```powershell
# Build the release executable and MSI
npm run tauri -- build --bundles msi
```

> [!NOTE]
> Building from source is appropriate only in environments where you are explicitly permitted to build and execute unsigned software. Locally built binaries are unsigned and are not exempt from Smart App Control, App Control for Business (WDAC), or organizational policies; locally compiled build scripts and test binaries may be blocked. The CI workflow is the reference environment for backend tests.

### Project structure

```text
src/                     React frontend
  components/            Views, inspectors, hooks (+ __tests__)
  lib/ipc/               Typed IPC client and error types (+ __tests__)
src-tauri/
  src/commands/          IPC command handlers
  src/core/              Discovery, identity, launcher, process and system services
  src/platform/windows/  Registry, .lnk, Toolhelp32 and system API access
  src/security/          Input validation
  src/state/             In-memory application state
  src/tray/              System tray
  tests/                 Rust integration tests
  wix/main.wxs           MSI template
docs/                    Architecture notes and screenshots
```

---

## Known limitations

- **Unsigned binaries** — expect SmartScreen warnings; App Control policies may block execution.
- **Windows 10 untested (minimum build undetermined)** — Windows 10 has not been tested on physical or virtual desktop hardware, and Windows 7, 8, 8.1, and ARM64 are outside scope. Physical desktop validation covered **Windows 11 Pro 25H2** (Phase 16.38), **Windows 11 Enterprise Build 26100 Windows Sandbox** (Phase 16.29) tested MSI lifecycle only (execution blocked by container WDAC), and **Windows Server 2022** CI (`installer-smoke-test.yml`) provides automated installer smoke-test evidence only.
- **Third-party app launching** from the catalog was verified on the physical **Windows 11 Pro 25H2** host (`About Java` in Phase 16.38), but was blocked in **Windows 11 Enterprise Build 26100 Windows Sandbox** by container WDAC.
- **v0.1.0 → downgrade risk** — do not run the v0.1.0 MSI over v0.1.1.
- **Leftover data after uninstall** — uninstalling does not remove the JSON files in `%APPDATA%\com.deskpilot.app\` or `%LOCALAPPDATA%\com.deskpilot.app\EBWebView\` (see [Uninstalling](#uninstalling)). Installers newer than v0.2.0 remove the uninstalling user's own `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\DeskPilot` value; other users' values, and any value with v0.2.0 or older, remain unless **Start with Windows** is turned off first.
- **Store/MSIX apps have only been tested by automation.** They are on by default since v0.5; the *Microsoft Store apps* setting turns them off. Automated Windows CI has verified discovery and icons for the packaged Settings app (Windows Server 2022 and 2025) and activation of Settings and Windows Terminal (Windows Server 2025, build 26100, elevated runner). It has **not** been validated on a physical Windows 11 or Windows 10 desktop, for apps such as Calculator or Photos, or from a standard (non-administrator) account. A packaged app's returned process ID can belong to an already-running instance.
- **Availability is a scan-time snapshot**; use **Refresh** after installing or removing software.
- **Process CPU %** is measured between refreshes (share of all logical processors, same definition as Task Manager). The Processes view refreshes every 5 seconds while it is open (paused while the window is hidden), so a process shows `—` for its first few seconds only; processes whose CPU time Windows does not report show `—` permanently. On machines with more than 64 logical processors the percentage may be understated (only the first processor group is counted). The separate *Total CPU time* column remains cumulative.
- **No third-party security audit** and no long-duration stability testing.

---

## Roadmap

Planned, **not implemented**:

Next, in rough order (no dates committed):

- Distribution through **winget** and **Scoop** (hash-verified; the binaries stay unsigned)
- Windows 11 validation of Store apps and Windows 10 test reports ([help wanted](https://github.com/youssefmanssouri/Deskpilot/labels/needs%20windows%20test))
- Cleaner uninstall of the startup entry and local data

There are no plans to buy an Authenticode certificate; see [Unsigned binaries](#unsigned-binaries-smartscreen-and-application-control).

---

## Contributing

We welcome bug reports, environment qualification feedback, and architectural discussions via [GitHub Issues](https://github.com/youssefmanssouri/deskpilot/issues). Please review our [Contribution and Testing Guide](CONTRIBUTING.md) for complete evaluation guidelines and testing checklists.

- **Bug Reports:** Use our [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.md) and include your Windows build number (`winver`), WebView2 runtime status, and exact error messages.
- **Feature Requests:** Use our [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.md) to propose enhancements aligned with DeskPilot's local-first architecture.
- **Local Testing:** Before opening a pull request, run the automated test suites:
  ```bash
  npm test
  cargo test --locked --manifest-path src-tauri/Cargo.toml
  npm run build
  ```
- **Architectural Boundaries:** Keep the security model intact: the frontend must remain an untrusted presentation layer with no direct filesystem or shell access, and application launch requests must remain ID-based.

### Reporting security issues

Please do **not** open a public issue for vulnerabilities. Report them privately as described in [SECURITY.md](SECURITY.md).

---

## Documentation

- [Contribution and testing guide](CONTRIBUTING.md)
- [Release notes — v0.16.0](RELEASE_NOTES_v0.16.0.md)
- [Release notes — v0.15.0](RELEASE_NOTES_v0.15.0.md)
- [Release notes — v0.14.0](RELEASE_NOTES_v0.14.0.md)
- [Release notes — v0.13.0](RELEASE_NOTES_v0.13.0.md)
- [Release notes — v0.12.0](RELEASE_NOTES_v0.12.0.md)
- [Release notes — v0.11.0](RELEASE_NOTES_v0.11.0.md)
- [Release notes — v0.10.0](RELEASE_NOTES_v0.10.0.md)
- [Release notes — v0.9.1](RELEASE_NOTES_v0.9.1.md)
- [Release notes — v0.9.0](RELEASE_NOTES_v0.9.0.md)
- [Release notes — v0.8.0](RELEASE_NOTES_v0.8.0.md)
- [Release notes — v0.7.0](RELEASE_NOTES_v0.7.0.md)
- [Release notes — v0.6.0](RELEASE_NOTES_v0.6.0.md)
- [Release notes — v0.5.0](RELEASE_NOTES_v0.5.0.md)
- [Release notes — v0.4.0](RELEASE_NOTES_v0.4.0.md)
- [Release notes — v0.3.0](RELEASE_NOTES_v0.3.0.md)
- [Release notes — v0.2.0](RELEASE_NOTES_v0.2.0.md)
- [Release notes — v0.1.1 preview](RELEASE_NOTES_v0.1.1_PREVIEW.md)
- [Privacy statement](PRIVACY.md)
- [Security policy](SECURITY.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Third-party notices](NOTICES.md)

## License

[MIT](LICENSE) © 2026 DeskPilot Contributors
