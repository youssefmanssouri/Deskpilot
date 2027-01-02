# DeskPilot Privacy Statement

DeskPilot is engineered as a local-first Windows command center and desktop utility. This document outlines the architectural data-handling boundaries of DeskPilot, distinguishing application-managed operations from underlying platform runtime, installer, and operating system behaviors.

> **Key Operating Principle:**  
> "DeskPilot's core functionality does not require an active internet connection after installation. Windows, WebView2, the installer, and applications launched by the user may independently perform network activity."

---

## 1. DeskPilot Application Core

### File Names and Open Windows
- When **Find files and folders** is on (the default), DeskPilot reads the names, locations and modification times of items in Desktop, Documents, Downloads, Pictures, Music and Videos when the quick launcher opens. Searching never reads what is in the files. The list exists only in memory, is never written to disk or sent anywhere, and is deleted when you turn the setting off or quit.
- When the quick launcher opens, DeskPilot reads the titles and program names of open windows so you can switch to them. They are kept only in memory and never stored.

- When **File preview** is on (the default), DeskPilot reads the one file you selected in the results, to show its picture, first page or first lines. It is read on your PC, is not stored, and files kept only online are not downloaded for it.
- When **Browser bookmarks** is on (the default), DeskPilot reads the bookmark files of Chrome, Edge, Firefox, Brave and Vivaldi on your PC. Names and addresses are kept only in memory and never sent. Passwords, history and cookies are not read.

### In-Memory Application State
- In the audited application codebase (including application discovery, search indexing, launcher execution, process management, system monitoring, and system tray lifecycle), all application runtime state (indexed application catalog entries, active process cache, and system metrics) is held exclusively in volatile host memory (`AppState` guarded by standard concurrency primitives).
- Source inspection of the application codebase confirms that these application subsystems implement no database persistence (such as SQLite) and no disk-based log files. The only files DeskPilot writes are the local launch history, the app choices, the settings file, the screen time and battery use of the last 7 days, notes of the last notifications and the last virus check and, only if you use them, the kept clipboard items and the saved texts, workspaces and notes described below.
- Session indices and in-memory caches are discarded when the application process terminates.

### Local Launch History ("Recent apps")
- After an application launches successfully, DeskPilot records it so the Home view can show recently opened apps.
- Each entry contains only the application's catalog identifier (`app_` followed by 32 hexadecimal characters), its display name, the time it was last opened, how many times DeskPilot opened it, and a count for each hour of the day (0 to 23) so Pip, the co-pilot on Home, can suggest an app at its usual time. The hour counts hold no dates. No executable paths, arguments, working directories, or usernames are stored.
- At most 100 entries are kept, newest first, one per application.
- The history is stored in a single file, `launch-history.json`, in DeskPilot's application data folder (on Windows: `%APPDATA%\com.deskpilot.app\`). It never leaves the machine.
- The **Clear** button in the Recent apps section deletes all entries from memory and from the file. Deleting the file manually has the same effect; a missing or damaged file is treated as an empty history.
- History can be turned off in **Settings → Privacy → Remember recent apps**. Turning it off stops recording and deletes the existing list.

### Screen Time (since v0.14.0, on by default)
- While DeskPilot runs, also in the tray, it looks every few seconds at which app is in front and adds up the seconds per app and per day. It pauses while the PC is locked and when you have been away for a few minutes.
- Only the app's catalog identifier (`app_` and 32 characters), the day and the number of seconds are stored, for the last 7 days, in `screen-time.json` in `%LOCALAPPDATA%\com.deskpilot.app\`. Window titles, websites, documents and what you type are not recorded, and programs that are not in your Apps list are not counted. Nothing is sent anywhere.
- Turn it off in **Settings → Privacy → Screen time**. That stops counting and deletes what was counted.

### Battery Use per App (since v0.15.0, on by default)
- While DeskPilot runs and the PC is on battery, it looks once a minute at how much processor time each program used and how much charge the battery lost, and estimates each app's share.
- Only the app's catalog identifier, the day and that share are stored, for the last 7 days, in `battery-use.json` in `%LOCALAPPDATA%\com.deskpilot.app\`. Programs that are not in your Apps list are added up as one number. Nothing is sent anywhere.
- Turn it off in **Settings → Privacy → Battery use per app**. That stops counting and deletes what was counted.

### Virus Check (since v0.15.0)
- DeskPilot has no virus scanner of its own. It starts Microsoft Defender, which comes with Windows, on the files and folders of the check you started, and reads its answer. DeskPilot does not read or send what is in your files. Microsoft Defender may send information about suspicious files to Microsoft, as you chose in Windows Security.
- With **Check new downloads** (on by default) DeskPilot looks every few seconds at the names, sizes and dates in your Downloads folder and has Microsoft Defender check each new finished file. Turn it off in **Settings → Reminders**.
- `security-check.json` in `%LOCALAPPDATA%\com.deskpilot.app\` holds the time and kind of the last check and, for each harmful file that is still there, its location and what Microsoft Defender calls it. A file is taken out when it is removed or when you say it is fine. Nothing is stored about harmless files.
- A file is removed only after you confirm it: Microsoft Defender puts it in quarantine, and if it leaves the file where it is, DeskPilot checks it once more and deletes it.

### Reminders and Closing Unused Apps (since v0.15.0)
- **Storage is almost full** (on by default) compares the free space of your drives with the limit you chose. The day of the last storage and battery reminder is kept in `reminders.json` in `%LOCALAPPDATA%\com.deskpilot.app\`.
- **Close unused apps** is off until you turn it on. While it is on, DeskPilot remembers, in memory only, when each open app was last in front, and looks at how much it works, whether it plays sound and whether it fills the screen. The apps you always keep open are stored in `settings.json` by their catalog identifier.

### Apps That Are Already Open (since v0.16.0)
- To mark open apps, DeskPilot reads which apps have a window, and the titles of those windows, while the Apps page is shown. They are kept only in memory. What you chose for apps that are already open is kept in the app's own local browser storage.

### App Sizes and Uninstalling (since v0.14.0)
- To show how much space an app takes, DeskPilot reads the size its installer wrote in the Windows registry, or adds up the sizes of the files in its folder. File contents are not read and nothing is stored.
- **Uninstall** opens the app's own uninstaller, or the list of installed apps in Windows, after you confirm. DeskPilot deletes no files itself.

### Pinned Apps, Aliases and Hidden Apps
- Apps you pin, hide or give a search alias are stored in `app-preferences.json` in the same folder: the catalog identifier, the display name, and those choices. No paths or arguments are stored. Nothing is written until you use one of these features.
- Unpinning, showing again or clearing an alias removes the choice; an app with no choices left is removed from the file. Deleting the file clears everything.

### Clipboard History (optional, off by default)
- Except for `qr` (see Quick Tools below), DeskPilot does not read the clipboard until you turn on **Clipboard history**, in the quick launcher or in **Settings → Launcher tools**.
- While it is on, DeskPilot remembers the last 50 texts and pictures you copy, with the time and the name of the app they were copied from. They are held in memory only and are gone when you quit DeskPilot. Nothing is sent anywhere.
- Items you choose to **keep** (up to 50) are saved so they survive a restart, in `%LOCALAPPDATA%\com.deskpilot.app\clipboard\`. These files are not encrypted: anyone who can open your Windows account's files can read them, so don't keep passwords.
- Copies that a program marks as private, as many password managers do, are never read. DeskPilot cannot recognise a password that is not marked. Under **Never remember from** you can choose apps whose copies are always ignored; their file names are stored in `settings.json`.
- **Clear all** forgets everything, kept items included. Turning the setting off does the same and stops reading the clipboard.

### Saved Texts, Websites, Workspaces, Notes and Reminders
- Texts, websites, workspaces, notes and reminders you save for the quick launcher are stored in `launcher-items.json` in `%LOCALAPPDATA%\com.deskpilot.app\`: the words, names, addresses, texts and times you typed, the catalog identifiers and names of apps, and the paths of folders you picked. Nothing is written until you save something, and nothing is sent anywhere.
- The file is not encrypted: anyone who can open your Windows account's files can read it, so don't save passwords. Removing an item removes it from the file.

### Quick Tools
- **Timers** are held in memory only and end when you quit DeskPilot.
- **Moving a window** changes the window you were in when you opened the launcher, only when you choose a place for it.
- **`qr`** reads the clipboard once, when you type it, even while clipboard history is off. Only a web link is used, and copies marked as private are not read. The QR code is drawn on your PC.
- **`password`** makes a new password on your PC. It is not stored, and it is copied with the markers that ask clipboard histories, Windows' own included, not to remember it.
- **`ip`** shows the address Windows uses on your network. To find it DeskPilot asks Windows which connection it would use; no data is sent.
- **Screenshot, colour and `copy text`** take one copy of the screen when you choose them. It is held in memory only and dropped when their window closes; a picture is only written to disk when you press **Save**. Text is read by Windows' own text recognition, on your PC. The last colours you picked are kept in the app's own local browser storage.
- **`music`** asks Windows what is playing, only while you look at it. Nothing is remembered.
- **`clean`** looks at the names, sizes and dates of files in your personal folders and in your temporary folder. Nothing is deleted before you say yes; files from your folders go to the Recycle Bin.
- **Files** renames or converts only the files you pick in Windows' own dialog. Their list is held in memory only.
- **My week** counts how often you opened apps from the launch history above. The card is made on your PC and only leaves it if you share it.
- Conversions, time zones, dates and emoji come with the app and need no connection.

### Shortcut Arguments
- To open Start menu shortcuts the way Windows does, DeskPilot reads the arguments and working folder stored in them. They are kept in memory only, and are never saved, shown or sent to the user interface.

### Settings File
- Preferences chosen in **Settings** (theme, language, Microsoft Store apps, glass effect, quick launcher shortcut, launcher tools and apps left out of the clipboard history, whether recent apps are remembered, whether the opening animation plays, whether screen time and battery use are counted, reminders, closing unused apps, and whether to check for and tell you about updates) are stored in `settings.json` in the same application data folder. It contains no personal data, paths, or usernames. The chosen sky, whether Pip is shown, and the time and answer of the last update check are kept in the app's own local browser storage on this PC.
- A missing or damaged settings file is treated as the default settings. Deleting the file resets DeskPilot's preferences.

### Start with Windows (optional, off by default)
- When **Settings → Startup → Start with Windows** is turned on, DeskPilot adds one value named `DeskPilot` under the current user's startup key (`HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run`). It contains the quoted path to DeskPilot plus `--autostart`, so Windows starts it, in the tray, when you sign in.
- Turning the setting off removes that value **only** when it matches the active DeskPilot installation. If DeskPilot detects a stale entry (`Stale`), an entry belonging to another installation (`OtherInstall`), or an unrecognized value (`Unrecognized`), automatic changes are disabled and DeskPilot will not silently overwrite, repair, or delete the existing registry entry.
- This is the only change DeskPilot makes to the Windows registry. It affects the current user only and requires no administrator rights.

### Network Behavior & Telemetry
- **Update checks (since v0.8.0, on by default):** when it opens and every few hours while it runs (in v0.8.0 and v0.9.0, once a day), DeskPilot downloads one small public file, `build-manifest.json`, from its latest release on GitHub to see whether there is a newer version. The request contains the app name `DeskPilot` and nothing about you, your PC, your apps or your installed version. As with any download, GitHub sees your IP address. Turn it off in **Settings → Updates**; DeskPilot then contacts nobody unless you press **Check now**.
- **Updating:** only when you press **Update now**, DeskPilot downloads the installer from the same GitHub release, checks its size and SHA-256 against that file, and starts Windows Installer. The installer is kept in `%LOCALAPPDATA%\com.deskpilot.app\updates` and deleted the next time DeskPilot starts.
- **Web search (on by default):** when nothing on the PC matches, the quick launcher offers to search the web. Nothing is sent while you type. When you press Enter, DeskPilot opens the search in your default browser, which sends the words to the site you chose (Google, Bing, DuckDuckGo, YouTube, Google Maps, Wikipedia or GitHub). It can be turned off in **Settings → Launcher tools**.
- **Updates of your apps (since v0.14.0, on by default):** shortly after it opens and every few hours while it runs, DeskPilot asks winget, the package manager that comes with Windows, which of your apps have a newer version. winget downloads Microsoft's public list of apps and compares it with your apps on your PC; Microsoft sees your IP address, as with any download. DeskPilot shows at most one notification a day about it, and installs nothing until you press **Update**. Turn it off in **Settings → Updates → Tell me about updates of my apps**.
- **Notifications (since v0.14.0):** are shown by Windows on your PC. The version and day of the last ones are kept in `update-notices.json` in `%LOCALAPPDATA%\com.deskpilot.app\`, so that you are not told twice.
- **Installing apps (since v0.11.0):** when you type `install` and a name, or `update`, DeskPilot runs winget. winget sends the words to Microsoft's servers, and after you say yes it downloads the app from its maker. No search is made before you type one of these words. It can be turned off in **Settings → Launcher tools**, which also turns off the check for updates of your apps.
- **Ask Pip (since v0.16.0):** answers come from a guide inside the app, and nothing is sent. **Online answers** are off until you turn them on in **Settings → Ask Pip**. While they are on, each question you send goes to Pip's service, which runs on Cloudflare, with up to six earlier messages of the same chat, the language of the app and, if **Let Pip see my settings** is on, which settings are on or off. File names, apps, history, copied texts and your PC's name are never sent. An open AI model that Cloudflare runs writes the answer. The service stores and logs neither questions nor answers; it counts the answers of the day, and uses your IP address for a moment only to limit questions per minute. Its source is in [`services/ask-pip`](services/ask-pip). Don't type passwords or private details. The chat is held in memory only and is gone when you quit.
- **Bookmarks and websites** open in your default browser when you press Enter.
- The application code contains no other outbound HTTP or WebSocket client, and no analytics, telemetry or crash reporting.
- All communication between the React presentation layer and the Rust backend is strictly confined to local Tauri Inter-Process Communication (IPC) pipes within the local machine.
- All presentation assets (HTML, JavaScript bundles, CSS stylesheets, and icons) are packaged directly into the application binary and served locally without remote resource fetches.

---

## 2. Platform Runtime & Operating System Boundaries

While the application code contains no network clients other than the update check and the optional online answers above, no analytics, and no persistent log files, the software operates atop host platforms with independent behaviors:

### Microsoft Edge WebView2 Runtime
- DeskPilot utilizes the Microsoft Edge WebView2 control to render its graphical interface.
- WebView2 maintains an isolated user data directory and cache on disk at:  
  `%LOCALAPPDATA%\com.deskpilot.app\EBWebView\`
- As a Microsoft platform component, the WebView2 runtime may independently communicate with Microsoft platform services according to standard Microsoft Edge and Windows diagnostic policies. DeskPilot neither controls nor intercepts these runtime mechanisms.

### Windows Operating System Footprint
- **Installation Files:** Standard installation via the DeskPilot MSI package places application binaries and assets into `%ProgramFiles%\deskpilot` (per-machine installation requiring elevation) and registers standard Windows Add/Remove Programs registry keys.
- **System Diagnostics:** Operating system security features (including SmartScreen, Smart App Control, and Windows Defender) and Windows Error Reporting operate independently at the OS level under Microsoft's system policies.

### Windows Installer (MSI) & WebView2 Bootstrapper
- The DeskPilot installation package embeds the official Microsoft WebView2 bootstrapper.
- If the Microsoft Edge WebView2 Evergreen Runtime is already installed on the host machine, the installer proceeds locally without requiring external downloads.
- If the WebView2 runtime is absent, the bootstrapper requires an active internet connection to download and install the required Microsoft runtime components. DeskPilot's installer should therefore not be assumed to be unconditionally offline.

---

## 3. Third-Party Applications

- DeskPilot functions as an application launcher and process monitor.
- Applications launched by the user through DeskPilot execute in independent process trees and retain their own independent network connectivity, data storage, and telemetry behaviors.
- DeskPilot does not inspect, proxy, filter, or control the network traffic or local file storage of third-party applications launched by the user.

---

## 4. Scope and Limitations

DeskPilot does not guarantee absolute privacy against operating-system-level monitoring, kernel-level logging, host administrative inspection, or compromised execution environments. Users concerned with platform-level data transmission should review Windows privacy settings and Microsoft Edge WebView2 policies.
