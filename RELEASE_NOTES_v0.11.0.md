# DeskPilot v0.11.0 — Developer Preview

**Status:** published 2026-12-31. Unsigned developer preview for Windows x64.

## Fixed

- **`Ctrl+Alt+Space` did nothing when another app had taken it first.** DeskPilot now picks another shortcut that works, tells you on Home, and goes back to `Ctrl+Alt+Space` by itself once it is free.

## What's new

- **Welcome tour.** Pip shows new users the launcher in five steps. See it again from Settings.
- **Install apps by typing.** `install vlc`, or `update` to see which apps have a new version. It uses winget, which comes with Windows 11.
- **File preview.** See the selected picture, PDF or text next to the results. `Space` makes it bigger.
- **Browser bookmarks** of Chrome, Edge, Firefox, Brave and Vivaldi show up in the search.
- **Your websites.** Give a site a word: `amazon desk lamp` searches Amazon.
- **Screenshots.** `screenshot` copies a part of the screen. Add arrows, boxes and text, or hide something, before you copy or save it.
- **Copy text from the screen.** `copy text`, then draw a box around it. Works on pictures and videos too.
- **Colour picker.** `color`, then click anywhere to copy its colour.
- **Many files at once.** The new Files page renames a whole group, or makes pictures smaller or another type. You see every new name first and can undo it.
- **Free disk space.** `clean` shows old downloads, temporary files and the Recycle Bin. It always asks first.
- **Reminders.** `remind me tomorrow at 9 to call mum`.
- **Focus.** `focus 25` puts a small round clock on the screen.
- **Always on top.** `on top` keeps the window you were in above the others.
- **Music.** `music` shows what is playing, with pause and next.
- **Outfits for Pip.** Earn six of them by opening apps from DeskPilot.
- **My week.** A card with your week, to save or share.

All in English and French. Most of them can be turned off in **Settings → Launcher tools**.

## Privacy

Everything stays on your PC, except `install` and `update`: winget needs the internet, and it is only asked after you type one of these words. See [PRIVACY.md](PRIVACY.md).

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept.

## Known limitations

- Reminders and timers ring only while DeskPilot is running (it can stay in the tray). A reminder that was missed rings when DeskPilot opens again.
- Focus can't silence notifications by itself, because Windows gives apps no supported way to do that. It offers a shortcut to **Do not disturb** instead.
- Text recognition needs a Windows language that supports it.
- `music` is not covered by the automatic tests, because the test machine has no player.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
