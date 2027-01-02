import { invokeSafe } from './client';
import type { LanguagePreference } from '../i18n';

/** Edge length in pixels of icons returned by `getApplicationIcon` (matches the Rust side). */
export const APP_ICON_SIZE = 64;
import type {
  AppDetailsDto,
  AppPreferenceDto,
  AppRemoval,
  AppUpdatesDto,
  BatteryUseDto,
  SecurityDto,
  ScreenTimeDto,
  AppStatusDto,
  ApplicationDto,
  ClipDto,
  ClipboardAppDto,
  CommandIntentDto,
  DiscoveryResultDto,
  FileResultDto,
  LaunchHistoryEntryDto,
  LauncherItemsDto,
  LevelId,
  LevelsDto,
  NavigableView,
  OpenWindowDto,
  PcFactsDto,
  SearchEngine,
  SettingsDto,
  ShortcutStatusDto,
  ThemePreference,
  UpdateCheckDto,
  LaunchResult,
  LaunchResultDto,
  ProcessListResultDto,
  SystemMetricsDto,
  TimerDto,
  WorkspaceItemDto,
  BookmarkDto,
  PipOutfit,
  FilePreviewDto,
  BatchFilesDto,
  WingetAppDto,
  InstallJobDto,
  BatchChangeDto,
  BatchResultDto,
  ScreenTool,
  DiskSpaceDto,
  SpaceDto,
  MusicAction,
  MusicDto,
  ReminderRepeat,
} from './types';

/** Calls a command that answers with raw RGBA bytes of a 64 x 64 picture; empty means none. */
async function invokePixels(command: string, args: Record<string, string>): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
  const raw = await invokeSafe<ArrayBuffer | number[] | null>(command, args);
  if (!raw) return null;
  const bytes = raw instanceof ArrayBuffer ? new Uint8ClampedArray(raw) : Uint8ClampedArray.from(raw);
  return bytes.length === APP_ICON_SIZE * APP_ICON_SIZE * 4 ? bytes : null;
}

/** Sends a file as raw bytes, which is much faster than as a list of numbers. */
async function invokeWithFile<T>(command: string, file: Blob, headers: Record<string, string> = {}): Promise<T> {
  return invokeSafe<T>(command, new Uint8Array(await file.arrayBuffer()), { headers });
}

/** A picture file sent as raw bytes, or null when there is none. */
async function invokeFile(command: string, args: Record<string, unknown>): Promise<Blob | null> {
  const raw = await invokeSafe<ArrayBuffer | number[] | null>(command, args);
  if (!raw) return null;
  const bytes = raw instanceof ArrayBuffer ? raw : Uint8Array.from(raw).buffer;
  return bytes.byteLength ? new Blob([bytes]) : null;
}

/**
 * Domain-level IPC API client for DeskPilot.
 *
 * Encapsulates all Tauri command invocations within strongly-typed functions.
 * Components must invoke these methods rather than calling `invoke()` directly.
 */
export const deskpilotApi = {
  /**
   * Retrieves the current application status from the Rust core.
   */
  getAppStatus(): Promise<AppStatusDto> {
    return invokeSafe<AppStatusDto>('get_app_status');
  },

  /**
   * Real icon of a catalog application as raw RGBA bytes (64 x 64, top row first),
   * or `null` when it has none. Looked up by catalog ID only.
   */
  getApplicationIcon(applicationId: string): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
    return invokePixels('get_application_icon', { applicationId });
  },

  /** True when DeskPilot runs as administrator, so apps it launches do too. */
  isRunningElevated(): Promise<boolean> {
    return invokeSafe<boolean>('is_running_elevated');
  },

  /**
   * Validates a high-level command intent against Rust security boundaries.
   */
  validateCommandIntent(intent: CommandIntentDto): Promise<void> {
    return invokeSafe<void>('validate_command_intent', { intent });
  },

  /**
   * Discovers installed Windows applications across Registry hives and Start Menu shortcuts.
   */
  discoverApplications(): Promise<DiscoveryResultDto> {
    return invokeSafe<DiscoveryResultDto>('discover_applications');
  },

  /**
   * Launches an installed application by its catalog identifier.
   *
   * Only the opaque application ID is passed across the boundary;
   * executable paths, arguments, working directories, or environment overrides
   * are strictly forbidden and cannot be provided.
   */
  launchApplication(applicationId: string): Promise<LaunchResultDto> {
    return invokeSafe<LaunchResultDto>('launch_application', { applicationId });
  },

  /** Like `launchApplication`, but Windows asks for administrator permission first. */
  runApplicationAsAdmin(applicationId: string): Promise<LaunchResultDto> {
    return invokeSafe<LaunchResultDto>('run_application_as_admin', { applicationId });
  },

  /** Sizes of all apps and how they are removed. Measuring missing sizes takes a while. */
  getAppDetails(measure: boolean): Promise<AppDetailsDto[]> {
    return invokeSafe<AppDetailsDto[]>('get_app_details', { measure });
  },

  /** Opens the app's own uninstaller, or the list in Windows. Resolves with what was opened. */
  uninstallApplication(applicationId: string, confirmed: boolean): Promise<AppRemoval> {
    return invokeSafe<AppRemoval>('uninstall_application', { applicationId, confirmed });
  },

  /** The app whose uninstaller is open. */
  getOpenUninstaller(): Promise<string | null> {
    return invokeSafe<string | null>('get_open_uninstaller');
  },

  getScreenTime(): Promise<ScreenTimeDto> {
    return invokeSafe<ScreenTimeDto>('get_screen_time');
  },

  /** Turning it off also deletes what was counted. */
  setScreenTime(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_screen_time', { enabled });
  },

  /** The last answer of winget. Asks nobody. */
  getAppUpdates(): Promise<AppUpdatesDto> {
    return invokeSafe<AppUpdatesDto>('get_app_updates');
  },

  setUpdateAlerts(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_update_alerts', { enabled });
  },

  setAppUpdateAlerts(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_app_update_alerts', { enabled });
  },

  getSecurity(): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>('get_security');
  },

  /** Starts a virus check in the background. SECURITY_CHANGED_EVENT tells how it goes. */
  startCheck(kind: 'quick' | 'whole'): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>(kind === 'quick' ? 'start_quick_check' : 'start_whole_check');
  },

  /** Shows Windows' own dialog and checks what the user chose there. */
  checkChosen(folder: boolean): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>('check_chosen', { folder });
  },

  stopCheck(): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>('stop_check');
  },

  showHarmfulFile(id: number): Promise<void> {
    return invokeSafe<void>('show_harmful_file', { id });
  },

  /** `confirmed` must be true only after the user confirmed it. */
  removeHarmfulFile(id: number, confirmed: boolean): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>('remove_harmful_file', { id, confirmed });
  },

  ignoreHarmfulFile(id: number): Promise<SecurityDto> {
    return invokeSafe<SecurityDto>('ignore_harmful_file', { id });
  },

  openWindowsSecurity(): Promise<void> {
    return invokeSafe<void>('open_windows_security');
  },

  setCheckDownloads(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_check_downloads', { enabled });
  },

  getBatteryUse(): Promise<BatteryUseDto> {
    return invokeSafe<BatteryUseDto>('get_battery_use');
  },

  /** Asks an app to close, like its own X button. */
  closeApplication(applicationId: string): Promise<void> {
    return invokeSafe<void>('close_application', { applicationId });
  },

  setStorageAlerts(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_storage_alerts', { enabled });
  },

  setStorageAlertPercent(percent: number): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_storage_alert_percent', { percent });
  },

  /** Turning it off also deletes what was counted. */
  setBatteryUse(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_battery_use', { enabled });
  },

  setBatteryAlerts(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_battery_alerts', { enabled });
  },

  setAutoClose(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_auto_close', { enabled });
  },

  setAutoCloseHours(hours: number): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_auto_close_hours', { hours });
  },

  setAppKeptOpen(applicationId: string, kept: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_app_kept_open', { applicationId, kept });
  },

  setAskPip(part: 'page' | 'online' | 'settings', enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_ask_pip', { part, enabled });
  },

  /** Only works while online answers are on. */
  askPip(question: string, history: { role: 'user' | 'assistant'; text: string }[], language: 'en' | 'fr'): Promise<{ answer: string; view: NavigableView | null }> {
    return invokeSafe<{ answer: string; view: NavigableView | null }>('ask_pip', { question, history, language });
  },

  setOpeningAnimation(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_opening_animation', { enabled });
  },

  /** Brings the in-memory file index up to date. Resolves once searches use it. */
  refreshFileIndex(): Promise<void> {
    return invokeSafe<void>('refresh_file_index');
  },

  /** Files and folders whose name matches. Empty while file search is off. */
  searchFiles(query: string): Promise<FileResultDto[]> {
    return invokeSafe<FileResultDto[]>('search_files', { query });
  },

  /** Opens a folder, or a file with its default app. Takes the ID of a search result only. */
  openFile(fileId: string): Promise<void> {
    return invokeSafe<void>('open_file', { fileId });
  },

  showFileInFolder(fileId: string): Promise<void> {
    return invokeSafe<void>('show_file_in_folder', { fileId });
  },

  listOpenWindows(): Promise<OpenWindowDto[]> {
    return invokeSafe<OpenWindowDto[]>('list_open_windows');
  },

  switchToWindow(windowId: string): Promise<void> {
    return invokeSafe<void>('switch_to_window', { windowId });
  },

  /** Opens a Windows Settings page from the backend's fixed list. */
  openWindowsSetting(pageId: string): Promise<void> {
    return invokeSafe<void>('open_windows_setting', { pageId });
  },

  /**
   * Enumerate running Windows processes with bounded top-K selection and limited privilege.
   */
  listProcesses(): Promise<ProcessListResultDto> {
    return invokeSafe<ProcessListResultDto>('list_processes');
  },

  /**
   * Queries real-time System Intelligence metrics (CPU, memory, storage, uptime).
   */
  getSystemMetrics(): Promise<SystemMetricsDto> {
    return invokeSafe<SystemMetricsDto>('get_system_metrics');
  },

  /** Recent launches recorded by the backend after successful launches. */
  getLaunchHistory(): Promise<LaunchHistoryEntryDto[]> {
    return invokeSafe<LaunchHistoryEntryDto[]>('get_launch_history');
  },

  /** Deletes the local launch history (memory and file). */
  clearLaunchHistory(): Promise<void> {
    return invokeSafe<void>('clear_launch_history');
  },

  /** Pinned, hidden and aliased apps. */
  getAppPreferences(): Promise<AppPreferenceDto[]> {
    return invokeSafe<AppPreferenceDto[]>('get_app_preferences');
  },

  /** Each change returns the updated list. Pinning unhides an app; hiding unpins it. */
  setAppPinned(applicationId: string, pinned: boolean): Promise<AppPreferenceDto[]> {
    return invokeSafe<AppPreferenceDto[]>('set_app_pinned', { applicationId, pinned });
  },

  setAppHidden(applicationId: string, hidden: boolean): Promise<AppPreferenceDto[]> {
    return invokeSafe<AppPreferenceDto[]>('set_app_hidden', { applicationId, hidden });
  },

  /** `null` removes the alias. Rejected if it is invalid or used by another app. */
  setAppAlias(applicationId: string, alias: string | null): Promise<AppPreferenceDto[]> {
    return invokeSafe<AppPreferenceDto[]>('set_app_alias', { applicationId, alias });
  },

  /** Current catalog without rescanning (empty until discovery has run once). */
  listApplications(): Promise<ApplicationDto[]> {
    return invokeSafe<ApplicationDto[]>('list_applications');
  },

  /** Hides the quick launcher window. */
  hideLauncher(): Promise<void> {
    return invokeSafe<void>('hide_launcher');
  },

  /** Shows the main window on a view, optionally with an app selected; hides the launcher. */
  showMainWindow(view: NavigableView, applicationId?: string): Promise<void> {
    return invokeSafe<void>('show_main_window', {
      view,
      applicationId: applicationId ?? null,
    });
  },

  /** Whether the quick launcher's global shortcut is registered. */
  getLauncherShortcut(): Promise<ShortcutStatusDto> {
    return invokeSafe<ShortcutStatusDto>('get_launcher_shortcut');
  },

  /** Opens the quick launcher without its shortcut. */
  openLauncher(): Promise<void> {
    return invokeSafe<void>('open_launcher');
  },

  getSettings(): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('get_settings');
  },

  setTheme(theme: ThemePreference): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_theme', { theme });
  },

  setLanguage(language: LanguagePreference): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_language', { language });
  },

  /** Turning history off also clears it. */
  setHistoryEnabled(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_history_enabled', { enabled });
  },

  /** Rejected with an IpcError if the shortcut is invalid or taken; the old one stays active. */
  setLauncherShortcut(shortcut: string): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_launcher_shortcut', { shortcut });
  },

  setStartWithWindows(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_start_with_windows', { enabled });
  },

  /** Saved now; applied the next time DeskPilot starts (Windows 11 only). */
  setGlassEffect(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_glass_effect', { enabled });
  },

  /** Saves the preference and rebuilds the app catalog with or without Store apps. */
  setStoreApps(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_store_apps', { enabled });
  },

  /** Turning file search off also forgets the in-memory index. */
  setFileSearch(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_file_search', { enabled });
  },

  setCheckUpdates(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_check_updates', { enabled });
  },

  /** Remembered copies, newest first. Empty while clipboard history is off. */
  listClips(): Promise<ClipDto[]> {
    return invokeSafe<ClipDto[]>('list_clips');
  },

  /** Thumbnail of a copied picture, in the same form as `getApplicationIcon`. */
  getClipThumbnail(clipId: string): Promise<Uint8ClampedArray<ArrayBuffer> | null> {
    return invokePixels('get_clip_thumbnail', { clipId });
  },

  /** Copies an item again, closes the launcher and pastes into the window the user came from. */
  pasteClip(clipId: string): Promise<boolean> {
    return invokeSafe<boolean>('paste_clip', { clipId });
  },

  /** Kept items survive a restart. Returns the updated list, as does `removeClip`. */
  setClipKept(clipId: string, kept: boolean): Promise<ClipDto[]> {
    return invokeSafe<ClipDto[]>('set_clip_kept', { clipId, kept });
  },

  removeClip(clipId: string): Promise<ClipDto[]> {
    return invokeSafe<ClipDto[]>('remove_clip', { clipId });
  },

  /** Forgets everything that was copied, including kept items. */
  clearClips(): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('clear_clips');
  },

  /** Turning history off also forgets everything that was copied. */
  setClipboardHistory(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_clipboard_history', { enabled });
  },

  /** Programs that can be left out of the clipboard history. */
  listClipboardApps(): Promise<ClipboardAppDto[]> {
    return invokeSafe<ClipboardAppDto[]>('list_clipboard_apps');
  },

  setClipboardAppIgnored(program: string, ignored: boolean): Promise<ClipboardAppDto[]> {
    return invokeSafe<ClipboardAppDto[]>('set_clipboard_app_ignored', { program, ignored });
  },

  /** Commands that ask first are refused unless `confirmed`. */
  runPcCommand(commandId: string, confirmed: boolean): Promise<void> {
    return invokeSafe<void>('run_pc_command', { commandId, confirmed });
  },

  /** Opens a search in the browser. `site` is an ID from `webSearch.ts`, or "web". */
  searchWeb(site: string, words: string): Promise<void> {
    return invokeSafe<void>('search_web', { site, words });
  },

  setWorkspaces(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_workspaces', { enabled });
  },

  setConversions(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_conversions', { enabled });
  },

  setQuickTools(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_quick_tools', { enabled });
  },

  /** Saved texts, workspaces and notes. Every change below returns the updated items. */
  getLauncherItems(): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('get_launcher_items');
  },

  /** Adds a text, or changes the one with `id`. */
  saveSnippet(id: string | null, word: string, name: string, text: string): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('save_snippet', { id, word, name, text });
  },

  /** `itemIds` are IDs of apps and picked folders, in the order they open. */
  saveWorkspace(id: string | null, word: string, name: string, itemIds: string[]): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('save_workspace', { id, word, name, itemIds });
  },

  addNote(text: string): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('add_note', { text });
  },

  /** Removes a text, workspace or note. */
  removeLauncherItem(id: string): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('remove_launcher_item', { id });
  },

  /** Shows Windows' folder dialog; null when the user cancels. */
  pickWorkspaceFolder(): Promise<WorkspaceItemDto | null> {
    return invokeSafe<WorkspaceItemDto | null>('pick_workspace_folder');
  },

  /** Closes the launcher and pastes into the window the user came from. */
  pasteSnippet(id: string): Promise<boolean> {
    return invokeSafe<boolean>('paste_snippet', { id });
  },

  copySnippet(id: string): Promise<void> {
    return invokeSafe<void>('copy_snippet', { id });
  },

  /** Opens one part of a workspace. True when it was already open. */
  openWorkspaceItem(id: string, index: number): Promise<boolean> {
    return invokeSafe<boolean>('open_workspace_item', { id, index });
  },

  /** The window the user was in when the launcher opened, if it can be moved. */
  getPreviousWindow(): Promise<OpenWindowDto | null> {
    return invokeSafe<OpenWindowDto | null>('get_previous_window');
  },

  moveWindow(windowId: string, layout: string): Promise<void> {
    return invokeSafe<void>('move_window', { windowId, layout });
  },

  pasteEmoji(emoji: string): Promise<boolean> {
    return invokeSafe<boolean>('paste_emoji', { emoji });
  },

  /** Copies a text that clipboard histories don't remember. */
  copyPrivateText(text: string): Promise<void> {
    return invokeSafe<void>('copy_private_text', { text });
  },

  /** The link on the clipboard right now; null when it holds anything else. */
  getCopiedLink(): Promise<string | null> {
    return invokeSafe<string | null>('get_copied_link');
  },

  getLevels(): Promise<LevelsDto> {
    return invokeSafe<LevelsDto>('get_levels');
  },

  setLevel(level: LevelId, percent: number): Promise<void> {
    return invokeSafe<void>('set_level', { level, percent });
  },

  getPcFacts(): Promise<PcFactsDto> {
    return invokeSafe<PcFactsDto>('get_pc_facts');
  },

  listTimers(): Promise<TimerDto[]> {
    return invokeSafe<TimerDto[]>('list_timers');
  },

  /** With `focus`, a round clock is shown while it runs, and only one runs at a time. */
  startTimer(seconds: number, label: string, focus = false): Promise<TimerDto[]> {
    return invokeSafe<TimerDto[]>('start_timer', { seconds, label, focus });
  },

  /** Reads the bookmarks again if they changed. */
  refreshBookmarks(): Promise<void> {
    return invokeSafe<void>('refresh_bookmarks');
  },

  searchBookmarks(query: string): Promise<BookmarkDto[]> {
    return invokeSafe<BookmarkDto[]>('search_bookmarks', { query });
  },

  openBookmark(id: string): Promise<void> {
    return invokeSafe<void>('open_bookmark', { id });
  },

  setBookmarks(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_bookmarks', { enabled });
  },

  /** Copies the screen and opens a tool over it. */
  startScreenTool(tool: ScreenTool): Promise<void> {
    return invokeSafe<void>('start_screen_tool', { tool });
  },

  /** The copied screen as a picture file. */
  getScreenCopy(): Promise<Blob | null> {
    return invokeFile('get_screen_copy', {});
  },

  /** The copied screen is drawn: the window may appear. */
  showScreenTool(): Promise<void> {
    return invokeSafe<void>('show_screen_tool');
  },

  closeScreenTool(): Promise<void> {
    return invokeSafe<void>('close_screen_tool');
  },

  /** Turns the window over the screen into a small message. */
  shrinkScreenTool(): Promise<void> {
    return invokeSafe<void>('shrink_screen_tool');
  },

  /** Copies the text in a PNG and returns it; empty when there is none. */
  copyTextFromPicture(png: Blob): Promise<string> {
    return invokeWithFile<string>('copy_text_from_picture', png);
  },

  getFilePreview(fileId: string): Promise<FilePreviewDto> {
    return invokeSafe<FilePreviewDto>('get_file_preview', { fileId });
  },

  /** A picture of the file, or null when Windows has none. */
  getFilePicture(fileId: string): Promise<Blob | null> {
    return invokeFile('get_file_picture', { fileId });
  },

  setFilePreviews(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_file_previews', { enabled });
  },

  /** Asks winget, which uses the internet. */
  searchInstallable(words: string): Promise<WingetAppDto[]> {
    return invokeSafe<WingetAppDto[]>('search_installable', { words });
  },

  listAppUpdates(): Promise<WingetAppDto[]> {
    return invokeSafe<WingetAppDto[]>('list_app_updates');
  },

  installApps(ids: string[], isUpdate: boolean, confirmed: boolean): Promise<void> {
    return invokeSafe<void>('install_apps', { ids, isUpdate, confirmed });
  },

  getInstallJob(): Promise<InstallJobDto | null> {
    return invokeSafe<InstallJobDto | null>('get_install_job');
  },

  closeInstallWindow(): Promise<void> {
    return invokeSafe<void>('close_install_window');
  },

  setAppInstalls(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_app_installs', { enabled });
  },

  getBatchFiles(): Promise<BatchFilesDto> {
    return invokeSafe<BatchFilesDto>('get_batch_files');
  },

  pickBatchFiles(): Promise<BatchFilesDto> {
    return invokeSafe<BatchFilesDto>('pick_batch_files');
  },

  /** The new names, in order. Changes nothing. */
  previewBatch(change: BatchChangeDto): Promise<string[]> {
    return invokeSafe<string[]>('preview_batch', { change });
  },

  runBatch(change: BatchChangeDto): Promise<BatchResultDto> {
    return invokeSafe<BatchResultDto>('run_batch', { change });
  },

  undoBatch(): Promise<BatchFilesDto> {
    return invokeSafe<BatchFilesDto>('undo_batch');
  },

  /** Puts a PNG on the clipboard. */
  copyPicture(png: Blob): Promise<void> {
    return invokeWithFile<void>('copy_picture', png);
  },

  /** Asks where to save a PNG. False when the user cancels. */
  savePicture(png: Blob, fileName: string): Promise<boolean> {
    return invokeWithFile<boolean>('save_picture', png, { 'x-file-name': fileName });
  },

  setPipOutfit(outfit: PipOutfit): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_pip_outfit', { outfit });
  },

  setTourDone(done: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_tour_done', { done });
  },

  getDiskSpace(): Promise<DiskSpaceDto> {
    return invokeSafe<DiskSpaceDto>('get_disk_space');
  },

  /** Moves files to the Recycle Bin. */
  recycleFiles(fileIds: string[], confirmed: boolean): Promise<void> {
    return invokeSafe<void>('recycle_files', { fileIds, confirmed });
  },

  /** Deletes old temporary files for good and returns what was freed. */
  deleteTemporaryFiles(confirmed: boolean): Promise<SpaceDto> {
    return invokeSafe<SpaceDto>('delete_temporary_files', { confirmed });
  },

  pauseTimer(id: string, paused: boolean): Promise<TimerDto[]> {
    return invokeSafe<TimerDto[]>('pause_timer', { id, paused });
  },

  /** Adds a website, or changes the one with `id`. */
  saveSite(id: string | null, word: string, name: string, url: string): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('save_site', { id, word, name, url });
  },

  /** Opens a saved website with the typed words in its address. */
  openSite(id: string, words: string): Promise<void> {
    return invokeSafe<void>('open_site', { id, words });
  },

  addReminder(text: string, dueAtMs: number, repeat: ReminderRepeat): Promise<LauncherItemsDto> {
    return invokeSafe<LauncherItemsDto>('add_reminder', { text, dueAtMs, repeat });
  },

  /** Keeps a window above the others, or stops doing so. */
  setWindowOnTop(windowId: string, onTop: boolean): Promise<void> {
    return invokeSafe<void>('set_window_on_top', { windowId, onTop });
  },

  /** Null when no player is open. */
  getMusic(): Promise<MusicDto | null> {
    return invokeSafe<MusicDto | null>('get_music');
  },

  /** The cover of the current song. */
  getMusicPicture(): Promise<Blob | null> {
    return invokeFile('get_music_picture', {});
  },

  controlMusic(action: MusicAction): Promise<void> {
    return invokeSafe<void>('control_music', { action });
  },

  /** Stops a running timer, or closes one that rang. */
  removeTimer(id: string): Promise<TimerDto[]> {
    return invokeSafe<TimerDto[]>('remove_timer', { id });
  },

  /** Lets a timer that rang run again. */
  extendTimer(id: string, seconds: number): Promise<TimerDto[]> {
    return invokeSafe<TimerDto[]>('extend_timer', { id, seconds });
  },

  showAppInFolder(applicationId: string): Promise<void> {
    return invokeSafe<void>('show_app_in_folder', { applicationId });
  },

  copyAppPath(applicationId: string): Promise<void> {
    return invokeSafe<void>('copy_app_path', { applicationId });
  },

  copyFilePath(fileId: string): Promise<void> {
    return invokeSafe<void>('copy_file_path', { fileId });
  },

  /** Copies the file itself, to paste it in a folder or an email. */
  copyFile(fileId: string): Promise<void> {
    return invokeSafe<void>('copy_file', { fileId });
  },

  copyClip(clipId: string): Promise<void> {
    return invokeSafe<void>('copy_clip', { clipId });
  },

  setPcCommands(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_pc_commands', { enabled });
  },

  setWebSearch(enabled: boolean): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_web_search', { enabled });
  },

  setSearchEngine(engine: SearchEngine): Promise<SettingsDto> {
    return invokeSafe<SettingsDto>('set_search_engine', { engine });
  },

  /** Asks GitHub for the latest version. An automatic check is refused while the setting is off. */
  checkForUpdate(automatic: boolean): Promise<UpdateCheckDto> {
    return invokeSafe<UpdateCheckDto>('check_for_update', { automatic });
  },

  /** Downloads and checks the latest version, starts its installer and quits DeskPilot. */
  installUpdate(): Promise<void> {
    return invokeSafe<void>('install_update');
  },

  cancelUpdate(): Promise<void> {
    return invokeSafe<void>('cancel_update');
  },

  /** Opens the release page of a version in the browser. */
  openReleasePage(version: string): Promise<void> {
    return invokeSafe<void>('open_release_page', { version });
  },
};

/**
 * Standalone typed helper for launching an application by its catalog ID.
 */
export function launchApplication(applicationId: string): Promise<LaunchResult> {
  return deskpilotApi.launchApplication(applicationId);
}

/**
 * Standalone typed helper for enumerating running processes.
 */
export function listProcesses(): Promise<ProcessListResultDto> {
  return deskpilotApi.listProcesses();
}

/**
 * Standalone typed helper for querying system metrics.
 */
export function getSystemMetrics(): Promise<SystemMetricsDto> {
  return deskpilotApi.getSystemMetrics();
}
