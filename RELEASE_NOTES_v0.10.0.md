# DeskPilot v0.10.0 — Developer Preview

**Status:** published 2026-12-30. Unsigned developer preview for Windows x64.

## What's new

Twelve new things in the quick launcher (`Ctrl+Alt+Space`):

- **Actions.** Press `Tab` on a result to see everything you can do with it: run as administrator, show in its folder, copy the file or its path, pin, hide.
- **Workspaces.** Type `work` and all your work apps and folders open. Choose the word and the apps in Settings.
- **Saved text.** Type `mail` to paste your email address, or any text you write often.
- **Conversions.** `10 km in miles`, `70 kg in lb`, `30 °C in °F`, `2 GB in MB`, `90 min in hours`.
- **Move windows.** `left`, `right`, `top`, `bottom`, `centre`, `full`, `left third`, `next screen`, or `move` to see them all.
- **Emoji.** `:happy` finds emoji by name and `Enter` pastes one.
- **Timers.** `timer 10 min tea`. Pip tells you when time is up.
- **Notes.** `note buy a birthday card` saves it, `note` lists them.
- **Link to phone.** `qr` shows the last link you copied as a QR code.
- **Volume and brightness.** `volume 40`, `brightness 75`, or change them with the arrow keys.
- **This PC.** `battery`, `space` and `ip`.
- **Time, dates and passwords.** `time in tokyo`, `days until 14 july`, `today + 45 days`, `password 20`.

All of it works offline, in English and French, and can be turned off in **Settings → Launcher tools**.

## Privacy

Saved texts, workspaces and notes stay on your PC, in a file that is not encrypted, so don't save passwords there. QR codes and passwords are made on your PC. See [PRIVACY.md](PRIVACY.md).

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept.

## Known limitations

- Timers ring only while DeskPilot is running (it can stay in the tray), and end when you quit it.
- Brightness can't be changed on every external screen. Volume and brightness are not covered by the automatic tests, because the test machine has no speakers or adjustable screen.
- DeskPilot can't move the windows of a program that runs as administrator, or paste into it.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
