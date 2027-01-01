# DeskPilot v0.12.0 — Developer Preview

**Status:** published 2027-01-01. Unsigned developer preview for Windows x64.

## What's new

- **Free up space.** The Files page shows how full drive C: is and what fills it: old downloads, your biggest files, temporary files and the Recycle Bin. You choose the files, and they go to the Recycle Bin. It asks before it deletes anything for good.
- **Real icons for more apps.** When a program has no icon of its own, DeskPilot uses the one Windows lists for it, for example for Git and Node.js.

## Fixed

- **A full drive led to a page where you could do nothing about it.** For drive C:, Pip and Home now open **Free up space**.
- **Some apps were listed twice,** because Windows lists them under two names or also starts them with Windows.
- **"Need attention" on Home** now counts full drives too.
- **Pages** open at the top instead of where the last page was scrolled to.
- **The quick launcher** keeps the first result selected until you move the mouse.

All in English and French.

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept. If you pinned or renamed the second entry of an app that was listed twice, do it again on the one that stays.

## Known limitations

- Apps for which Windows lists no icon still show their initials.
- Free up space looks at drive C:, and for your own files only in Desktop, Documents, Downloads, Pictures, Music and Videos.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
