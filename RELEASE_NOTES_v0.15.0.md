# DeskPilot v0.15.0 — Developer Preview

**Status:** published 2027-01-02. Unsigned developer preview for Windows x64.

## What's new

- **Virus check.** The new **Security** page checks running apps, your folders and USB drives with Microsoft Defender, the antivirus that comes with Windows. You can also check the whole PC, or files and folders you choose. Windows tells you when a harmful file lands in your Downloads folder.
- **Battery.** The new **Battery** page ranks your apps by how much battery they used, today and over the last 7 days. Windows tells you, at most once a day, when one app uses a lot.
- **Storage reminder.** Windows tells you, at most once a day, when a drive is almost full, with a button to free up space. You choose the limit.
- **Close apps you don't use.** Off until you turn it on. It closes apps you did not use for 2, 4 or 8 hours. Windows tells you 10 minutes before, and you can keep them open.

Everything is in English and French, and has its own switch in **Settings**.

## Good to know

- Microsoft Defender decides what is harmful. DeskPilot is not an antivirus of its own, and like any check it can miss things.
- A harmful file is removed only after you confirm.
- Battery use is an estimate, counted only while DeskPilot runs and the PC is on battery. It stays on this PC.
- Apps that download, play sound or fill the screen are not closed, and you can choose apps that always stay open. An app with unsaved work can ask you first. A browser may not reopen its tabs.

## Fixed

- The time you spend in File Explorer was counted for another app in some cases.
- The opening animation was sometimes skipped when Windows was slow to show the window.

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept.

## Known limitations

- The virus check needs Microsoft Defender. It does not work when another antivirus has replaced it.
- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
