# DeskPilot — Organic Growth, Positioning & Distribution Strategy

## 1. Product Positioning Statement
> **For privacy-conscious Windows power users and developers** who want fast app launching and transparent system insight without background bloat or cloud telemetry, **DeskPilot** is a **local-first Windows desktop command center** (Tauri 2, Rust, React) that delivers instant `Ctrl+Alt+Space` app search, a strictly read-only process monitor, and live CPU/memory/disk telemetry in a ~4.3 MiB installer with zero network requests.

---

## 2. README & Discoverability Assessment
- **Current README (`main` `2c939f7`):** Strong product-first opening, clear badges, honest unsigned preview notice, architecture & privacy documentation.
- **Recommended Enhancements (included in PR):**
  - Document **Package Manager status** (Winget & Scoop manifests prepared in `distribution/`, pending `v0.2.0` / owner submission approval).
  - Add a **Quick Troubleshooting** reference (`Ctrl+Alt+Space` conflict, SmartScreen verification, WebView2 availability, Smart App Control / WDAC).
- **GitHub Topics:** Already well-populated (`application-launcher`, `deskpilot`, `local-first`, `open-source`, `privacy-focused`, `react`, `rust`, `system-monitoring`, `tauri`, `windows`). Consider adding `winget` and `scoop` once manifests are published.

---

## 3. Release Announcement Draft (`v0.2.0` / Preview)

**Title:** DeskPilot — Local-First Windows Command Center (Zero Telemetry, Open Source)

**Body:**
DeskPilot is an open-source, MIT-licensed Windows desktop utility built with Tauri 2, Rust, and React.
- **Quick Launcher (`Ctrl+Alt+Space`):** Search and launch Win32 and Microsoft Store apps with fuzzy ranking.
- **Read-Only Process Monitor:** Inspect running processes and per-process CPU/memory without termination/mutation risk.
- **Local-First & Zero Telemetry:** Zero network requests, zero accounts, three plain local JSON files for settings, history and app choices.
- **Verifiable Builds:** Published with `SHA256SUMS.txt` and `build-manifest.json` from GitHub Actions.
- **Honest Preview Notice:** Developer Preview builds are currently unsigned (`NotSigned`). Always verify the SHA-256 checksum before running.

---

## 4. Short LinkedIn Announcement Draft
> I built **DeskPilot**, a lightweight, local-first Windows command center written in **Tauri 2, Rust, and React**.
>
> One shortcut (`Ctrl+Alt+Space`) searches and launches installed Windows apps, alongside a strictly read-only process and resource monitor — with **zero telemetry, zero accounts, and zero network calls** in a ~4.3 MiB MSI installer.
>
> Open source (MIT) with reproducible checksums (`SHA256SUMS.txt`), automated Windows MSI smoke tests, and CodeQL/Semgrep/OSV-Scanner checks on every build.
>
> Try the preview or inspect the source: https://deskpilot.youssefmanssouri.site

---

## 5. Screenshot & Demonstration Plan
1. Keep the 6 real WebP captures already synced with the website (`home-dark`, `home-light`, `launcher`, `launcher-card`, `apps`, `settings`) and add a **15-second 60fps MP4/GIF** on a clean Windows 11 desktop showing:
   - `Ctrl+Alt+Space` -> typing 3 letters -> `Enter` launch
   - Switching to Process Monitor -> filtering -> inspecting details
   - Opening Settings -> changing hotkey & theme.
2. Replace `TODO(T12)` in `README.md` once recorded on physical Windows 11 hardware.

---

## 6. Distribution Submission Checklist (Requires Owner Approval)
- [ ] Approve and merge `feat/distribution-winget-scoop-prep` PR on `youssefmanssouri/Deskpilot`.
- [ ] Merge `v0.2.0` release prep (after Rust version-test fix) and run `Build Release Windows MSI` (`workflow_dispatch`).
- [ ] Explicitly approve publishing GitHub Release (`v0.2.0`) and updating `distribution/winget/*` & `distribution/scoop/deskpilot.json` with the `v0.2.0` SHA-256s.
- [ ] Submit Winget PR to `microsoft/winget-pkgs` (`wingetcreate submit` or PR under `manifests/y/YoussefManssouri/DeskPilot/`).
- [ ] Create/push Scoop bucket repo `youssefmanssouri/scoop-bucket` with `bucket/deskpilot.json` (and later graduate to `ScoopInstaller/Extras` once popularity criteria are met).
- [ ] Merge `deskpilot-website` PR updating Download/Docs/Package Managers & removing stale `0.1.0` MSI binary.
