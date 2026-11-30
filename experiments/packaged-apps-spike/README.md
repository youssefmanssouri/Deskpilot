# T3 spike — packaged-app discovery & launch (throwaway)

**Not part of DeskPilot.** Standalone crate (own `[workspace]`), not referenced by `src-tauri`, `package.json` or any CI workflow. Delete the folder to remove it.

What it does (Windows only, no PowerShell, no subprocesses):
1. Enumerates the Shell `AppsFolder` (`SHGetKnownFolderItem(FOLDERID_AppsFolder)` → `IEnumShellItems`), reading display name, `PKEY_AppUserModel_ID` and parsing name. Timed N times.
2. Resolves 32 px icons via `IShellItemImageFactory::GetImage(SIIGBF_ICONONLY)`.
3. Comparison: WinRT `PackageManager.FindPackagesByUserSecurityId("")` → `Package.GetAppListEntries()`.
4. With `--launch` only: `IApplicationActivationManager::ActivateApplication` for Calculator, Settings, Windows Terminal, Photos, plus a well-formed-but-not-installed AUMID failure case.
5. Records Windows build, edition, and whether the process is elevated.

## Run on Windows 11 (normal, **non-administrator** terminal)
Prerequisites: the Rust MSVC toolchain you already use for DeskPilot.

```powershell
cd experiments\packaged-apps-spike
cargo test                                   # portable unit tests
cargo run --release                          # discovery + icons + comparison, launches nothing
cargo run --release -- --launch              # also opens the 4 apps (close them afterwards)
cargo run --release -- --launch --iterations 10
```

Check the output line `"elevated":false`. If it says `true`, rerun from a non-admin terminal.
Optional second pass: run once from an **elevated** terminal with `--launch` to record the elevated failure mode.

Outputs in the current folder:
- `spike-report.json` — environment, timings, counts, per-target results (safe to share).
- `spike-apps.tsv` — **every app name/AUMID on your PC**; review before sharing.

Measure binary size impact (optional): `cargo build --release` and note the size of `target\release\packaged-apps-spike.exe`.
