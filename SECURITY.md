# Security Policy

DeskPilot is designed from the ground up as a security-conscious desktop command center. Because the application interacts with operating system facilities, file manipulation, and process launching, security boundaries are enforced as architectural guarantees rather than developer conventions.

---

## Core Security Invariant

> **Frontend requests are never treated as authorization to perform arbitrary operating-system actions.**

The user interface layer is an untrusted presentation layer. Every request crossing the Tauri IPC boundary must represent a discrete, validated high-level domain intent. The backend Rust kernel alone owns authorization, path canonicalization, pre-flight safety checks, and execution boundaries.

---

## Core Security Principles

### 1. Principle of Least Privilege
The frontend user interface (React running inside Windows WebView2) is treated as an untrusted or semi-trusted environment. It is never granted wildcard or blanket OS privileges. Generic Tauri filesystem, process, and shell access plugins are disabled by default.

### 2. Zero Shell Invocation
DeskPilot never invokes command interpreters (`cmd.exe /c`, `powershell.exe -Command`, or bash) to launch applications or execute system actions. Win32 apps are started with Rust's `std::process::Command` (which calls `CreateProcessW`) using the validated executable path. When the entry comes from a Start menu shortcut, the arguments and local working folder stored in that shortcut are used, as Windows does; otherwise there are no arguments and the working directory is the executable's own folder. They are read by the backend, are never sent to the frontend, and cannot be supplied by it. A shortcut whose arguments cannot be read is not launched. If a shortcut itself points to a program such as `cmd.exe` (for example a developer command prompt), that program is started directly, like any other target. Packaged (Microsoft Store) apps are started with `IApplicationActivationManager::ActivateApplication`. Neither path uses shell strings, `explorer.exe` or `shell:` URIs.

The Windows function `ShellExecuteExW` is used in four cases only, always with a value the backend chose itself:

- **Documents and folders found by file search.** The item must have been returned by a search, still exist, and still resolve to a place inside a searched folder on a local drive. Programs, scripts, shortcuts and other types that can run code are refused, using DeskPilot's own list and Windows' `AssocIsDangerous`; they can only be shown in their folder.
- **Windows settings pages** from a fixed list of `ms-settings:` addresses.
- **"Run as administrator"**, with the same validated target, arguments and folder as a normal launch. Windows asks the user for permission; DeskPilot never elevates itself. Store apps are refused.
- **Web searches.** The UI sends a site ID and the typed words. The backend picks one of its fixed `https://` addresses and appends the words percent-encoded (`core/web_search.rs`), so they cannot change the site or start anything else. The default browser opens the address.

**PC commands** (lock, sleep, restart, shut down, sign out, mute, empty the recycle bin) are a fixed list of direct Windows calls (`core/pc_commands.rs`, `platform/windows/power.rs`). The backend refuses commands that close apps or delete something unless they were confirmed, and never forces apps to close. They can be switched off in Settings.

**Saved texts, workspaces and quick tools** follow the same rule. A folder can only be added to a workspace through Windows' own folder dialog, and the UI gets its ID and name, never its path. Window layouts, volume and brightness are fixed lists of direct Windows calls; a window's handle is checked against the open windows before it is moved. Only emoji can be sent as text to paste; saved texts are pasted by ID. Paths copied from the actions menu go from the backend straight to the clipboard.

**Clipboard history** is off by default. The UI receives IDs, short previews and thumbnails; full contents stay in the backend. Copies marked private by their program are never read. When an item is pasted, DeskPilot presses Ctrl+V only after the window the user came from is in front again. See [PRIVACY.md](PRIVACY.md) for what is stored.

### 3. Strongly Typed Domain IPC Boundaries
Communication between the frontend and Rust core goes through a fixed set of Tauri commands (for example `launch_application(applicationId)`). The frontend sends opaque catalog IDs (`app_` followed by 32 lowercase hex characters), never executable paths or commands. The backend validates every ID with `security::InputGuard` and resolves it against its own in-memory catalog; anything the frontend sends is treated as untrusted. Payloads are typed with Serde in Rust and TypeScript types in the frontend.

### 4. Path and Launch Target Guards
The frontend never supplies filesystem paths. Paths come only from discovery (registry and Start Menu) and are still treated as untrusted. Before launching, `ApplicationLauncherService` lexically rejects UNC, device and NT namespace paths and non-`.exe` targets, then canonicalizes the path (`std::fs::canonicalize`), re-checks the canonical prefix and extension, and refuses executables in temporary folders or `Downloads`. File and window results use opaque IDs too (`file_` and `win_`); a window ID is matched against the windows that are open at that moment. Catalog IDs are rejected if they contain null bytes, path separators or `..`. Packaged-app identifiers (AUMIDs) must match `Family_PublisherId!AppId` exactly (`InputGuard::validate_packaged_aumid`).

### 5. Bounded State Mutation & Isolation Safeguards
DeskPilot avoids unconstrained filesystem modifications. The v0.1.1 preview application does not perform destructive file manipulations (such as arbitrary file deletion, renaming, or task killing). Persistent application data is stored in discrete, schema-bounded local JSON files (`settings.json`, `launch-history.json` and `app-preferences.json`) under the user's application profile (`%APPDATA%\com.deskpilot.app\`), plus the clipboard items the user chose to keep under `%LOCALAPPDATA%\com.deskpilot.app\clipboard\`, with defensive write routines that prevent corruption. In addition, an optional per-user startup registry value at `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` is created only when the user explicitly enables startup behavior (it does not exist by default).

### 6. Local-First Architecture & Network Behavior Disclosures
DeskPilot is architected as a local-first utility. Its only network access is the update check, winget and the optional online answers of Ask Pip, described below; web searches are opened in, and sent by, the user's browser. Persistent application data is confined to local schema-bounded JSON files (`settings.json`, `launch-history.json` and `app-preferences.json` in `%APPDATA%\com.deskpilot.app\`; `screen-time.json`, `battery-use.json`, `update-notices.json`, `reminders.json`, `security-check.json` and saved launcher items in `%LOCALAPPDATA%\com.deskpilot.app\`) in the active user's profile and, only if explicitly enabled by the user, the optional per-user startup registry value at `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`. Network disclosures are categorized as follows:

- **Source-Code Inspection:** Static inspection of DeskPilot's application codebase (Rust core and React web assets) identified no application-level telemetry engines, analytics trackers or crash reporters. The one HTTP client (`src-tauri/src/platform/windows/updater.rs`) is used for updates and, if switched on, for Ask Pip. This is a source-inspection finding, not proof of runtime behavior or a universal guarantee across all execution conditions or platform dependencies.
- **In-App Updates (v0.8.0 and later):** DeskPilot reads `build-manifest.json` from its latest GitHub release over HTTPS (WinHTTP, Windows' own certificate checks), when it opens and every few hours while it runs unless switched off (once a day in v0.8.0 and v0.9.0). The address is fixed in the backend and the UI cannot supply an address, file or version to install. An update is only accepted if its version is newer, and it is only run if the installer's size and SHA-256 match the manifest; the file is locked against changes between that check and the start of Windows Installer, which asks for permission itself. The installer and its checksum come from the same GitHub release and are not code-signed, so this protects against damaged or swapped downloads, not against a compromised GitHub account.
- **winget (v0.11.0 and later):** *Install apps by typing* starts `winget.exe` from the user's `WindowsApps` folder directly, without a shell, with fixed arguments and only the `winget` source. Search words that look like an option are refused. Only an app that a search showed in this session can be installed, by its exact identifier and after a confirmation. winget checks the SHA-256 of each installer against its catalog; DeskPilot does not check the apps themselves.
- **Automatic winget checks (v0.14.0 and later):** unless switched off, DeskPilot runs `winget upgrade` with the same fixed arguments every few hours, to tell which apps have a newer version. It never installs an update by itself: that takes a click on one app.
- **Uninstalling (v0.14.0 and later):** DeskPilot starts the uninstaller that the app itself registered in Windows, only after a confirmation and only for an app in its own list; the UI passes an identifier, never a path or command. Programs that could run something else (script hosts, command interpreters), network paths and anything that is not an `.exe` or a Windows Installer product are refused. The uninstaller is always shown, never silent, and Windows asks for permission itself. DeskPilot deletes no files.
- **Virus check (v0.15.0 and later):** DeskPilot starts Microsoft Defender's own `MpCmdRun.exe` from its installed folder, without a shell and with fixed arguments. The UI can only ask for a quick check, a check of the whole PC or Windows' own dialog to choose files; it never supplies a path. A harmful file is removed only after a confirmation, by an identifier the backend gave it. Microsoft Defender puts it in quarantine first. If the file is still there, it is checked once more and deleted only if it is a plain file that is still reported as harmful; archives are never deleted. DeskPilot changes no setting of Microsoft Defender and adds no exclusions.
- **Closing apps (v0.15.0 and later):** DeskPilot can ask an app to close, with the same message as its own X button (`WM_CLOSE`), when the user presses the button for it or has turned on *Close unused apps*, which is off by default. It never ends a process: an app that asks to save, or doesn't answer, stays open. Apps of Windows itself, remote-control and virtual-machine apps, apps that run a server or script, and apps that work, play sound or fill the screen are never closed automatically.
- **Ask Pip (v0.16.0 and later):** online answers are off by default. The address of the service is fixed in the backend, which also decides what is sent; the UI can only supply the question and earlier messages, limited in length. Answers are shown as plain text, never as HTML, and can only offer to open one of DeskPilot's own pages. The service (`services/ask-pip`) holds no key inside the app, refuses requests from web pages, limits requests per minute and per day, and keeps no questions.
- **Proof of origin (v0.16.0 and later):** release files have a build attestation signed through GitHub. Check it with `gh attestation verify <file> --repo youssefmanssouri/Deskpilot`.
- **Empirical Runtime Observations:** Before v0.8.0, during documented physical Windows 11 testing workloads and soak monitoring (Phase 16.38), no active TCP/UDP listening sockets or remote socket connections were observed from the DeskPilot desktop process. These findings represent empirical observations from specific tested workloads and configurations, not an exhaustive guarantee across all execution conditions, Windows environments, or network configurations.
- **Independent Platform Components:** Certain system components operate independently outside DeskPilot's own application code:
  - The Microsoft Edge WebView2 runtime is an independently managed platform component under Windows and Microsoft Edge. It may initiate its own network connections under Microsoft's policies, and stores profile data locally in `%LOCALAPPDATA%\com.deskpilot.app\EBWebView`.
  - The MSI installer embeds Microsoft's WebView2 bootstrapper and, per the installer configuration, invokes it only when an existing WebView2 runtime installation is not detected; runtime installation and any associated network activity are managed by that bootstrapper.
  - Third-party applications launched through DeskPilot run as independent operating-system processes with their own permissions and network behavior.

### 7. Dependency & Supply Chain Integrity
Lockfiles (`package-lock.json` and `Cargo.lock`) are committed, and CI installs with `npm ci` and `cargo --locked`. Dependabot proposes updates weekly; every pull request runs dependency review, OSV-Scanner, CodeQL, Semgrep and Gitleaks. GitHub Actions are pinned to full commit SHAs. The release workflow refuses to build if either lockfile differs from the pinned, reviewed version.

### 8. Application Discovery & Metadata Trust Boundaries
Application discovery interacts with external Windows state (registry hives and Start Menu filesystem hierarchies). All discovered data is treated as untrusted:
- **Zero Execution Policy:** Discovered binaries, registry strings (`UninstallString`, `DisplayIcon`), and `.lnk` shortcuts are NEVER executed or passed to the shell during discovery.
- **Safe Binary Parsing:** Shell link files (`.lnk`) are parsed using an isolated binary parser that reads raw LinkInfo headers without instantiating COM or triggering Windows shell handlers.
- **Packaged apps:** With the *Microsoft Store apps* setting on (the default since v0.5), DeskPilot also reads the Shell `AppsFolder` through COM (names, AppUserModelIDs, icons). Nothing is executed during this scan, and entries without a valid packaged AUMID are ignored.
- **Path and Machine Data Omission:** Internal executable paths, install directories, and user profile paths are retained only within the privileged Rust domain; they are never transmitted to the frontend in `ApplicationDto`.
- **Resilience Against Malformed Data:** Registry entries with corrupt types, missing fields, or oversized buffers are handled gracefully without aborting the discovery scan.
- **Partial Failure Transparency:** Inaccessible registry subkeys or filesystem folders are reported as non-fatal warnings in `partialFailures`, preventing silent failure states.

---

## Reporting a Vulnerability

If you discover a security vulnerability in DeskPilot, please report it privately:

1. **Do not disclose the issue publicly** in GitHub issues, discussions or social media.
2. Send a description, reproduction steps and, if possible, a proof of concept to the maintainer through the contact details on [youssefmanssouri.site](https://www.youssefmanssouri.site). If GitHub's private vulnerability reporting is enabled for this repository, you can use [Report a vulnerability](https://github.com/youssefmanssouri/Deskpilot/security/advisories/new) instead.
3. DeskPilot is maintained by one person. Reports are handled on a best-effort basis: you will get an acknowledgement, a fix will be coordinated with you, and you will be credited in the release notes unless you prefer otherwise.
