import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { countLaunches, rankApplications } from './appSearch';
import {
  deskpilotApi,
  type ApplicationDto,
  type DiscoveryResultDto,
  type LaunchHistoryEntryDto,
  type NavigableView,
  IpcError,
} from '../lib/ipc';
import { ApplicationCard } from './ApplicationCard';
import { ApplicationInspector } from './ApplicationInspector';
import { HomeView, pushRecentEntry } from './HomeView';
import { useAskPipChoice } from '../lib/askPip';
import { AskPipView } from './AskPipView';
import { BatteryView } from './BatteryView';
import { FilesView } from './FilesView';
import { SecurityView } from './SecurityView';
import { SettingsView } from './SettingsView';
import { ProcessMonitor, type ProcessFocus } from './ProcessMonitor';
import { SystemMonitor } from './SystemMonitor';
import { useApplicationLauncher } from './useApplicationLauncher';
import { AlreadyOpenDialog } from './AlreadyOpen';
import { getWhenOpen, useOpenApps } from '../lib/openApps';
import { UpdateAppButton } from './AppFactsCards';
import { useAppFacts } from './useAppFacts';
import { useAppPreferences } from './useAppPreferences';
import { canLaunch } from './launchPolicy';
import './ApplicationCatalog.css';
import { t, translateMessage } from '../lib/i18n';

export type CatalogView = NavigableView;

export type SourceFilterId = 'all' | 'hklm-64' | 'hklm-32' | 'hkcu' | 'start-menu';

export interface SourceFilterDef {
  id: SourceFilterId;
  label: string;
}

export const SOURCE_FILTERS: SourceFilterDef[] = [
  { id: 'all', label: 'All sources' },
  { id: 'start-menu', label: 'Start menu' },
  { id: 'hklm-64', label: 'Registry, all users (64-bit)' },
  { id: 'hklm-32', label: 'Registry, all users (32-bit)' },
  { id: 'hkcu', label: 'Registry, this user' },
];

export type StatusFilterId = 'all' | 'open' | 'ready' | 'listed' | 'attention' | 'updates' | 'hidden';

export type SortColumn = 'size' | 'time';
export interface SortOrder {
  by: SortColumn;
  biggestFirst: boolean;
}

export const STATUS_FILTERS: { id: StatusFilterId; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open now' },
  { id: 'ready', label: 'Ready' },
  { id: 'listed', label: 'Listed only' },
  { id: 'attention', label: 'Needs attention' },
  { id: 'updates', label: 'Updates' },
  { id: 'hidden', label: 'Hidden' },
];

/**
 * Status chip predicate. "Ready" can be opened, "Needs attention" has lost its program file,
 * and "Listed only" is everything else Windows lists (drivers, runtimes, updates).
 * "Updates" are apps with a newer version. Hidden apps match only "Hidden".
 */
export function matchesStatusFilter(
  app: ApplicationDto,
  filter: StatusFilterId,
  isHidden = false,
  hasUpdate = false,
  isOpen = false
): boolean {
  if (isHidden || filter === 'hidden') return isHidden && filter === 'hidden';
  switch (filter) {
    case 'all':
      return true;
    case 'open':
      return isOpen;
    case 'ready':
      return canLaunch(app);
    case 'attention':
      return app.availability === 'MissingTarget';
    case 'listed':
      return !canLaunch(app) && app.availability !== 'MissingTarget';
    case 'updates':
      return hasUpdate;
  }
}

/** Sorts by a number. Apps without one come last either way; equal ones keep their order. */
export function sortApplications(
  applications: ApplicationDto[],
  order: SortOrder | null,
  valueOf: (app: ApplicationDto) => number | null
): ApplicationDto[] {
  if (!order) return applications;
  return applications
    .map((app) => ({ app, value: valueOf(app) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
      return order.biggestFirst ? b.value - a.value : a.value - b.value;
    })
    .map(({ app }) => app);
}

function SortButton({
  column,
  label,
  order,
  onSort,
}: {
  column: SortColumn;
  label: string;
  order: SortOrder | null;
  onSort: (order: SortOrder | null) => void;
}) {
  const active = order?.by === column ? order : null;
  const next = !active ? { by: column, biggestFirst: true } : active.biggestFirst ? { by: column, biggestFirst: false } : null;
  return (
    <button
      type="button"
      className={active ? 'active' : undefined}
      aria-pressed={active !== null}
      title={next ? (next.biggestFirst ? t('Biggest first') : t('Smallest first')) : t('Back to A–Z')}
      onClick={() => onSort(next)}
    >
      {label} <span aria-hidden="true">{!active ? '↕' : active.biggestFirst ? '↓' : '↑'}</span>
    </button>
  );
}

export interface ApplicationCatalogProps {
  initialApplications?: ApplicationDto[];
  initialScannedSources?: string[];
  initialPartialFailures?: string[];
  autoDiscover?: boolean;
  defaultView?: CatalogView;
  activeView?: CatalogView;
  onViewChange?: (view: CatalogView) => void;
  onLaunchSuccess?: (applicationId: string, processId: number) => void;
  onLaunchError?: (applicationId: string, error: IpcError) => void;
  /** Select this app in the Apps view (e.g. requested by the quick launcher). A new nonce re-triggers it. */
  selectRequest?: { applicationId: string; nonce: number } | null;
  /** Show only apps with updates (from a notification). A new number does it again. */
  updatesRequest?: number;
  className?: string;
}

export interface AvailabilityCounts {
  total: number;
  available: number;
  unverified: number;
  incomplete: number;
  missing: number;
}

/**
 * Pure, deterministic source-filter predicate.
 * Matches application discovery sources against selected filter pill.
 */
export function matchesSourceFilter(app: ApplicationDto, filter: SourceFilterId): boolean {
  if (filter === 'all') return true;
  if (!app.sources || app.sources.length === 0) return false;
  return app.sources.some((src) => {
    const s = src.toLowerCase();
    switch (filter) {
      case 'hklm-64':
        return s.includes('hklm 64') || (s.includes('hklm') && s.includes('64'));
      case 'hklm-32':
        return s.includes('hklm 32') || (s.includes('hklm') && s.includes('32'));
      case 'hkcu':
        return s.includes('hkcu');
      case 'start-menu':
        return s.includes('start menu');
      default:
        return true;
    }
  });
}

/**
 * Pure, deterministic search filter and ranker for applications. See `rankApplications`
 * for the ranking rules (exact, prefix, word prefix, acronym, substring, publisher, fuzzy).
 *
 * Does not invoke backend IPC, filesystem queries, or privileged APIs.
 */
export function filterApplications(
  applications: ApplicationDto[],
  searchQuery: string,
  launchCounts?: ReadonlyMap<string, number>,
  aliases?: ReadonlyMap<string, string>
): ApplicationDto[] {
  if (!searchQuery || !searchQuery.trim()) {
    return applications;
  }
  return rankApplications(applications, searchQuery, launchCounts, aliases);
}

/**
 * Computes availability aggregate counts for the summary bar.
 */
export function computeAvailabilityCounts(applications: ApplicationDto[]): AvailabilityCounts {
  return applications.reduce<AvailabilityCounts>(
    (acc, app) => {
      acc.total++;
      switch (app.availability) {
        case 'Available':
          acc.available++;
          break;
        case 'Unverified':
          acc.unverified++;
          break;
        case 'IncompleteMetadata':
          acc.incomplete++;
          break;
        case 'MissingTarget':
          acc.missing++;
          break;
      }
      return acc;
    },
    { total: 0, available: 0, unverified: 0, incomplete: 0, missing: 0 }
  );
}

/**
 * ApplicationCatalog coordinates application discovery, search filtering,
 * aggregate metrics, master-detail list selection, and ApplicationInspector rendering.
 *
 * Guarantees:
 * - Employs existing discover_applications Tauri IPC command.
 * - Manages explicit visual states: Loading, Empty, Error with Retry, Loaded.
 * - Preserves deterministic 4-tier ranking across source filters.
 * - Synchronizes master selection with inspector metadata ledger and primary launch action.
 * - Passes only safe identity metadata down to child cards and inspector.
 */
export function ApplicationCatalog({
  initialApplications,
  initialScannedSources = [],
  initialPartialFailures = [],
  autoDiscover = true,
  defaultView = 'applications',
  activeView: controlledActiveView,
  onViewChange,
  onLaunchSuccess,
  onLaunchError,
  selectRequest,
  updatesRequest = 0,
  className = '',
}: ApplicationCatalogProps) {
  const activeView = controlledActiveView ?? defaultView;
  const askPipChoice = useAskPipChoice();
  const [applications, setApplications] = useState<ApplicationDto[]>(
    initialApplications ?? []
  );
  const [scannedSources, setScannedSources] = useState<string[]>(initialScannedSources);
  const [partialFailures, setPartialFailures] = useState<string[]>(initialPartialFailures);
  const [isLoading, setIsLoading] = useState<boolean>(
    autoDiscover && initialApplications === undefined
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState<string>('');
  const [activeSourceFilter, setActiveSourceFilter] = useState<SourceFilterId>('all');
  const [activeStatusFilter, setActiveStatusFilter] = useState<StatusFilterId>('all');
  const [selectedAppId, setSelectedAppId] = useState<string | null>(() => {
    return initialApplications && initialApplications.length > 0 ? initialApplications[0].id : null;
  });
  const [hasDiscovered, setHasDiscovered] = useState<boolean>(initialApplications !== undefined);
  const discoveryRequestIdRef = useRef<number>(0);
  const isLoadingRef = useRef<boolean>(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const hasAutoFocusedRef = useRef<boolean>(false);
  const cardRefs = useRef<(HTMLElement | null)[]>([]);

  // Launch history (Recent apps on Home). Loaded lazily the first time Home is shown,
  // so other views never pay for it.
  const [history, setHistory] = useState<LaunchHistoryEntryDto[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyRequestedRef = useRef<boolean>(false);
  const applicationsRef = useRef<ApplicationDto[]>(applications);
  applicationsRef.current = applications;

  const handleLaunchSuccess = useCallback(
    (applicationId: string, processId: number) => {
      // Mirror the backend's record immediately; the backend file stays the source of truth.
      const app = applicationsRef.current.find((a) => a.id === applicationId);
      if (app) {
        setHistory((prev) =>
          pushRecentEntry(prev, {
            applicationId,
            displayName: app.displayName,
            launchedAtMs: Date.now(),
            launchCount: 1,
          })
        );
      }
      onLaunchSuccess?.(applicationId, processId);
    },
    [onLaunchSuccess]
  );

  const { activeLaunch, launch } = useApplicationLauncher({
    onSuccess: handleLaunchSuccess,
    onError: onLaunchError,
  });

  const { openApps, look: lookAtWindows } = useOpenApps(activeView === 'applications' || activeView === 'home');
  /** The open app the user is asked about. */
  const [askOpenId, setAskOpenId] = useState<string | null>(null);
  const askOpenApp = applications.find((a) => a.id === askOpenId);
  const askOpenWindows = openApps.get(askOpenId ?? '');

  const openAgain = useCallback(
    (applicationId: string) => {
      setAskOpenId(null);
      void launch(applicationId).then(() => setTimeout(lookAtWindows, 1500));
    },
    [launch, lookAtWindows]
  );
  /** Shows the app's window, or opens the app when that window was just closed. */
  const switchTo = useCallback(
    (applicationId: string) => {
      setAskOpenId(null);
      const window = openApps.get(applicationId)?.[0];
      if (!window) return openAgain(applicationId);
      deskpilotApi.switchToWindow(window.id).catch(() => openAgain(applicationId));
    },
    [openApps, openAgain]
  );
  /** Opens an app, unless it is open already and the user wants something else then. */
  const openApp = useCallback(
    (applicationId: string) => {
      const choice = getWhenOpen();
      if (choice === 'again' || !openApps.has(applicationId)) openAgain(applicationId);
      else if (choice === 'switch') switchTo(applicationId);
      else setAskOpenId(applicationId);
    },
    [openApps, openAgain, switchTo]
  );

  useEffect(() => {
    if (activeView !== 'home' || historyRequestedRef.current) return;
    historyRequestedRef.current = true;
    deskpilotApi
      .getLaunchHistory()
      .then((entries) => {
        // Merge with anything launched before the history arrived (newest first).
        setHistory((local) =>
          local.reduceRight(
            (acc, e) => pushRecentEntry(acc, e),
            Array.isArray(entries) ? entries : []
          )
        );
      })
      .catch((err) => {
        setHistoryError(IpcError.fromResponse(err).message || t('Recent apps could not be loaded.'));
      })
      .finally(() => setHistoryLoaded(true));
  }, [activeView]);

  // The quick launcher records launches too, so read the history again when this window gets focus.
  useEffect(() => {
    if (activeView !== 'home') return;
    const reload = () => {
      if (!historyRequestedRef.current) return;
      deskpilotApi
        .getLaunchHistory()
        .then((entries) => Array.isArray(entries) && setHistory(entries))
        .catch(() => {});
    };
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [activeView]);

  // Set when Pip points at a process; forgotten once another view is shown.
  const [processFocus, setProcessFocus] = useState<ProcessFocus | null>(null);
  useEffect(() => {
    if (activeView !== 'processes') setProcessFocus(null);
  }, [activeView]);

  const clearHistory = useCallback(() => {
    setHistoryError(null);
    deskpilotApi
      .clearLaunchHistory()
      .then(() => setHistory([]))
      .catch((err) => {
        setHistoryError(IpcError.fromResponse(err).message || t('Recent apps could not be cleared.'));
      });
  }, []);

  const fetchDiscovery = useCallback(async () => {
    if (isLoadingRef.current) {
      return;
    }
    isLoadingRef.current = true;
    const requestId = ++discoveryRequestIdRef.current;
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const result: DiscoveryResultDto = await deskpilotApi.discoverApplications();
      if (requestId === discoveryRequestIdRef.current) {
        setApplications(result.applications);
        setScannedSources(result.scannedSources);
        setPartialFailures(result.partialFailures);
        setHasDiscovered(true);
      }
    } catch (err) {
      if (requestId === discoveryRequestIdRef.current) {
        const ipcErr = IpcError.fromResponse(err);
        setErrorMsg(ipcErr.message || t('Applications could not be loaded.'));
      }
    } finally {
      if (requestId === discoveryRequestIdRef.current) {
        isLoadingRef.current = false;
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (autoDiscover && initialApplications === undefined) {
      fetchDiscovery();
    }
  }, [autoDiscover, initialApplications, fetchDiscovery]);

  const {
    preferences,
    byId: preferenceById,
    aliases,
    edit: editPreference,
    error: preferenceError,
    isSaving: isSavingPreference,
  } = useAppPreferences(autoDiscover);
  const isHidden = useCallback(
    (applicationId: string) => preferenceById.get(applicationId)?.hidden ?? false,
    [preferenceById]
  );
  const visibleApps = useMemo(() => applications.filter((a) => !isHidden(a.id)), [applications, isHidden]);

  useEffect(() => {
    if (hasDiscovered && !isLoading && !hasAutoFocusedRef.current) {
      hasAutoFocusedRef.current = true;
      searchInputRef.current?.focus();
    }
  }, [hasDiscovered, isLoading]);

  const facts = useAppFacts(applications, activeView === 'applications' && hasDiscovered, fetchDiscovery);
  const [sortOrder, setSortOrder] = useState<SortOrder | null>(null);
  const todayOf = useCallback(
    (app: ApplicationDto) => facts.screenTime?.get(app.id)?.[6] || null,
    [facts.screenTime]
  );

  // Step 1: Filter applications by active source pill
  const sourceFilteredApps = useMemo(() => {
    if (activeSourceFilter === 'all') return applications;
    return applications.filter((app) => matchesSourceFilter(app, activeSourceFilter));
  }, [applications, activeSourceFilter]);

  // The Hidden chip exists only while something is hidden; fall back to All when it goes away.
  const hasHidden = visibleApps.length < applications.length;
  // So does the Updates chip.
  const hasUpdates = facts.updates.size + facts.otherUpdates.length > 0;
  const hasOpen = visibleApps.some((a) => openApps.has(a.id));
  const isGone = (filter: StatusFilterId) =>
    (filter === 'hidden' && !hasHidden) || (filter === 'updates' && !hasUpdates) || (filter === 'open' && !hasOpen);
  const statusFilter = isGone(activeStatusFilter) ? 'all' : activeStatusFilter;
  // Updates of apps that are not in the list, or hidden from it, are shown under it.
  const unlistedUpdates = useMemo(
    () => [...facts.otherUpdates, ...[...facts.updates].filter(([id]) => isHidden(id)).map(([, update]) => update)],
    [facts.otherUpdates, facts.updates, isHidden]
  );

  // Step 2: status chip
  const statusFilteredApps = useMemo(() => {
    return sourceFilteredApps.filter((app) =>
      matchesStatusFilter(app, statusFilter, isHidden(app.id), facts.updates.has(app.id), openApps.has(app.id))
    );
  }, [sourceFilteredApps, statusFilter, isHidden, facts.updates, openApps]);

  // Step 3: Apply 4-tier search ranking over the filtered applications
  const filteredApps = useMemo(() => {
    const found = filterApplications(statusFilteredApps, searchFilter, countLaunches(history), aliases);
    return sortApplications(found, sortOrder, (app) =>
      sortOrder?.by === 'time' ? todayOf(app) : (facts.details.get(app.id)?.sizeBytes ?? null)
    );
  }, [statusFilteredApps, searchFilter, history, aliases, sortOrder, todayOf, facts.details]);

  // Chip counts reflect the source filter, so the numbers match what each chip will show.
  const statusChips = useMemo(
    () =>
      STATUS_FILTERS.filter(
        (f) => (f.id !== 'hidden' || hasHidden) && (f.id !== 'updates' || hasUpdates) && (f.id !== 'open' || hasOpen)
      ).map((f) => ({
        ...f,
        count:
          sourceFilteredApps.filter((a) => matchesStatusFilter(a, f.id, isHidden(a.id), facts.updates.has(a.id), openApps.has(a.id))).length +
          (f.id === 'updates' ? unlistedUpdates.length : 0),
      })),
    [sourceFilteredApps, isHidden, hasHidden, hasUpdates, hasOpen, openApps, facts.updates, unlistedUpdates]
  );

  // Selection reconciliation: ensure valid selection whenever filtered list changes
  useEffect(() => {
    // Reads the current choice, so an app clicked while the list loads stays selected.
    setSelectedAppId((current) =>
      current && filteredApps.some((a) => a.id === current) ? current : (filteredApps[0]?.id ?? null)
    );
  }, [filteredApps, selectedAppId]);

  const selectedApp = useMemo(() => {
    if (!selectedAppId) return null;
    return filteredApps.find((a) => a.id === selectedAppId) ?? null;
  }, [filteredApps, selectedAppId]);

  const counts = useMemo(() => {
    return computeAvailabilityCounts(applications);
  }, [applications]);

  /** Opens the Apps view with one app selected and every filter cleared, so it is visible. */
  const showApp = useCallback(
    (applicationId: string) => {
      setSearchFilter('');
      setActiveSourceFilter('all');
      setActiveStatusFilter(isHidden(applicationId) ? 'hidden' : 'all');
      setSelectedAppId(applicationId);
      onViewChange?.('applications');
    },
    [onViewChange, isHidden]
  );

  const showApps = useCallback(
    (filter: StatusFilterId) => {
      setSearchFilter('');
      setActiveSourceFilter('all');
      setActiveStatusFilter(filter);
      onViewChange?.('applications');
    },
    [onViewChange]
  );

  useEffect(() => {
    if (selectRequest) showApp(selectRequest.applicationId);
    // Only a new request (new nonce) should re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectRequest?.nonce]);

  useEffect(() => {
    if (updatesRequest) showApps('updates');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updatesRequest]);

  const handleSearchKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
    if (e.key === 'Escape') {
      if (searchFilter.length > 0) {
        e.preventDefault();
        setSearchFilter('');
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      // Enter launches exactly the selected application, and only when it can be opened.
      // It never falls back to a different application.
      if (selectedApp && canLaunch(selectedApp)) {
        openApp(selectedApp.id);
      }
    } else if (e.key === 'ArrowDown') {
      if (filteredApps.length > 0) {
        e.preventDefault();
        setSelectedAppId(filteredApps[0].id);
        cardRefs.current[0]?.focus();
      }
    }
  };

  const handleCardKeyDown = (index: number): React.KeyboardEventHandler<HTMLElement> => (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (index + 1 < filteredApps.length) {
        const nextApp = filteredApps[index + 1];
        setSelectedAppId(nextApp.id);
        cardRefs.current[index + 1]?.focus();
      }
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      if (index > 0) {
        const prevApp = filteredApps[index - 1];
        setSelectedAppId(prevApp.id);
        cardRefs.current[index - 1]?.focus();
      } else {
        searchInputRef.current?.focus();
      }
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (filteredApps.length > 0) {
        setSelectedAppId(filteredApps[0].id);
        cardRefs.current[0]?.focus();
      }
    } else if (e.key === 'End') {
      e.preventDefault();
      if (filteredApps.length > 0) {
        setSelectedAppId(filteredApps[filteredApps.length - 1].id);
        cardRefs.current[filteredApps.length - 1]?.focus();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      searchInputRef.current?.focus();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const app = filteredApps[index];
      if (app) {
        setSelectedAppId(app.id);
        if (canLaunch(app)) {
          openApp(app.id);
        }
      }
    }
  };

  return (
    <div className={`catalog-container ${className}`.trim()}>
      {askOpenApp && askOpenWindows && (
        <AlreadyOpenDialog
          application={askOpenApp}
          windows={askOpenWindows}
          onSwitch={() => switchTo(askOpenApp.id)}
          onOpenAgain={() => openAgain(askOpenApp.id)}
          onClose={() => setAskOpenId(null)}
        />
      )}
      {activeView === 'settings' ? (
        <SettingsView onHistoryCleared={() => setHistory([])} />
      ) : activeView === 'files' ? (
        <FilesView />
      ) : activeView === 'home' ? (
        <HomeView
          applications={visibleApps}
          hasDiscovered={hasDiscovered}
          history={history.filter((h) => !isHidden(h.applicationId))}
          pinned={preferences.filter((p) => p.pinned)}
          onUnpin={(id) => void editPreference(id, { kind: 'pinned', value: false })}
          pinError={preferenceError?.message}
          historyLoaded={historyLoaded}
          historyError={historyError}
          activeLaunch={activeLaunch}
          onOpenApp={openApp}
          onShowApp={showApp}
          onShowApps={showApps}
          onShowSystem={() => onViewChange?.('system')}
          onFreeSpace={() => onViewChange?.('files')}
          onShowProcess={(focus) => {
            setProcessFocus(focus);
            onViewChange?.('processes');
          }}
          onClearHistory={clearHistory}
        />
      ) : activeView === 'security' ? (
        <SecurityView />
      ) : activeView === 'ask-pip' ? (
        <AskPipView isOnline={askPipChoice.isOnline} onShow={(view) => onViewChange?.(view)} />
      ) : activeView === 'battery' ? (
        <BatteryView />
      ) : activeView === 'system' ? (
        <div id="panel-system" role="region" aria-label={t('System')}>
          <SystemMonitor />
        </div>
      ) : activeView === 'processes' ? (
        <div id="panel-processes" role="region" aria-label={t('Processes')}>
          {/* Refreshes every 5 s so the CPU % column (measured between snapshots) fills in. */}
          <ProcessMonitor pollingIntervalMs={5000} focus={processFocus ?? undefined} />
        </div>
      ) : (
        <div id="panel-applications" role="region" aria-label={t('Apps')} className="catalog-tab-content">
          <div className="catalog-toolbar">
            <div className="catalog-search-wrapper">
              <label htmlFor="catalog-search-input" className="visually-hidden">
                {t('Search applications')}
              </label>
              <svg
                className="catalog-search-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <line x1="20" y1="20" x2="16.5" y2="16.5" />
              </svg>
              <input
                ref={searchInputRef}
                id="catalog-search-input"
                className="catalog-search-input"
                type="search"
                placeholder={
                  visibleApps.length > 0
                    ? t('Search {0} apps by name or publisher', visibleApps.length)
                    : t('Search apps by name or publisher')
                }
                value={searchFilter}
                onChange={(e) => setSearchFilter(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                disabled={isLoading && !hasDiscovered}
                aria-label={t('Search applications')}
                aria-controls="catalog-app-list"
              />
              <kbd className="catalog-search-hotkey" aria-hidden="true">Ctrl K</kbd>
            </div>

            <button
              type="button"
              className="refresh-button"
              onClick={fetchDiscovery}
              disabled={isLoading}
              aria-label={t('Refresh catalog')}
              aria-busy={isLoading}
              title={t('Scan the Start menu and registry again')}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={isLoading ? 'spinning' : undefined}
              >
                <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
                <path d="M21 3v5h-5" />
              </svg>
            </button>
          </div>

          {hasDiscovered && !errorMsg && (
            <div className="catalog-filters">
              <div className="catalog-status-filters" role="group" aria-label={t('Filter by status')}>
                {statusChips.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`filter-chip ${f.id === 'updates' ? 'updates' : ''} ${statusFilter === f.id ? 'active' : ''}`}
                    onClick={() => setActiveStatusFilter(f.id)}
                    aria-pressed={statusFilter === f.id}
                  >
                    {t(f.label)}
                    <span className="filter-chip-count" aria-hidden="true">
                      {f.count}
                    </span>
                  </button>
                ))}
              </div>
              <label htmlFor="catalog-source-select" className="visually-hidden">
                {t('Where the app was found')}
              </label>
              <select
                id="catalog-source-select"
                className="catalog-source-select"
                value={activeSourceFilter}
                onChange={(e) => setActiveSourceFilter(e.target.value as SourceFilterId)}
              >
                {SOURCE_FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {t(f.label)}
                  </option>
                ))}
              </select>
              <span className="catalog-count-indicator" aria-live="polite">
                {visibleApps.length === filteredApps.length && statusFilter !== 'hidden'
                  ? filteredApps.length === 1
                    ? t('Showing 1 app')
                    : t('Showing {0} apps', filteredApps.length)
                  : t('Showing {0} of {1} apps', filteredApps.length, statusFilter === 'hidden' ? applications.length : visibleApps.length)}
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="error-banner" role="alert">
              <p className="error-message">{t('Applications could not be loaded.')}</p>
              <p className="error-detail">{errorMsg}</p>
              <div className="error-actions">
                <button
                  type="button"
                  className="retry-button"
                  onClick={fetchDiscovery}
                  aria-label={t('Retry application discovery')}
                >
                  {t('Retry')}
                </button>
              </div>
            </div>
          )}

          {facts.uninstalled && (
            <p className="catalog-notice" role="status">
              {facts.uninstalled.isRemoved
                ? t('{0} was uninstalled.', facts.uninstalled.name)
                : t('{0} is still installed.', facts.uninstalled.name)}
            </p>
          )}

          {partialFailures.length > 0 && (
            <div className="warning-banner" role="status">
              <strong>{t('Partial Discovery Notice:')}</strong>{' '}{t('Some registry or directory locations could not be scanned:')}
              <ul>
                {partialFailures.map((failure, idx) => (
                  <li key={idx}>{translateMessage(failure)}</li>
                ))}
              </ul>
            </div>
          )}

          {isLoading && !hasDiscovered ? (
            <div className="loading-state" role="status">
              <p>{t('Loading applications...')}</p>
            </div>
          ) : applications.length === 0 && hasDiscovered && !errorMsg ? (
            <div className="empty-state" role="status">
              <p className="empty-title">{t('No applications found.')}</p>
              <p className="empty-subtitle">{t('Try refreshing the application catalog.')}</p>
            </div>
          ) : (
            <div className="catalog-master-detail">
              <div className="catalog-master-pane">
                {filteredApps.length > 0 && (
                  <div className={`catalog-columns ${facts.screenTime ? '' : 'no-time'}`.trim()}>
                    <span>{t('App')}</span>
                    <SortButton column="size" label={t('Size')} order={sortOrder} onSort={setSortOrder} />
                    {facts.screenTime && (
                      <SortButton column="time" label={t('Screen time')} order={sortOrder} onSort={setSortOrder} />
                    )}
                  </div>
                )}
                {filteredApps.length === 0 ? (
                  (statusFilter !== 'updates' || searchFilter) && (
                    <div className="empty-state" role="status">
                      <p>{t('No applications match your filter.')}</p>
                    </div>
                  )
                ) : (
                  <div
                    id="catalog-app-list"
                    className={`catalog-list ${facts.screenTime ? '' : 'no-time'}`.trim()}
                    role="listbox"
                    aria-label={t('Apps')}
                  >
                    {filteredApps.map((app, index) => {
                      const isSelected = selectedAppId === app.id;
                      return (
                        <ApplicationCard
                          key={app.id}
                          cardRef={(el) => {
                            cardRefs.current[index] = el;
                          }}
                          // Roving tab stop: only the selected row is in the Tab order.
                          tabIndex={isSelected ? 0 : -1}
                          isSelected={isSelected}
                          onClick={() => setSelectedAppId(app.id)}
                          onKeyDown={handleCardKeyDown(index)}
                          application={app}
                          showLaunchButton={false}
                          sizeBytes={facts.details.get(app.id)?.sizeBytes ?? null}
                          screenSeconds={facts.screenTime ? todayOf(app) : undefined}
                          hasUpdate={facts.updates.has(app.id)}
                          openCount={openApps.get(app.id)?.length}
                        />
                      );
                    })}
                  </div>
                )}

                {statusFilter === 'updates' && !searchFilter && unlistedUpdates.length > 0 && (
                  <section className="catalog-more-updates" aria-labelledby="catalog-more-updates-title">
                    <h3 id="catalog-more-updates-title">{t('More updates')}</h3>
                    <p className="settings-muted">{t('Parts of Windows, tools and apps that are not in the list above.')}</p>
                    <ul>
                      {unlistedUpdates.map((update) => (
                        <li key={update.id}>
                          <span>{update.name}</span>
                          <UpdateAppButton
                            update={update}
                            isUpdating={facts.updatingId === update.id}
                            isBusy={facts.updatingId !== null}
                            onUpdate={facts.startUpdate}
                          />
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {hasDiscovered && !errorMsg && (
                  <details className="catalog-discovery-details">
                    <summary>{t('Discovery details')}</summary>
                    <div className="summary-bar" role="region" aria-label={t('Catalog summary metrics')}>
                      <div className="summary-item">
                        {t('Found:')}{' '}<strong>{counts.total}</strong>
                      </div>
                      <div className="summary-item">
                        {t('Ready:')}{' '}<strong className="summary-value-available">{counts.available}</strong>
                      </div>
                      <div className="summary-item">
                        {t('Listed only:')}{' '}
                        <strong className="summary-value-incomplete">{counts.unverified + counts.incomplete}</strong>
                      </div>
                      {counts.missing > 0 && (
                        <div className="summary-item">
                          {t('Missing:')}{' '}<strong className="summary-value-missing">{counts.missing}</strong>
                        </div>
                      )}
                    </div>
                    {scannedSources.length > 0 && (
                      <div className="sources-list" aria-label={t('Scanned sources')}>
                        {scannedSources.map((source, idx) => (
                          <span key={idx} className="source-pill">
                            ✓ {source}
                          </span>
                        ))}
                      </div>
                    )}
                  </details>
                )}
              </div>

              <div className="catalog-inspector-pane">
                <ApplicationInspector
                  application={selectedApp}
                  launchStatus={activeLaunch && selectedApp && activeLaunch.applicationId === selectedApp.id ? activeLaunch.status : undefined}
                  launchedPid={activeLaunch && selectedApp && activeLaunch.applicationId === selectedApp.id ? activeLaunch.launchedPid : undefined}
                  launchErrorMessage={activeLaunch && selectedApp && activeLaunch.applicationId === selectedApp.id ? activeLaunch.errorMessage : undefined}
                  launchErrorCode={activeLaunch && selectedApp && activeLaunch.applicationId === selectedApp.id ? activeLaunch.errorCode : undefined}
                  onLaunchRequest={() => selectedApp && openAgain(selectedApp.id)}
                  openWindows={selectedApp ? openApps.get(selectedApp.id) : undefined}
                  onSwitch={() => selectedApp && switchTo(selectedApp.id)}
                  onLaunchSuccess={onLaunchSuccess}
                  onLaunchError={onLaunchError}
                  preference={selectedApp ? preferenceById.get(selectedApp.id) : undefined}
                  onEditPreference={(edit) =>
                    selectedApp ? editPreference(selectedApp.id, edit) : Promise.resolve(false)
                  }
                  preferenceError={
                    preferenceError?.applicationId === selectedApp?.id ? preferenceError?.message : null
                  }
                  isSavingPreference={isSavingPreference}
                  facts={facts}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
