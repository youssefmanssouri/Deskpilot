# MSIX Packaging Feasibility Analysis for DeskPilot

**Status:** Recommended **NOT** to adopt MSIX at this stage (keep WiX `.msi` + standalone `.exe`).  
**Application ID:** `com.deskpilot.app` · **Signing Policy:** Unsigned (`NotSigned`, no Authenticode certificate)

---

## 1. Technical & Commercial Evaluation

| Criterion | WiX MSI (Current) | MSIX |
|---|---|---|
| **Tauri 2 Native Support** | Built-in (`tauri build --bundles msi`, custom `wix/main.wxs`, `UpgradeCode` `{0592097C-9336-5C8B-8969-1384F1336E2F}`). | No built-in Tauri 2 MSIX bundler; requires external packaging (`makeappx.exe` / MSIX Packaging Tool) and separate manifest maintenance. |
| **Unsigned / `NotSigned` UX** | Installs cleanly after standard SmartScreen *More info → Run anyway* confirmation once checksum is verified. | **Blocked by Windows:** Windows refuses to install unsigned `.msix` packages unless the user manually imports a self-signed `.cer` into `LocalMachine\TrustedPeople` as Administrator. |
| **Package & Publisher Identity** | Standard MSI `ProductCode` / `UpgradeCode` with flexible publisher metadata. | Requires exact `Publisher` CN matching the signing certificate's Subject DN (or Microsoft Partner Center Store identity). |
| **Filesystem & Registry Isolation** | Unsandboxed Win32 execution: full read access to Start Menu `.lnk` shortcuts, `HKLM`/`HKCU` Uninstall keys, Program Files, and Win32 process enumeration. | Runs inside an AppContainer sandbox with registry/filesystem virtualization unless `runFullTrust` restricted capability is declared (which adds Store review friction and still requires virtualization awareness). |
| **Package Managers** | Supported natively by **Winget** (`InstallerType: wix`) and **Scoop** (via `deskpilot.exe`). | Supported by Winget only when signed or Store-hosted; unsupported by standard Scoop workflows. |
| **WebView2 Handling** | `embedBootstrapper` (`silent: true`) handled automatically by Tauri/WiX. | Requires declaring WebView2 dependency or bundling runtime separately. |

---

## 2. Recommendation

1. **Keep WiX `.msi` + standalone `.exe`** as DeskPilot's primary Windows distribution format while the project remains unsigned (`NotSigned`) and local-first.
2. **Adopt Winget + Scoop** on top of the existing `.msi` and `.exe` release assets (`v0.1.1-preview.3` and upcoming `v0.2.0`) for zero-cost discoverability and repeatable upgrades.
3. **Revisit MSIX only if** DeskPilot either (a) acquires an Authenticode / Azure Trusted Signing certificate and (b) targets Microsoft Store distribution with `runFullTrust` review.
