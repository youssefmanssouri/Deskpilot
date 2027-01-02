import { useEffect, useLayoutEffect, useState, useCallback } from 'react';
import { useAskPipChoice } from './lib/askPip';
import {
  deskpilotApi,
  type AppStatusDto,
  type NavigateRequestDto,
  type ShortcutStatusDto,
} from './lib/ipc';
import {
  isTauriRuntime,
  NAVIGATE_EVENT,
  onTauriEvent,
  SHORTCUT_CHANGED_EVENT,
  SHOW_APP_UPDATES_EVENT,
  UPDATE_NOW_EVENT,
} from './lib/tauriEnv';
import { applyAppearance } from './lib/appearance';
import { useAppUpdates, watchAppUpdates } from './lib/appUpdates';
import { useSecurity, watchSecurity } from './lib/security';
import { installUpdate, startUpdateChecks } from './lib/updates';
import { ShortcutNotice } from './components/ShortcutNotice';
import { UpdateCard } from './components/UpdateCard';
import {
  ApplicationCatalog,
  type CatalogView,
  SystemMetricsProvider,
  useSharedSystemMetrics,
  formatUptime,
  getGreeting,
} from './components';
import './App.css';
import { applyLanguage, localizeQuantity, t, translateMessage, useLanguage } from './lib/i18n';

/**
 * Returns the CSS modifier class for an availability state.
 * Preserves the exact ternary conditional formatting from DeskPilot Phase 3.
 */
export function getBadgeClass(availability: string): string {
  return availability === 'Available'
    ? 'badge-available'
    : availability === 'Unverified'
      ? 'badge-unverified'
      : availability === 'MissingTarget'
        ? 'badge-missing'
        : 'badge-incomplete';
}

/**
 * Returns header title and descriptive subtitle based on the active catalog view.
 */
export function getHeaderInfo(
  view: CatalogView,
  now: Date = new Date()
): { title: string; subtitle: string } {
  switch (view) {
    case 'settings':
      return {
        title: t('Settings'),
        subtitle: t('Theme, shortcut, startup and privacy.'),
      };
    case 'home':
      return {
        title: getGreeting(now),
        subtitle: t('Everything on this PC, one shortcut away.'),
      };
    case 'files':
      return {
        title: t('Files'),
        subtitle: t('Free up space, and rename or convert many files at once.'),
      };
    case 'processes':
      return {
        title: t('Processes'),
        subtitle: t('What is running on this PC right now. Read-only.'),
      };
    case 'system':
      return {
        title: t('System'),
        subtitle: t('Processor, memory, drives and uptime.'),
      };
    case 'security':
      return {
        title: t('Security'),
        subtitle: t('Checks your files for viruses with Microsoft Defender.'),
      };
    case 'ask-pip':
      return {
        title: t('Ask Pip'),
        subtitle: t('Your questions about DeskPilot, answered.'),
      };
    case 'battery':
      return {
        title: t('Battery'),
        subtitle: t('Which apps use your battery the most.'),
      };
    case 'applications':
    default:
      return {
        title: t('Apps'),
        subtitle: t('Search, filter and open the apps installed on this PC.'),
      };
  }
}

function SidebarTelemetryPulse() {
  const shared = useSharedSystemMetrics();
  const uptimeStr = shared?.metrics ? formatUptime(shared.metrics.system.uptimeSeconds) : null;
  const cpuStr = shared?.metrics ? localizeQuantity(`${shared.metrics.cpu.utilizationPercent.toFixed(1)}%`) : null;

  return (
    <div className="sidebar-pulse-card" role="region" aria-label={t('System summary')}>
      <div className="sidebar-pulse-header">
        <span className="sidebar-pulse-dot" aria-hidden="true" />
        <span>{t('System')}</span>
      </div>
      <div className="sidebar-pulse-metrics">
        <div className="sidebar-pulse-item">
          <span className="sidebar-pulse-label">{t('Uptime')}</span>
          <span className="sidebar-pulse-value">{uptimeStr ?? '—'}</span>
        </div>
        <div className="sidebar-pulse-item">
          <span className="sidebar-pulse-label">{t('CPU Load')}</span>
          <span className="sidebar-pulse-value">{cpuStr ?? '—'}</span>
        </div>
      </div>
    </div>
  );
}

function AppContent() {
  const [appStatus, setAppStatus] = useState<AppStatusDto | null>(null);
  const [activeView, setActiveView] = useState<CatalogView>('home');
  const [selectRequest, setSelectRequest] = useState<{ applicationId: string; nonce: number } | null>(null);
  const [shortcut, setShortcut] = useState<ShortcutStatusDto | null>(null);

  // Every page starts at its top. Before the page's own effects, which may scroll to an app.
  useLayoutEffect(() => {
    const workspace = document.getElementById('app-workspace-content');
    if (workspace) workspace.scrollTop = 0;
  }, [activeView]);

  // The quick launcher asks the main window to show a view or a specific app.
  useEffect(() => {
    return onTauriEvent<NavigateRequestDto>(NAVIGATE_EVENT, (req) => {
      const views: CatalogView[] = ['home', 'applications', 'files', 'processes', 'system', 'security', 'battery', 'ask-pip', 'settings'];
      if (!views.includes(req.view)) return;
      setActiveView(req.view);
      if (req.applicationId) {
        setSelectRequest({ applicationId: req.applicationId, nonce: Date.now() });
      }
    });
  }, []);

  // Newer versions of other apps, for the number in the sidebar.
  const appUpdateCount = useAppUpdates().updates.length;
  const harmfulCount = useSecurity()?.findings.length ?? 0;
  // Only on a PC with a battery.
  const [hasBattery, setHasBattery] = useState(false);
  useEffect(() => {
    deskpilotApi
      .getBatteryUse()
      .then((use) => setHasBattery(Boolean(use?.battery)))
      .catch(() => {});
  }, []);
  const askPipChoice = useAskPipChoice();
  const [updatesRequest, setUpdatesRequest] = useState(0);
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const stops = [
      watchAppUpdates(),
      watchSecurity(),
      // The buttons of the Windows notifications.
      onTauriEvent(SHOW_APP_UPDATES_EVENT, () => setUpdatesRequest((n) => n + 1)),
      onTauriEvent(UPDATE_NOW_EVENT, () => void installUpdate()),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);

  const refreshShortcut = useCallback(() => {
    deskpilotApi.getLauncherShortcut().then(setShortcut).catch(() => {});
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    refreshShortcut();
    return onTauriEvent(SHORTCUT_CHANGED_EVENT, refreshShortcut);
  }, [refreshShortcut]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    deskpilotApi
      .getSettings()
      .then((s) => {
        if (!s) return;
        applyAppearance(s);
        applyLanguage(s.language);
      })
      .catch(() => {});
  }, []);

  // Keep the sidebar shortcut hint current after it is changed in Settings.
  useEffect(() => {
    if (activeView !== 'settings' || !isTauriRuntime()) return;
    return refreshShortcut;
  }, [activeView, refreshShortcut]);

  useEffect(() => {
    deskpilotApi.getAppStatus().then(setAppStatus).catch(() => null);
  }, []);

  const version = appStatus?.version;
  useEffect(() => {
    if (!version || !isTauriRuntime()) return;
    return startUpdateChecks(version);
  }, [version]);

  // Apps launched from an elevated DeskPilot inherit administrator rights.
  const [isElevated, setIsElevated] = useState(false);
  useEffect(() => {
    deskpilotApi
      .isRunningElevated()
      .then((elevated) => setIsElevated(elevated === true))
      .catch(() => {});
  }, []);

  // Set when Ctrl+K is pressed on Home: switch to Apps, then focus its search once rendered.
  const [pendingSearchFocus, setPendingSearchFocus] = useState(false);

  useEffect(() => {
    if (pendingSearchFocus && activeView === 'applications') {
      setPendingSearchFocus(false);
      const searchInput = document.getElementById('catalog-search-input') as HTMLInputElement | null;
      searchInput?.focus();
      searchInput?.select();
    }
  }, [pendingSearchFocus, activeView]);

  const focusSearchInput = useCallback(() => {
    if (activeView === 'home') {
      setPendingSearchFocus(true);
      setActiveView('applications');
    } else if (activeView === 'applications') {
      const searchInput = document.getElementById('catalog-search-input') as HTMLInputElement | null;
      if (searchInput) {
        searchInput.focus();
        searchInput.select();
      }
    } else if (activeView === 'processes') {
      const processSearchInput = document.getElementById('process-search-input') as HTMLInputElement | null;
      if (processSearchInput) {
        processSearchInput.focus();
        processSearchInput.select();
      }
    }
  }, [activeView]);

  // Context-aware Ctrl+K / Cmd+K hotkey focusing active view search input
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        const target = e.target as HTMLElement | null;
        const isFormElement =
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable);

        const isSearchInput =
          target &&
          (target.id === 'catalog-search-input' || target.id === 'process-search-input');

        // Do not hijack Ctrl+K while typing in non-search form elements
        if (isFormElement && !isSearchInput) {
          return;
        }

        if (activeView === 'home' || activeView === 'applications' || activeView === 'processes') {
          e.preventDefault();
          focusSearchInput();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeView, focusSearchInput]);

  const headerInfo = getHeaderInfo(activeView);

  return (
    <div className="app-shell">
      {/* Persistent Navigation Sidebar */}
      <aside className="app-sidebar" aria-label={t('Main Navigation')}>
        <div className="app-sidebar-top">
          <div className="app-sidebar-brand">
            {/* DeskPilot "dp" monogram; source of truth: docs/brand/deskpilot-mark.svg */}
            <svg className="app-brand-icon" viewBox="0 0 100 100" fill="currentColor" aria-hidden="true">
              <circle cx="50" cy="50" r="20" fill="none" stroke="currentColor" strokeWidth="13" />
              <rect x="63.5" y="6" width="13" height="50" rx="6.5" />
              <rect x="23.5" y="44" width="13" height="50" rx="6.5" />
            </svg>
            <span className="app-brand-title">DeskPilot</span>
            {appStatus && (
              <span className="app-brand-badge" title={t('Core v{0} ({1})', appStatus.version, appStatus.environment)}>
                {`v${appStatus.version}`}
              </span>
            )}
          </div>

          <nav className="app-sidebar-nav" aria-label={t('Views')}>
            <button
              type="button"
              className={`app-nav-button ${activeView === 'home' ? 'active' : ''}`}
              onClick={() => setActiveView('home')}
              aria-current={activeView === 'home' ? 'page' : undefined}
              aria-label={t('Home')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="7" height="9" rx="2" />
                <rect x="14" y="3" width="7" height="5" rx="2" />
                <rect x="14" y="12" width="7" height="9" rx="2" />
                <rect x="3" y="16" width="7" height="5" rx="2" />
              </svg>
              <span className="app-nav-label">{t('Home')}</span>
            </button>

            <button
              type="button"
              className={`app-nav-button ${activeView === 'applications' ? 'active' : ''}`}
              onClick={() => setActiveView('applications')}
              aria-current={activeView === 'applications' ? 'page' : undefined}
              aria-label={t('Apps')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="3" y1="9" x2="21" y2="9" />
                <line x1="9" y1="21" x2="9" y2="9" />
              </svg>
              <span className="app-nav-label">{t('Apps')}</span>
              {appUpdateCount > 0 && (
                <span
                  className="app-nav-count"
                  title={appUpdateCount === 1 ? t('1 app has an update') : t('{0} apps have updates', appUpdateCount)}
                >
                  {appUpdateCount}
                </span>
              )}
            </button>

            <button
              type="button"
              className={`app-nav-button ${activeView === 'files' ? 'active' : ''}`}
              onClick={() => setActiveView('files')}
              aria-current={activeView === 'files' ? 'page' : undefined}
              aria-label={t('Files')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M8 3h7l5 5v9H8z" />
                <path d="M4 7v14h12" />
              </svg>
              <span className="app-nav-label">{t('Files')}</span>
            </button>

            <button
              type="button"
              className={`app-nav-button ${activeView === 'processes' ? 'active' : ''}`}
              onClick={() => setActiveView('processes')}
              aria-current={activeView === 'processes' ? 'page' : undefined}
              aria-label={t('Processes')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              <span className="app-nav-label">{t('Processes')}</span>
            </button>

            <button
              type="button"
              className={`app-nav-button ${activeView === 'system' ? 'active' : ''}`}
              onClick={() => setActiveView('system')}
              aria-current={activeView === 'system' ? 'page' : undefined}
              aria-label={t('System')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
              </svg>
              <span className="app-nav-label">{t('System')}</span>
            </button>

            <button
              type="button"
              className={`app-nav-button ${activeView === 'security' ? 'active' : ''}`}
              onClick={() => setActiveView('security')}
              aria-current={activeView === 'security' ? 'page' : undefined}
              aria-label={t('Security')}
            >
              <svg
                className="app-nav-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6Z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
              <span className="app-nav-label">{t('Security')}</span>
              {harmfulCount > 0 && (
                <span
                  className="app-nav-count app-nav-alert"
                  title={harmfulCount === 1 ? t('1 harmful file') : t('{0} harmful files', harmfulCount)}
                >
                  {harmfulCount}
                </span>
              )}
            </button>

            {hasBattery && (
              <button
                type="button"
                className={`app-nav-button ${activeView === 'battery' ? 'active' : ''}`}
                onClick={() => setActiveView('battery')}
                aria-current={activeView === 'battery' ? 'page' : undefined}
                aria-label={t('Battery')}
              >
                <svg
                  className="app-nav-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <rect x="2" y="7" width="17" height="10" rx="2.5" />
                  <path d="M22 11v2M6 10v4M10 10v4" />
                </svg>
                <span className="app-nav-label">{t('Battery')}</span>
              </button>
            )}

            {askPipChoice.isShown && (
              <button
                type="button"
                className={`app-nav-button ${activeView === 'ask-pip' ? 'active' : ''}`}
                onClick={() => setActiveView('ask-pip')}
                aria-current={activeView === 'ask-pip' ? 'page' : undefined}
                aria-label={t('Ask Pip')}
              >
                <svg
                  className="app-nav-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z" />
                  <path d="M9 12h.01M13 12h.01M17 12h.01" />
                </svg>
                <span className="app-nav-label">{t('Ask Pip')}</span>
              </button>
            )}
          </nav>
        </div>

        <div className="app-sidebar-bottom">
          <button
            type="button"
            className={`app-nav-button ${activeView === 'settings' ? 'active' : ''}`}
            onClick={() => setActiveView('settings')}
            aria-current={activeView === 'settings' ? 'page' : undefined}
            aria-label={t('Settings')}
          >
            <svg
              className="app-nav-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
              <circle cx="9" cy="6" r="2" />
              <circle cx="15" cy="12" r="2" />
              <circle cx="8" cy="18" r="2" />
            </svg>
            <span className="app-nav-label">{t('Settings')}</span>
          </button>
          {shortcut && (
            <button
              type="button"
              className={`sidebar-launcher-hint ${shortcut.registered ? '' : 'warning'}`.trim()}
              title={shortcut.message ? translateMessage(shortcut.message) : t('Open the quick launcher')}
              onClick={() => void deskpilotApi.openLauncher().catch(() => {})}
            >
              {shortcut.registered ? (
                <>
                  <kbd>{shortcut.accelerator}</kbd>
                  <span>{t('opens the quick launcher from anywhere')}</span>
                </>
              ) : (
                <span>{t('Open the quick launcher')}</span>
              )}
            </button>
          )}
          <SidebarTelemetryPulse />
        </div>
      </aside>

      {/* Main Column */}
      <div className="app-main-layout">
        {/* Top Header */}
        <header className="app-header">
          <div className="app-header-left">
            <div className="app-header-title">
              <h1>{headerInfo.title}</h1>
            </div>
            <p className="app-header-subtitle">
              {headerInfo.subtitle}
            </p>
          </div>
        </header>

        {/* Main Workspace */}
        <main className="app-workspace" id="app-workspace-content">
          <div className="container">
            {isElevated && (
              <div className="app-elevation-banner" role="alert">
                <strong>{t('DeskPilot is running as administrator.')}</strong>{' '}{t('Apps you launch from it also get administrator rights. For everyday use, close DeskPilot and open it normally.')}
              </div>
            )}
            <UpdateCard onHome={activeView === 'home'} />
            {activeView === 'home' && shortcut && (
              <ShortcutNotice
                shortcut={shortcut}
                onChanged={refreshShortcut}
                onChoose={() => setActiveView('settings')}
              />
            )}
            <ApplicationCatalog
              activeView={activeView}
              onViewChange={setActiveView}
              selectRequest={selectRequest}
              updatesRequest={updatesRequest}
            />
          </div>
        </main>
      </div>
    </div>
  );
}

function App() {
  useLanguage();
  return (
    <SystemMetricsProvider defaultRefreshMode="5s">
      <AppContent />
    </SystemMetricsProvider>
  );
}

export default App;
