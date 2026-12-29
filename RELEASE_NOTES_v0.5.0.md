# DeskPilot v0.5.0 — Developer Preview

**Status:** draft, not yet published. Unsigned developer preview for Windows x64.

## What's new

- **French.** The whole interface, the quick launcher and the tray menu are available in French. DeskPilot follows the Windows display language; choose English or French yourself in Settings → Appearance → Language.
- **French search.** In French, Windows settings pages are found by French words, with or without accents (`réseau`, `reseau`), and still by English ones.
- **Microsoft Store apps are listed by default.** Calculator, Photos, Terminal and others appear next to your other apps. Turn them off in Settings → Apps.

## Upgrading

The MSI upgrades earlier versions in place. Settings, recent apps, pins and aliases are kept, with one exception: Store apps are turned on once, even if they were off before, because earlier versions saved "off" for everyone. If you turn them off again, that choice is kept.

## Known limitations

- Names of apps, publishers and files are shown as Windows reports them. The installer is in English.
- Store apps can't be started as administrator, and have only been tested by automated Windows CI.
- Unsigned; not yet tested by hand on a Windows desktop; Windows 10 untested.
