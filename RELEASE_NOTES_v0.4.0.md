# DeskPilot v0.4.0 — Developer Preview

**Status:** not published separately; included in v0.5.0. Unsigned developer preview for Windows x64.

## What's new

- **Find files and folders.** The quick launcher finds items by name in Desktop, Documents, Downloads, Pictures, Music and Videos. `Enter` opens, `Ctrl+Enter` shows the item in its folder.
- **Switch to an open window.** Type part of its title or app name.
- **Open Windows settings.** Type `bluetooth`, `display`, `windows update` and 26 more pages.
- **Run as administrator.** `Ctrl+Shift+Enter` in the launcher, or the button in an app's details. Windows asks for permission first.

## Privacy and security

- File search reads names only, never contents. The list stays in memory and can be turned off in Settings.
- Programs, scripts and shortcuts found by file search are never opened, only shown in their folder.
- Full paths never reach the user interface.

## Upgrading

The MSI upgrades earlier versions in place. Settings, recent apps, pins and aliases are kept.

## Known limitations

- Folders on network drives are not searched. At most 50,000 items and 8 folder levels are read.
- Store apps can't be started as administrator.
- Unsigned; tested by automated Windows CI, not yet by hand on a Windows desktop; Windows 10 untested.
