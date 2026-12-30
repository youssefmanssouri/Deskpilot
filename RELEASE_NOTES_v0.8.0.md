# DeskPilot v0.8.0 — Developer Preview

**Status:** draft, not yet published. Unsigned developer preview for Windows x64.

## What's new

- **Updates inside the app.** Home tells you when a new version is ready. Press **Update now**: DeskPilot downloads it (about 5 MB), checks it, installs it and opens again, with your settings, pins and flights kept. Windows asks for permission once.
- **Settings → Updates.** Check now, or turn the daily check off.
- **Fixed:** an app clicked while the list was still loading could lose its selection.

## Privacy

DeskPilot now uses the internet for one thing: once a day it asks GitHub for the latest version number. Nothing about you or your PC is sent, though GitHub sees your IP address as with any download. Turn it off in Settings → Updates. See [PRIVACY.md](PRIVACY.md).

## Upgrading

Install this version by hand one last time: v0.7.0 and older can't update themselves. The MSI upgrades them in place and keeps your settings. Later versions arrive through the app.

## Known limitations

- If you answer No when Windows asks for permission, nothing changes, but DeskPilot stays closed. Open it again from the Start menu.
- Only the installed version updates itself. The standalone `deskpilot.exe` and Scoop copies open the download page instead.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
