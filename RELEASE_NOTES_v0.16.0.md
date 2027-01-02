# DeskPilot v0.16.0 — Developer Preview

**Status:** published 2027-01-02. Unsigned developer preview for Windows x64.

## What's new

- **Ask Pip.** A new page where Pip answers your questions about DeskPilot, in English and French, and opens the right page for you. It answers from a guide on your PC, without internet.
- **Online answers, if you want them.** Off until you turn them on in **Settings → Ask Pip**. Pip then understands any question, in any language. There is a limit of questions per day for everyone together; when it is reached, Pip uses the guide again.
- **See what is already open.** Open apps are marked in **Apps**, with a filter for only those. When you open one again, DeskPilot asks whether to switch to it or open another window. You can choose one answer for always in **Settings**. In the quick launcher, `Enter` switches and `Ctrl+Enter` opens another window.

## Good to know

- With online answers, your question and the last messages of the chat go to Pip's service, which runs on Cloudflare. If you allow it, so does which settings are on. Your files, apps and history are never sent, and the service stores nothing. An online answer can be wrong.
- The chat is gone when you close DeskPilot.

## Fixed

- The opening animation could be skipped when the window appeared at a certain moment.
- Switching to an open window could do nothing when Windows refused the first request.

## Security

- Updated the library that reads data from the internet (`serde_json`), which had three known flaws.
- The downloads now have a signed proof that they were built from this repository: `gh attestation verify <file> --repo youssefmanssouri/Deskpilot`.

## Upgrading

In v0.8.0 or later, press **Update now** on Home. Your settings, pins and flights are kept.

## Known limitations

- Unsigned; not yet tested by hand on a Windows desktop. Windows 10 is untested.
