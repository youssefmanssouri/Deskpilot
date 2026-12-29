# DeskPilot v0.3.0 — Developer Preview

**Status:** not published separately; included in v0.5.0. Unsigned developer preview for Windows x64.

## What's new

- **Pinned apps.** Pin up to 12 apps to Home. They also come first in the quick launcher.
- **Search aliases.** Give an app a short word of your own, such as `ps`, and it becomes the first result for it.
- **Hidden apps.** Hide entries you never use from Home, the app list and search. They stay available under the *Hidden* filter.
- **Calculator in the quick launcher.** Type `12*8`, `(2+3)/4` or `200+10%` and press Enter to copy the result.
- **Processes start sorted by memory**, largest first. Memory and CPU columns sort largest first on the first click.

## Fixed

- **Start menu shortcuts keep their arguments and working folder.** DeskPilot used to start only the program, so entries such as developer command prompts opened the wrong thing. Shortcuts to the same program with different arguments are now separate entries, and shortcuts that use variables such as `%windir%` are found.
- **Search now learns what you open most.** The history kept one entry per app without counting, so frequent use never affected the order. It now counts launches and remembers up to 100 apps.
- **"Needs attention" shows real problems only.** Drivers, runtimes and updates that Windows lists without a program are now *Listed only*. Apps DeskPilot cannot open no longer show an Open button that always failed.

## Since v0.2.0

- App discovery and launching no longer block the window.
- Uninstalling removes the *Start with Windows* entry of the user who uninstalls, when it belongs to that installation.

## Upgrading

The MSI upgrades earlier versions in place. Settings and recent apps in `%APPDATA%\com.deskpilot.app` are kept; launch counts start at one. The new choices are stored in `app-preferences.json` in the same folder. Downgrading is not supported.

## Security and verification

Binaries are **unsigned**. Windows may show an *Unknown publisher* / SmartScreen warning. Verify the MSI against `SHA256SUMS.txt` from the release before installing, and do not bypass organisational security policies.

Shortcut arguments are read by the backend from the shortcut itself. The user interface never sees them and cannot supply its own.

## Known limitations

See README → *Known limitations*. In short: unsigned; tested by automated Windows CI, not yet by hand on a Windows desktop; Windows 10 untested; Store apps experimental.
