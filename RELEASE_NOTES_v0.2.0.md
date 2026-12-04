# DeskPilot v0.2.0 — Developer Preview

**Status:** draft, not yet published. Unsigned developer preview for Windows x64.

## What's new

- **Microsoft Store apps (experimental, off by default).** *Settings → Apps → Microsoft Store apps (experimental).* Lists packaged apps from the Shell `AppsFolder` and starts them with Windows' app activation manager: no shell commands, no subprocesses, no administrator rights. Verified by Windows CI for the Settings app and Windows Terminal on Windows Server 2022/2025. **Not yet validated** on a physical Windows 11 or Windows 10 desktop, for Calculator or Photos, or from a standard account; help wanted in [#48](https://github.com/youssefmanssouri/Deskpilot/issues/48).
- **Better search** in the Apps view and the quick launcher: word starts and camelCase words (`shell` → PowerShell), acronyms (`vsc` → Visual Studio Code), accent-insensitive matching, bounded typo tolerance for 3+ letters. Ties go to apps you launch more often (local history only).
- **Current CPU % per process.** New sortable *CPU* column and *CPU now* tile, measured between refreshes as a share of all logical processors. *Total CPU time* is unchanged. Monitoring stays read-only.

## Under the hood

- New direct dependency `windows = "=0.62.2"`, already compiled into DeskPilot through Tauri; no new third-party crates.
- Dependency updates: Tauri 2.12.7, Vite, Vitest, TypeScript 7, GitHub Actions v7.
- Community files: pull request template, Code of Conduct, issue forms, contributor guide; `SECURITY.md` corrected to match the code.

## Upgrading

The MSI upgrades v0.1.1 in place; settings and launch history in `%APPDATA%\com.deskpilot.app` are kept. Downgrading is not supported.

## Security and verification

Binaries are **unsigned**. Windows may show an *Unknown publisher* / SmartScreen warning. Verify the MSI against `SHA256SUMS.txt` from the release before installing, and do not bypass organisational security policies. See the README sections *Release status* and *Unsigned binaries*.

## Known limitations

See README → *Known limitations*. In short: unsigned; Windows 10 untested; Store apps experimental; CPU % shows `—` until a process's second refresh; uninstall leaves local data and an enabled startup entry ([#50](https://github.com/youssefmanssouri/Deskpilot/issues/50)).
