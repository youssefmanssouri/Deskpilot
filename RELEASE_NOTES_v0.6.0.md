# DeskPilot v0.6.0 — Developer Preview

**Status:** draft, not yet published. Unsigned developer preview for Windows x64.

## What's new

- **Meet Pip, your co-pilot.** A small penguin pilot on Home. The sky follows the time of day, and Pip reacts to your PC: sweating when the processor is busy, weighed down when memory is almost full, asleep at night. Click Pip to say hi.
- **Pip points out what matters.** When the PC is under pressure, Pip names the program using the most processor time or memory and opens Processes filtered to it. Pip also warns when a drive is at least 90% full.
- **Suggestions at the right time.** After you have opened an app around the same hour at least three times, Pip offers to open it. "Not now" hides a tip until DeskPilot restarts.
- **Pilot ranks.** Every app opened from DeskPilot counts as a flight, from Cadet to Legend. Clearing recent apps resets the count.
- **Fixed:** apps opened from the quick launcher now appear on Home when you return to it, without restarting DeskPilot.

Pip can be turned off in Settings → Appearance, and stays still when Windows animations are off.

## Privacy

To suggest apps, the launch history now also keeps a count for each hour of the day. It holds no dates, stays on this PC, and is deleted with the rest of the history. See [PRIVACY.md](PRIVACY.md).

## Upgrading

The MSI upgrades earlier versions in place. Settings, recent apps, pins and aliases are kept.

## Known limitations

- Pip's tips have been tested with sample data, not yet on a busy Windows PC.
- Processor use is measured between two readings, so Pip takes a few seconds to name a program.
- Unsigned; not yet tested by hand on a Windows desktop; Windows 10 untested.
