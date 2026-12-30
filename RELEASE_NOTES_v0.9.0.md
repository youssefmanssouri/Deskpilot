# DeskPilot v0.9.0 — Developer Preview

**Status:** published 2026-12-30. Unsigned developer preview for Windows x64.

## What's new

The quick launcher (`Ctrl+Alt+Space`) does more than open things:

- **Clipboard history.** Type `clip` to see the last 50 texts and pictures you copied. `Enter` pastes one into the app you came from, `Ctrl+P` keeps it, `Delete` removes it. It is off until you say yes.
- **PC commands.** Type `pc`, or just `lock`, `sleep`, `restart`, `shut down`, `sign out`, `mute` or `empty`. Anything that closes your apps or deletes something asks first.
- **Web search.** When nothing on your PC matches, press `Enter` to search the web in your browser. Or go straight to a site: `yt cats`, `map paris`, `w penguin`, `gh tauri`, `g weather`.
- **Settings → Launcher tools.** Turn each one off, choose Google, Bing or DuckDuckGo, and choose apps whose copies are never remembered.

All of it is in English and French.

## Privacy

Copies stay on your PC, in memory, and are forgotten when you quit DeskPilot, except what you keep. Kept items are saved in a file that is not encrypted, so don't keep passwords. Copies that your password manager marks as private are skipped. Web searches are sent by your browser, only when you press `Enter`. See [PRIVACY.md](PRIVACY.md).

## Upgrading

In v0.8.0, press **Update now** on Home. Older versions: install the MSI once by hand. Your settings, pins and flights are kept.

## Known limitations

- DeskPilot can't paste into a program that runs as administrator. The item is still copied, so `Ctrl+V` works there.
- Copied files are not remembered, only texts and pictures.
- Restart, shut down, sign out and sleep are not covered by the automatic tests, because they would stop the test machine.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
