import type { AppPreferenceDto, ApplicationDto, DriveMetricsDto, LaunchHistoryEntryDto } from '../lib/ipc';
import { AppIcon } from './AppIcon';
import { CoPilot } from './CoPilot';
import { usePipEnabled } from './pipRules';
import { getAppInitials } from './appInitials';
import { CpuSparkline } from './CpuSparkline';
import { canLaunch } from './launchPolicy';
import { isWindowsDrive } from './pipTips';
import type { ProcessFocus } from './ProcessMonitor';
import { formatBytes, formatUptime } from './SystemMonitor';
import type { ActiveLaunchState } from './useApplicationLauncher';
import { useSharedSystemMetrics } from './useSystemMetrics';
import './HomeView.css';
import { localizeQuantity, t } from '../lib/i18n';

/** Maximum recent launches kept, matching the backend's MAX_HISTORY_ENTRIES. */
export const MAX_RECENT_ENTRIES = 100;
/** Recent apps shown as cards on Home. */
export const RECENT_CARDS_SHOWN = 6;
/** Drives at or above this usage appear under "Needs attention". */
export const DRIVE_ATTENTION_PERCENT = 75;

/** "Good morning" (05:00-11:59), "Good afternoon" (12:00-17:59), "Good evening" otherwise. */
export function getGreeting(now: Date = new Date()): string {
  const h = now.getHours();
  if (h >= 5 && h < 12) return t('Good morning');
  if (h >= 12 && h < 18) return t('Good afternoon');
  return t('Good evening');
}

/** Short relative time: "Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago". */
export function formatRelativeTime(thenMs: number, nowMs: number = Date.now()): string {
  const diff = Math.max(0, nowMs - thenMs);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return t('Just now');
  if (min < 60) return t('{0} min ago', min);
  const hours = Math.floor(min / 60);
  if (hours < 24) return t('{0} h ago', hours);
  const days = Math.floor(hours / 24);
  if (days === 1) return t('Yesterday');
  return t('{0} days ago', days);
}

/**
 * Frontend mirror of the backend's push rule: newest first, one entry per app,
 * launch counts added up, at most MAX_RECENT_ENTRIES. Used to update Home immediately after a launch;
 * the backend file stays the source of truth on the next load.
 */
export function pushRecentEntry(
  entries: LaunchHistoryEntryDto[],
  entry: LaunchHistoryEntryDto
): LaunchHistoryEntryDto[] {
  const earlier = entries.find((e) => e.applicationId === entry.applicationId);
  const week: [number, number][] = [[Math.floor(entry.launchedAtMs / 3_600_000), 1], ...(earlier?.week ?? [])];
  return [
    // The hour counts come from the backend on the next load.
    {
      ...entry,
      launchCount: entry.launchCount + (earlier?.launchCount ?? 0),
      ...(earlier?.hourCounts && { hourCounts: earlier.hourCounts }),
      week,
    },
    ...entries.filter((e) => e.applicationId !== entry.applicationId),
  ].slice(0, MAX_RECENT_ENTRIES);
}

export interface HomeViewProps {
  /** Apps to summarize; hidden ones are left out by the caller. */
  applications: ApplicationDto[];
  hasDiscovered: boolean;
  history: LaunchHistoryEntryDto[];
  /** Pinned apps in order, including any that are no longer installed. */
  pinned?: AppPreferenceDto[];
  onUnpin?: (applicationId: string) => void;
  pinError?: string | null;
  historyLoaded: boolean;
  historyError: string | null;
  activeLaunch: ActiveLaunchState | null;
  onOpenApp: (applicationId: string) => void;
  onShowApp: (applicationId: string) => void;
  onShowApps: (filter: 'ready' | 'attention') => void;
  onShowSystem: () => void;
  /** Shows what can be deleted from the Windows drive. */
  onFreeSpace: () => void;
  onShowProcess: (focus: ProcessFocus) => void;
  onClearHistory: () => void;
  /** Injectable clock for deterministic tests. */
  nowMs?: number;
}

/**
 * Home: a summary of this PC built only from data DeskPilot already has
 * (catalog, shared system metrics) plus the local launch history.
 */
export function HomeView({
  applications,
  hasDiscovered,
  history,
  pinned = [],
  onUnpin,
  pinError,
  historyLoaded,
  historyError,
  activeLaunch,
  onOpenApp,
  onShowApp,
  onShowApps,
  onShowSystem,
  onFreeSpace,
  onShowProcess,
  onClearHistory,
  nowMs,
}: HomeViewProps) {
  const shared = useSharedSystemMetrics();
  const showPip = usePipEnabled();
  const metrics = shared?.metrics ?? null;
  const now = nowMs ?? Date.now();

  const readyCount = applications.filter(canLaunch).length;
  const attentionApps = applications.filter((a) => a.availability === 'MissingTarget');
  const fullDrives = (metrics?.storage.drives ?? []).filter(
    (d) => d.usedPercent >= DRIVE_ATTENTION_PERCENT
  );
  const showDrive = (drive: DriveMetricsDto) => (isWindowsDrive(drive) ? onFreeSpace() : onShowSystem());
  const appsById = new Map(applications.map((a) => [a.id, a]));
  const recent = history.slice(0, RECENT_CARDS_SHOWN);

  /** One app card: icon, name, a line of text and an Open button. */
  const appTile = (
    entry: { applicationId: string; displayName: string },
    note: string,
    onRemove?: () => void
  ) => {
    const app = appsById.get(entry.applicationId);
    const status = activeLaunch?.applicationId === entry.applicationId ? activeLaunch.status : null;
    const isGone = hasDiscovered && !app;
    const canOpen = hasDiscovered && !!app && canLaunch(app);
    return (
      <li key={entry.applicationId} className="home-recent-card">
        {/* Ask for the real icon only once the app is in the catalog: before
            discovery finishes the backend cannot know its executable yet. */}
        {app ? (
          <AppIcon
            applicationId={entry.applicationId}
            displayName={entry.displayName}
            className="home-recent-tile"
          />
        ) : (
          <span className="home-recent-tile" aria-hidden="true">
            {getAppInitials(entry.displayName)}
          </span>
        )}
        <span className="home-recent-name">{entry.displayName}</span>
        <span className="home-recent-when">
          {status === 'launching'
            ? t('Opening…')
            : status === 'launched'
              ? t('Opened just now')
              : isGone
                ? t('No longer found')
                : note}
        </span>
        {status === 'failed' && (
          <button
            type="button"
            className="home-recent-failed"
            onClick={() => onShowApp(entry.applicationId)}
          >
            {t('Couldn\'t open · Details')}
          </button>
        )}
        {isGone && onRemove && (
          <button
            type="button"
            className="home-recent-failed"
            onClick={onRemove}
            aria-label={t('Unpin {0}', entry.displayName)}
          >
            {t('Unpin')}
          </button>
        )}
        <button
          type="button"
          className="home-recent-open"
          disabled={!canOpen || status === 'launching'}
          onClick={() => onOpenApp(entry.applicationId)}
          aria-label={t('Open {0}', entry.displayName)}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M7 17 17 7M9 7h8v8" />
          </svg>
        </button>
      </li>
    );
  };

  const cpu = metrics?.cpu.utilizationPercent ?? null;
  const memPct = metrics?.memory.usedPercent ?? null;
  const ringRadius = 46;
  const ringCirc = 2 * Math.PI * ringRadius;

  return (
    <div className="home-view" role="region" aria-label={t('Home')}>
      <div className="home-grid">
        {showPip && (
          <CoPilot
            applications={applications}
            history={history}
            launching={activeLaunch?.status === 'launching'}
            justLaunched={activeLaunch?.status === 'launched'}
            cpuHistory={shared?.cpuHistory ?? []}
            memoryPercent={metrics?.memory.usedPercent ?? null}
            drives={metrics?.storage.drives ?? []}
            now={new Date(now)}
            onOpenApp={onOpenApp}
            onShowProcess={onShowProcess}
            onShowSystem={onShowSystem}
            onFreeSpace={onFreeSpace}
          />
        )}
        {/* At a glance */}
        <section className="home-card home-card--ink" aria-labelledby="home-glance-title">
          <h2 id="home-glance-title" className="home-card-title">
            {t('Your PC at a glance')}
          </h2>
          <div className="home-glance-numbers">
            <div className="home-glance-number">
              <strong>{hasDiscovered ? applications.length : '—'}</strong>
              <span>{t('apps found')}</span>
            </div>
            <div className="home-glance-divider" aria-hidden="true" />
            <div className="home-glance-number">
              <strong className="home-glance-uptime">
                {metrics ? formatUptime(metrics.system.uptimeSeconds) : '—'}
              </strong>
              <span>{t('PC running for')}</span>
            </div>
          </div>
          <div className="home-glance-tiles">
            <button type="button" className="home-tile" onClick={() => onShowApps('ready')}>
              <strong>{readyCount}</strong>
              <span>{t('Ready')}</span>
            </button>
            <button
              type="button"
              className="home-tile"
              onClick={() =>
                !attentionApps.length && fullDrives.length ? showDrive(fullDrives[0]) : onShowApps('attention')
              }
            >
              <strong>{attentionApps.length + fullDrives.length}</strong>
              <span>{t('Need attention')}</span>
            </button>
            <button type="button" className="home-tile" onClick={onShowSystem}>
              <strong>{metrics ? metrics.storage.drives.length : '—'}</strong>
              <span>{metrics?.storage.drives.length === 1 ? t('Drive') : t('Drives')}</span>
            </button>
          </div>
        </section>

        {/* Processor */}
        <section className="home-card" aria-labelledby="home-cpu-title">
          <div className="home-card-head">
            <h2 id="home-cpu-title" className="home-card-title">
              {t('Processor')}
            </h2>
            <span className="home-pill">{cpu === null ? '—' : localizeQuantity(`${cpu.toFixed(0)}%`)}</span>
          </div>
          <p className="home-card-meta">{t('CPU load')}</p>
          <div className="home-sparkline">
            <CpuSparkline samples={shared?.cpuHistory ?? []} width={260} height={72} />
          </div>
          <p className="home-card-meta">{metrics?.cpu.brandName ?? t('Waiting for the first sample…')}</p>
        </section>

        {/* Memory */}
        <section className="home-card" aria-labelledby="home-mem-title">
          <h2 id="home-mem-title" className="home-card-title">
            {t('Memory')}
          </h2>
          <div className="home-memory">
            <svg className="home-ring" viewBox="0 0 110 110" role="img" aria-label={memPct === null ? t('Memory use unknown') : t('{0}% of memory in use', memPct.toFixed(0))}>
              <circle cx="55" cy="55" r={ringRadius} className="home-ring-track" />
              <circle
                cx="55"
                cy="55"
                r={ringRadius}
                className="home-ring-value"
                strokeDasharray={`${((memPct ?? 0) / 100) * ringCirc} ${ringCirc}`}
                transform="rotate(-90 55 55)"
              />
              <text x="55" y="55" className="home-ring-label">
                {memPct === null ? '—' : localizeQuantity(`${memPct.toFixed(0)}%`)}
              </text>
            </svg>
            <dl className="home-memory-legend">
              <dt>{t('In use')}</dt>
              <dd>{metrics ? formatBytes(metrics.memory.usedBytes) : '—'}</dd>
              <dt>{t('Free')}</dt>
              <dd>{metrics ? formatBytes(metrics.memory.availableBytes) : '—'}</dd>
            </dl>
          </div>
          <button type="button" className="home-link-button" onClick={onShowSystem}>
            {t('Open System')}
          </button>
        </section>

        {pinned.length > 0 && (
          <section className="home-card home-card--full home-pinned" aria-labelledby="home-pinned-title">
            <h2 id="home-pinned-title" className="home-card-title">
              {t('Pinned apps')}
            </h2>
            {pinError && (
              <p className="home-error" role="alert">
                {pinError}
              </p>
            )}
            <ul className="home-recent-list">
              {pinned.map((p) =>
                appTile(
                  p,
                  p.alias ? t('Alias: {0}', p.alias) : (appsById.get(p.applicationId)?.publisher ?? ''),
                  onUnpin && (() => onUnpin(p.applicationId))
                )
              )}
            </ul>
          </section>
        )}

        {/* Needs attention */}
        <section className="home-card" aria-labelledby="home-attention-title">
          <div className="home-card-head">
            <h2 id="home-attention-title" className="home-card-title">
              {t('Needs attention')}
            </h2>
            <span className="home-card-meta">{attentionApps.length + fullDrives.length}</span>
          </div>
          {attentionApps.length + fullDrives.length === 0 ? (
            <p className="home-empty">{hasDiscovered ? t('Nothing needs attention.') : t('Checking…')}</p>
          ) : (
            <ul className="home-attention-list">
              {attentionApps.slice(0, 5).map((app) => (
                <li key={app.id}>
                  <span className={`home-attention-dot home-attention-dot--${app.availability}`} aria-hidden="true" />
                  <span className="home-attention-text">
                    <span className="home-attention-name">{app.displayName}</span>
                    <span className="home-attention-why">{t('Program file is missing')}</span>
                  </span>
                  <button
                    type="button"
                    className="home-link-button"
                    onClick={() => onShowApp(app.id)}
                    aria-label={t('View {0}', app.displayName)}
                  >
                    {t('View')}
                  </button>
                </li>
              ))}
              {fullDrives.map((d) => (
                <li key={d.rootPath}>
                  <span className="home-attention-dot home-attention-dot--drive" aria-hidden="true" />
                  <span className="home-attention-text">
                    <span className="home-attention-name">
                      {t('Drive {0} is {1}% full', d.rootPath, d.usedPercent.toFixed(0))}
                    </span>
                    <span className="home-attention-why">{t('{0} free', formatBytes(d.availableBytes))}</span>
                  </span>
                  <button
                    type="button"
                    className="home-link-button"
                    onClick={() => showDrive(d)}
                    aria-label={
                      isWindowsDrive(d) ? t('Free up space on {0}', d.rootPath) : t('View drive {0}', d.rootPath)
                    }
                  >
                    {isWindowsDrive(d) ? t('Free up space') : t('View')}
                  </button>
                </li>
              ))}
              {attentionApps.length > 5 && (
                <li className="home-attention-more">
                  <button type="button" className="home-link-button" onClick={() => onShowApps('attention')}>
                    {t('Show all {0} apps that need attention', attentionApps.length)}
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
        {/* Recent apps */}
        <section className="home-card home-card--wide home-recent" aria-labelledby="home-recent-title">
          <div className="home-card-head">
            <h2 id="home-recent-title" className="home-card-title">
              {t('Recent apps')}
            </h2>
            {history.length > 0 && (
              <button
                type="button"
                className="home-link-button"
                onClick={onClearHistory}
                aria-label={t('Clear recent apps')}
              >
                {t('Clear')}
              </button>
            )}
          </div>
          {historyError && (
            <p className="home-error" role="alert">
              {historyError}
            </p>
          )}
          {!historyLoaded ? (
            <p className="home-card-meta">{t('Loading recent apps…')}</p>
          ) : recent.length === 0 ? (
            <p className="home-empty">
              {t('Apps you open from DeskPilot appear here. History stays on this PC.')}
            </p>
          ) : (
            <ul className="home-recent-list">
              {recent.map((entry) =>
                appTile(entry, formatRelativeTime(entry.launchedAtMs, now))
              )}
            </ul>
          )}
        </section>

      </div>
    </div>
  );
}
