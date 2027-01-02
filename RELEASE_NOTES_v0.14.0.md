# DeskPilot v0.14.0 — Developer Preview

**Status:** published 2027-01-02. Unsigned developer preview for Windows x64.

## What's new

- **Uninstall apps.** App details now have an **Uninstall** button, except for DeskPilot itself, parts of Windows and apps without an uninstaller. It asks first, then opens the app's own uninstaller. For Microsoft Store apps it opens the list of installed apps in Windows.
- **How big each app is.** The Apps page shows sizes in MB or GB. Click **Size** to see the biggest first.
- **Screen time.** See how long each app was in front today and over the last 7 days, with a word from Pip.
- **Update notifications.** Windows tells you when there is a new DeskPilot, and at most once a day when your other apps have updates. Apps with an update are marked, and you update them one by one.
- **The opening always plays.** Also when **Animation effects** are off in Windows. You can switch it off in Settings.

Everything is in English and French, and each part has its own switch in **Settings** (sizes and Uninstall are always there).

## Good to know

- Screen time is counted only while DeskPilot runs, also in the tray. It starts at zero, stays on this PC, and is deleted when you turn it off.
- To find updates, DeskPilot asks winget, which comes with Windows, every few hours. Nothing is updated by itself. Turn it off in **Settings > Updates**.
- A dash means that the size is not known.
- DeskPilot deletes no files itself when you uninstall an app.

## Fixed

- In a narrow window, the list on the Apps page collapsed.
- A saved text or emoji pasted from the quick launcher could get lost.

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept.

## Known limitations

- Some updates that winget lists are parts of Windows or tools, not apps you open.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
