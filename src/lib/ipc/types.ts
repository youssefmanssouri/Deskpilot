import type { LanguagePreference } from '../i18n';

/**
 * Machine-readable error codes returned across the Tauri IPC boundary.
 */
export type ErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'UNAVAILABLE'
  | 'OPERATION_FAILED'
  | 'INTERNAL_ERROR';

/**
 * Serialized error Data Transfer Object received from the Rust core.
 */
export interface IpcErrorDto {
  code: ErrorCode | string;
  message: string;
  details?: string;
}

/**
 * Application status DTO returned by `get_app_status`.
 */
export interface AppStatusDto {
  appName: string;
  version: string;
  status: string;
  uptimeSeconds: number;
  environment: string;
}

/**
 * High-level command intent DTO.
 * Expresses user/UI intent without exposing raw OS paths or commands.
 */
export interface CommandIntentDto {
  intentId: string;
  actionType: 'inspect' | 'status' | 'query' | 'preview' | string;
  targetId?: string;
}

/**
 * Operational availability status of a discovered application.
 */
export type AvailabilityStateDto =
  | 'Available'
  | 'MissingTarget'
  | 'IncompleteMetadata'
  | 'Unverified';

/**
 * Safe frontend representation of a discovered Windows application.
 *
 * Excludes machine-specific file paths, usernames, or registry subkeys.
 */
export interface ApplicationDto {
  id: string;
  displayName: string;
  publisher?: string;
  version?: string;
  sources: string[];
  availability: AvailabilityStateDto;
  isInstalled: boolean;
}

/**
 * Payload returned by `discover_applications` IPC command.
 */
export interface DiscoveryResultDto {
  applications: ApplicationDto[];
  scannedSources: string[];
  partialFailures: string[];
  totalDiscovered: number;
}

/**
 * Safe frontend representation of a process launch outcome.
 *
 * Contains strictly the opaque application identifier and the assigned OS process ID.
 * Machine filesystem paths, arguments, working directories, and environment variables are omitted.
 */
export interface LaunchResultDto {
  applicationId: string;
  processId: number;
}

export type LaunchResult = LaunchResultDto;

/**
 * Factual query status returned by the operating system for a process.
 * Matches Rust `ProcessQueryStatus` camelCase serde serialization.
 */
export type ProcessQueryStatusDto = 'full' | 'partial' | 'handleUnavailable' | 'exited';

/**
 * Safe frontend Data Transfer Object representing an enumerated Windows process.
 * Encapsulates process metadata without granting executable capabilities.
 */
export interface ProcessDto {
  /** Deterministic process identity token (`v1:{pid}:{ticksHex}` or `eph:{seq}:{pid}`). */
  id: string;
  /** Operating system Process Identifier (PID). */
  pid: number;
  /** Parent process identifier reported at creation time. */
  parentPid: number;
  /** Base executable image name (e.g. "code.exe", "explorer.exe"). */
  name: string;
  /** Full canonical executable path if accessible, otherwise null. */
  executablePath: string | null;
  /** Creation timestamp formatted as an ISO-8601 UTC string if accessible, otherwise null. */
  createdAt: string | null;
  /** Physical resident memory (working set) in bytes if accessible, otherwise null. */
  workingSetBytes: number | null;
  /** Cumulative CPU execution time in milliseconds (kernel + user) if accessible, otherwise null. */
  cpuTimeMs: number | null;
  /**
   * Current CPU usage since the previous snapshot, in tenths of a percent of all logical
   * processors (0..1000). Null on a process's first snapshot or when unreadable.
   */
  cpuPercentTenths?: number | null;
  /** Terminal Services session identifier if accessible, otherwise null. */
  sessionId: number | null;
  /** Factual query status returned by the operating system. */
  status: ProcessQueryStatusDto;
}

/**
 * Payload returned by `list_processes` IPC command.
 */
export interface ProcessListResultDto {
  /** Deterministically ordered list of at most K retained processes. */
  processes: ProcessDto[];
  /** Exact count of all processes enumerated in the snapshot walk before truncation. */
  totalProcesses: number;
  /** Point in time (Unix epoch milliseconds) when snapshot acquisition succeeded. */
  capturedAtMs: number;
  /** True if total observed processes exceeded the maximum retention ceiling (2,000). */
  isTruncated: boolean;
}

/**
 * CPU metrics returned by `get_system_metrics`.
 */
export interface CpuMetricsDto {
  brandName: string;
  logicalCores: number;
  architecture: string;
  utilizationPercent: number;
}

/**
 * Physical RAM metrics returned by `get_system_metrics`.
 */
export interface MemoryMetricsDto {
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
  usedPercent: number;
}

/**
 * Fixed storage drive metrics returned by `get_system_metrics`.
 */
export interface DriveMetricsDto {
  rootPath: string;
  volumeName: string;
  fileSystem: string;
  totalBytes: number;
  availableBytes: number;
  usedBytes: number;
  usedPercent: number;
}

/**
 * Local storage collection returned by `get_system_metrics`.
 */
export interface StorageMetricsDto {
  drives: DriveMetricsDto[];
}

/**
 * System and application uptime information returned by `get_system_metrics`.
 */
export interface OsInfoMetricsDto {
  uptimeSeconds: number;
  appUptimeSeconds: number;
  osName: string;
  architecture: string;
}

/**
 * Top-level System Intelligence snapshot returned by `get_system_metrics`.
 */
export interface SystemMetricsDto {
  cpu: CpuMetricsDto;
  memory: MemoryMetricsDto;
  storage: StorageMetricsDto;
  system: OsInfoMetricsDto;
  sampledAtMs: number;
}

/**
 * One recent launch from the local history (most recent first).
 * Holds only the application id, its display name, the last launch time and counts; never paths.
 */
export interface LaunchHistoryEntryDto {
  applicationId: string;
  displayName: string;
  /** Milliseconds since the Unix epoch. */
  launchedAtMs: number;
  /** How many times DeskPilot opened this app since the history was last cleared. */
  launchCount: number;
  /** Sittings started in each UTC hour of the day (24 counts); missing in older data. */
  hourCounts?: number[];
  /** Launches in the last week as [hours since 1970, count]; missing in older data. */
  week?: [number, number][];
}

/** What the user chose for one app. Only apps with a choice are listed; pins are in order. */
export interface AppPreferenceDto {
  applicationId: string;
  displayName: string;
  pinned: boolean;
  hidden: boolean;
  /** Lower-case word that finds this app first in search. */
  alias: string | null;
}

/** A file or folder found by the launcher. Never contains a full path. */
export interface FileResultDto {
  id: string;
  name: string;
  /** Where it is, e.g. "Documents › Work". */
  folder: string;
  isFolder: boolean;
  /** False for programs, scripts and shortcuts: they can only be shown in their folder. */
  canOpen: boolean;
}

/** An open window of another program. */
export interface OpenWindowDto {
  id: string;
  title: string;
  appName: string | null;
  /** Catalog ID of the program when it is a known app, for its icon. */
  applicationId: string | null;
  /** It stays above the other windows. */
  onTop: boolean;
}

/** Whether the quick launcher's global shortcut is active. */
export interface ShortcutStatusDto {
  /** Human-readable shortcut, e.g. "Ctrl+Alt+Space". */
  accelerator: string;
  registered: boolean;
  /** The chosen shortcut, when another app has it and `accelerator` stands in for it. */
  replaces?: string | null;
  /** Plain-language explanation when registration failed. */
  message: string | null;
}

/** Views the main window can be asked to show. Mirrors CatalogView. */
export type NavigableView =
  | 'home'
  | 'applications'
  | 'files'
  | 'processes'
  | 'system'
  | 'security'
  | 'battery'
  | 'ask-pip'
  | 'settings';

/** Payload of the "deskpilot://navigate" event sent to the main window. */
export interface NavigateRequestDto {
  view: NavigableView;
  applicationId: string | null;
}

/** Theme preference: follow Windows, or force light/dark. */
export type ThemePreference = 'system' | 'light' | 'dark';

/** Sanitized startup registration state (see commands::settings::StartupStatusState). */
export type StartupStatusState =
  | 'disabled'
  | 'enabled'
  | 'stale'
  | 'otherInstall'
  | 'unrecognized'
  | 'unavailable';

/** Detailed startup registration status returned inside SettingsDto. */
export interface StartupStatusDto {
  state: StartupStatusState;
  errorCode?: string;
}

/** Everything the Settings page shows (see commands::settings::SettingsDto). */
export interface SettingsDto {
  theme: ThemePreference;
  historyEnabled: boolean;
  /** Canonical form, e.g. "Ctrl+Super+K". */
  launcherShortcut: string;
  /** Display form, e.g. "Ctrl+Win+K". */
  launcherShortcutLabel: string;
  shortcutRegistered: boolean;
  shortcutMessage: string | null;
  /**
   * Backward-compatible boolean view of startup status; null when stale,
   * owned by another install, unrecognized, or unavailable.
   */
  startWithWindows: boolean | null;
  /** Detailed sanitized startup status. */
  startupStatus: StartupStatusDto;
  /** Translucent cards over a coloured background. */
  glassEffect: boolean;
  /** List packaged (Microsoft Store / MSIX) apps. On by default. */
  storeApps: boolean;
  /** Interface language. */
  language: LanguagePreference;
  /** Files and folders can be found by name in the quick launcher. */
  fileSearch: boolean;
  /** DeskPilot asks GitHub regularly whether there is a newer version. */
  checkUpdates: boolean;
  /** Copies are remembered. Off until the user turns it on. */
  clipboardHistory: boolean;
  /** Number of remembered copies, and how many of them are kept. */
  clipboardCount: number;
  clipboardKept: number;
  /** Lock, sleep, restart and similar commands in the quick launcher. */
  pcCommands: boolean;
  webSearch: boolean;
  searchEngine: SearchEngine;
  /** Words that open several apps at once. */
  workspaces: boolean;
  conversions: boolean;
  /** Window layouts, emoji, timers, notes, QR codes, volume, time and passwords. */
  quickTools: boolean;
  bookmarks: boolean;
  /** Installing and updating apps with winget. */
  appInstalls: boolean;
  filePreviews: boolean;
  pipOutfit: PipOutfit;
  /** Pip draws the logo when DeskPilot opens. */
  openingAnimation: boolean;
  /** The page where Pip answers, whether online, and whether the service learns which settings are on. */
  askPip: boolean;
  askPipOnline: boolean;
  askPipSettings: boolean;
  /** Time in front is counted per app. */
  screenTime: boolean;
  /** Windows notifications about a newer DeskPilot, and about updates of other apps. */
  updateAlerts: boolean;
  appUpdateAlerts: boolean;
  /** Windows notification when a drive has less than this left. */
  storageAlerts: boolean;
  storageAlertPercent: number;
  /** Battery use is counted per app, and a notification tells about one that drains it. */
  batteryUse: boolean;
  batteryAlerts: boolean;
  /** Finished downloads are checked for viruses. */
  checkDownloads: boolean;
  /** Apps nobody uses are closed. Off until the user turns it on. */
  autoClose: boolean;
  autoCloseHours: number;
  /** Ids of apps that are never closed. */
  keptOpen: string[];
  tourDone: boolean;
}

/** How an app is removed: by its own uninstaller, or from the list in Windows Settings. */
export type AppRemoval = 'uninstaller' | 'windowsSettings' | 'none';

export interface AppDetailsDto {
  applicationId: string;
  /** Null when it isn't known. */
  sizeBytes: number | null;
  removal: AppRemoval;
}

export interface UninstallEndedDto {
  applicationId: string;
  isRemoved: boolean;
}

export interface ScreenTimeDto {
  isEnabled: boolean;
  /** One number per day for the last seven days, today last. */
  apps: { applicationId: string; seconds: number[] }[];
}

export type CheckKind = 'quick' | 'whole' | 'chosen';
export type PlaceKind = 'runningApps' | 'folder' | 'installedApps' | 'appData' | 'windows' | 'usb' | 'drive' | 'chosen';
export type PlaceState = 'waiting' | 'checking' | 'clean' | 'harmful' | 'partly';

export interface CheckPlaceDto {
  kind: PlaceKind;
  /** Name of a folder, drive or chosen file. */
  name: string;
  state: PlaceState;
  harmful: number;
}

export interface FindingDto {
  id: number;
  name: string;
  /** Name of its folder. Never a full path. */
  folder: string;
  /** What Microsoft Defender calls it, e.g. "Trojan:Win32/Wacatac.B!ml". */
  threat: string;
  /** The harmful part is inside this file, such as an archive. */
  isInside: boolean;
}

export interface SecurityDto {
  check: {
    kind: CheckKind;
    places: CheckPlaceDto[];
    isRunning: boolean;
    wasStopped: boolean;
    error: string | null;
  } | null;
  findings: FindingDto[];
  lastCheck: { kind: CheckKind; atMs: number } | null;
  /** null when Windows doesn't say. */
  isLiveProtectionOn: boolean | null;
}

export interface AppBatteryUseDto {
  /** null for Windows and everything that is not in the app list. */
  applicationId: string | null;
  name: string | null;
  /** Hundredths of a percent of a full battery per day, today last. */
  used: number[];
  /** It has a window that can be asked to close. */
  isOpen: boolean;
}

export interface BatteryUseDto {
  isEnabled: boolean;
  /** null on a PC without a battery. */
  battery: { percent: number; pluggedIn: boolean; minutesLeft: number | null } | null;
  apps: AppBatteryUseDto[];
}

export interface AppUpdateDto {
  /** What winget calls the app. */
  id: string;
  name: string;
  /** The new version. */
  version: string;
  /** The same app in DeskPilot's list, if it is there. */
  applicationId: string | null;
}

export interface AppUpdatesDto {
  updates: AppUpdateDto[];
  checkedAtMs: number | null;
}

export type PipOutfit = 'aviator' | 'party' | 'captain' | 'winter' | 'royal' | 'astronaut';

/** A browser bookmark. Its address stays in the backend. */
export interface BookmarkDto {
  id: string;
  name: string;
  /** Browser and folder, such as "Google Chrome › Cooking". */
  place: string;
}

export interface SizedFileDto extends FileResultDto {
  bytes: number;
}

/** What can be done with a copy of the screen. */
export type ScreenTool = 'screenshot' | 'color' | 'text';

export interface FilePreviewDto {
  /** The extension, such as "pdf". */
  extension: string;
  bytes: number;
  pages: number | null;
  /** The start of a text file. */
  text: string | null;
  /** Kept online only: it is not downloaded for a preview. */
  isOnline: boolean;
}

/** An app winget can install. */
export interface WingetAppDto {
  id: string;
  name: string;
  publisher: string;
  /** For updates, the new one. */
  version: string;
}

export interface InstallJobDto {
  name: string;
  isUpdate: boolean;
  /** Which app of `total` this is, from 1. */
  index: number;
  total: number;
  /** How much is downloaded; null while there is nothing to count. */
  percent: number | null;
  isDone: boolean;
  failed: string[];
  message: string | null;
}

/** The files chosen to be changed together. */
export interface BatchFilesDto {
  names: string[];
  bytes: number;
  /** Only then the type and size can change. */
  allPictures: boolean;
  canUndo: boolean;
}

export interface BatchChangeDto {
  /** "Holiday" makes "Holiday 1", "Holiday 2"…; empty keeps the names. */
  name: string;
  newType: 'same' | 'jpg' | 'png';
  maxWidth: number | null;
}

export interface BatchResultDto {
  changed: number;
  skipped: string[];
  bytes: number;
}

export interface SpaceDto {
  bytes: number;
  count: number;
}

export interface DiskSpaceDto {
  recycleBin: SpaceDto;
  temporary: SpaceDto;
  /** Not changed for three months, biggest first. */
  oldDownloads: SizedFileDto[];
  biggest: SizedFileDto[];
}

/** A text to paste, found by its word or name. */
export interface SnippetDto {
  id: string;
  word: string;
  name: string;
  text: string;
}

/** Part of a workspace. The path of a folder stays in the backend. */
export interface WorkspaceItemDto {
  kind: 'app' | 'folder';
  id: string;
  name: string;
}

export interface WorkspaceDto {
  id: string;
  word: string;
  name: string;
  items: WorkspaceItemDto[];
}

export interface NoteDto {
  id: string;
  text: string;
  createdAtMs: number;
}

/** A website found by its word. `{words}` in its address is where the words typed after it go. */
export interface SiteDto {
  id: string;
  word: string;
  name: string;
  url: string;
}

export type ReminderRepeat = 'never' | 'daily' | 'weekly';

export interface ReminderDto {
  id: string;
  text: string;
  dueAtMs: number;
  repeat: ReminderRepeat;
}

/** What the user saved for the quick launcher. */
export interface LauncherItemsDto {
  snippets: SnippetDto[];
  workspaces: WorkspaceDto[];
  /** Newest first. */
  notes: NoteDto[];
  sites: SiteDto[];
  /** The next one first. */
  reminders: ReminderDto[];
}

export interface TimerDto {
  id: string;
  /** A reminder whose time has come is shown like a timer that rang. */
  kind: 'timer' | 'focus' | 'reminder';
  /** What the timer is for; may be empty. */
  label: string;
  seconds: number;
  endsAtMs: number;
  /** The time is up and the user has not answered yet. */
  rung: boolean;
  /** Milliseconds left while it is paused. */
  pausedMs: number | null;
}

/** The song or video that is playing or paused. */
export interface MusicDto {
  title: string;
  artist: string;
  playing: boolean;
  /** Name of the player, when it is known. */
  player: string | null;
  positionMs: number | null;
  lengthMs: number | null;
}

export type MusicAction = 'play-pause' | 'next' | 'previous';

export type LevelId = 'volume' | 'brightness';
/** In percent; null when this PC can't tell. */
export type LevelsDto = Record<LevelId, number | null>;

export interface PcFactsDto {
  /** Null without a battery. */
  battery: { percent: number; pluggedIn: boolean; minutesLeft: number | null } | null;
  drives: { drive: string; availableBytes: number; totalBytes: number }[];
  /** Address on the local network; null when not connected. */
  networkAddress: string | null;
}

/** Site used for a plain web search. */
export type SearchEngine = 'google' | 'bing' | 'duckduckgo';

export type ClipKind = 'text' | 'link' | 'color' | 'code' | 'picture';

/** Something that was copied. The full text and picture stay in the backend. */
export interface ClipDto {
  id: string;
  kind: ClipKind;
  /** Start of the text on one line. Empty for a picture. */
  preview: string;
  /** Name of the app it was copied from, when known. */
  source: string | null;
  /** Milliseconds since the Unix epoch. */
  copiedAtMs: number;
  /** Kept items survive a restart. */
  kept: boolean;
  /** Pixel size of a picture. */
  width: number | null;
  height: number | null;
}

/** A program that can be left out of the clipboard history. */
export interface ClipboardAppDto {
  /** File name such as "notepad.exe". */
  program: string;
  name: string;
  ignored: boolean;
}

/** Answer to "is there a newer version?". `update` is null when DeskPilot is up to date. */
export interface UpdateCheckDto {
  update: { version: string; sizeBytes: number } | null;
  /** False for a standalone copy, which can't update itself. */
  canInstall: boolean;
}

export interface UpdateProgressDto {
  receivedBytes: number;
  sizeBytes: number;
}
