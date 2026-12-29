import React from 'react';
import {
  type SystemMetricsDto,
} from '../lib/ipc';
import { CpuSparkline } from './CpuSparkline';
import {
  useSystemMetrics,
  useSharedSystemMetrics,
  type RefreshMode,
} from './useSystemMetrics';
import './SystemMonitor.css';
import { formatLocale, getLanguage, localizeQuantity, t } from '../lib/i18n';

export interface SystemMonitorProps {
  initialData?: SystemMetricsDto;
  autoFetch?: boolean;
  className?: string;
  defaultRefreshMode?: RefreshMode;
}

/**
 * Formats a byte quantity into human-readable units (B, KB, MB, GB, TB).
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || isNaN(bytes)) {
    return '—';
  }
  if (bytes < 1024) {
    return localizeQuantity(`${bytes} B`);
  }
  const kb = bytes / 1024;
  if (kb < 1024) {
    return localizeQuantity(`${kb.toFixed(1)} KB`);
  }
  const mb = kb / 1024;
  if (mb < 1024) {
    return localizeQuantity(`${mb.toFixed(1)} MB`);
  }
  const gb = mb / 1024;
  if (gb < 1024) {
    return localizeQuantity(`${gb.toFixed(1)} GB`);
  }
  const tb = gb / 1024;
  return localizeQuantity(`${tb.toFixed(2)} TB`);
}

/**
 * Formats duration in seconds into a friendly elapsed string (e.g. "3d 4h 12m" or "2h 15m 30s").
 */
export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || isNaN(seconds) || seconds < 0) {
    return '—';
  }
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  if (days > 0) {
    return `${days}${getLanguage() === 'fr' ? 'j' : 'd'} ${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `${hours}h ${minutes}m ${secs}s`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}

/**
 * Maps a utilization percentage (0-100) to a semantic progress bar color class.
 */
export function getLoadColorClass(percent: number): string {
  if (percent >= 85) {
    return 'load-critical';
  }
  if (percent >= 60) {
    return 'load-warning';
  }
  return 'load-normal';
}

/**
 * SystemMonitor renders the System resources view.
 *
 * Guarantees:
 * - Precision Command design: high information density, factual data, no fabricated metrics.
 * - Single shared polling source across application shell with unmount and hidden-window guards.
 * - Bounded 30-sample historical CPU sparkline visualization.
 * - Clean fixed-disk storage tabular ledger and dual-uptime accounting.
 */
export const SystemMonitor: React.FC<SystemMonitorProps> = ({
  initialData,
  autoFetch = true,
  defaultRefreshMode = 'manual',
  className = '',
}) => {
  const shared = useSharedSystemMetrics();
  const local = useSystemMetrics({
    initialData,
    autoFetch: autoFetch && !shared && initialData === undefined,
    defaultRefreshMode,
  });

  // Prefer shared polling instance when available in app tree, unless local initialData is explicitly passed
  const {
    metrics,
    cpuHistory,
    isLoading,
    errorMsg,
    refreshMode,
    setRefreshMode,
    isPaused,
    lastUpdated,
    refresh,
  } = initialData !== undefined || !shared ? local : shared;

  return (
    <div
      className={`system-monitor-container ${className}`.trim()}
      role="region"
      aria-label={t('System resources')}
    >
      {/* Top Toolbar */}
      <div className="system-toolbar">
        <div className="system-toolbar-info">
          <div className="system-subtitle-row">
            {lastUpdated && (
              <span className="system-timestamp">
                {t('Updated {0}', lastUpdated.toLocaleTimeString(formatLocale()))}
              </span>
            )}
            {isPaused && refreshMode !== 'manual' && (
              <span className="system-badge paused-badge" role="status">
                {t('Updates paused while DeskPilot is in the background')}
              </span>
            )}
          </div>
        </div>

        <div className="system-toolbar-actions">
          <div className="system-refresh-mode-wrapper">
            <label htmlFor="system-refresh-mode" className="system-mode-label">
              {t('Update every')}
            </label>
            <select
              id="system-refresh-mode"
              className="system-mode-select"
              value={refreshMode}
              onChange={(e) => setRefreshMode(e.target.value as RefreshMode)}
              aria-label={t('Update interval')}
            >
              <option value="manual">{t('Only when I refresh')}</option>
              <option value="3s">{t('3 seconds')}</option>
              <option value="5s">{t('5 seconds')}</option>
            </select>
          </div>

          <button
            type="button"
            className="system-refresh-button"
            onClick={() => refresh(true)}
            disabled={isLoading}
            aria-label={t('Refresh system metrics')}
          >
            {isLoading ? (
              <>
                <span className="spinner-icon" aria-hidden="true" />
                <span>{t('Updating…')}</span>
              </>
            ) : (
              <>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
                  <path d="M21 3v5h-5" />
                </svg>
                <span>{t('Refresh')}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {errorMsg && (
        <div className="system-error-banner" role="alert">
          <div className="system-error-content">
            <p className="system-error-title">{t('Unable to retrieve system metrics')}</p>
            <p className="system-error-detail">{errorMsg}</p>
          </div>
          <button
            type="button"
            className="system-retry-button"
            onClick={() => refresh(true)}
            aria-label={t('Retry loading metrics')}
          >
            {t('Retry')}
          </button>
        </div>
      )}

      {/* Main Metrics Content */}
      {isLoading && !metrics ? (
        <div className="system-loading-state" role="status">
          <div className="system-loading-spinner" aria-hidden="true" />
          <p>{t('Sampling system metrics from Windows...')}</p>
        </div>
      ) : metrics ? (
        <div className="system-content-wrapper">
          {/* Top Row: CPU Utilization + Physical Memory (RAM) */}
          <div className="system-ledger-primary-grid">
            {/* CPU Card */}
            <section className="system-card" role="region" aria-label={t('Processor (CPU) Metrics')}>
              <div className="system-card-header">
                <span className="system-card-title">{t('Processor')}</span>
                <span className="system-badge arch-badge">{metrics.cpu.architecture}</span>
              </div>
              <div className="system-card-body">
                <div className="system-card-hero-row">
                  <div className="system-metric-hero-block">
                    <span className="system-metric-hero">
                      {localizeQuantity(`${metrics.cpu.utilizationPercent.toFixed(1)}%`)}
                    </span>
                    <span className="system-metric-sub">
                      {t('{0} logical cores', metrics.cpu.logicalCores)}
                    </span>
                  </div>
                  <CpuSparkline samples={cpuHistory} />
                </div>

                <div
                  className="system-progress-track"
                  role="progressbar"
                  aria-valuenow={metrics.cpu.utilizationPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={t('CPU load percentage')}
                >
                  <div
                    className={`system-progress-fill ${getLoadColorClass(
                      metrics.cpu.utilizationPercent
                    )}`}
                    style={{
                      width: `${Math.min(100, Math.max(0, metrics.cpu.utilizationPercent))}%`,
                    }}
                  />
                </div>

                <p className="system-hardware-desc" title={metrics.cpu.brandName}>
                  {metrics.cpu.brandName}
                </p>
              </div>
            </section>

            {/* RAM Card */}
            <section className="system-card" role="region" aria-label={t('Physical RAM Metrics')}>
              <div className="system-card-header">
                <span className="system-card-title">{t('Memory')}</span>
                <span className="system-badge mem-badge">
                  {localizeQuantity(`${metrics.memory.usedPercent.toFixed(1)}%`)}
                </span>
              </div>
              <div className="system-card-body">
                <div className="system-metric-hero-block">
                  <span className="system-metric-hero">
                    {t('{0} in use', formatBytes(metrics.memory.usedBytes))}
                  </span>
                  <span className="system-metric-sub">
                    {t('of {0} · {1} free', formatBytes(metrics.memory.totalBytes), formatBytes(metrics.memory.availableBytes))}
                  </span>
                </div>

                <div
                  className="system-progress-track"
                  role="progressbar"
                  aria-valuenow={metrics.memory.usedPercent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={t('Memory load percentage')}
                >
                  <div
                    className={`system-progress-fill ${getLoadColorClass(
                      metrics.memory.usedPercent
                    )}`}
                    style={{
                      width: `${Math.min(100, Math.max(0, metrics.memory.usedPercent))}%`,
                    }}
                  />
                </div>

                <div className="system-capacity-scale" aria-hidden="true">
                  <span>0%</span>
                  <span>25%</span>
                  <span>50%</span>
                  <span>75%</span>
                  <span>100%</span>
                </div>

                <p className="system-hardware-desc">
                  {t('{0} available for processes', formatBytes(metrics.memory.availableBytes))}
                </p>
              </div>
            </section>
          </div>

          {/* Fixed Disk Storage Ledger Table */}
          <section
            className="system-storage-ledger-section"
            role="region"
            aria-label={t('Drives')}
          >
            <div className="system-section-header">
              <div className="system-section-title-group">
                <h3 className="system-section-heading">{t('Drives')}</h3>
                <span className="system-badge storage-badge">
                  {metrics.storage.drives.length} {metrics.storage.drives.length === 1 ? t('drive') : t('drives')}
                </span>
              </div>
              <span className="system-section-sub">
                {(() => {
                  const totalCapacity = metrics.storage.drives.reduce(
                    (acc, d) => acc + d.totalBytes,
                    0
                  );
                  const totalUsed = metrics.storage.drives.reduce(
                    (acc, d) => acc + d.usedBytes,
                    0
                  );
                  return t('{0} used across all volumes ({1} total)', formatBytes(totalUsed), formatBytes(totalCapacity));
                })()}
              </span>
            </div>

            {metrics.storage.drives.length === 0 ? (
              <div className="system-storage-empty" role="status">
                <p>{t('No drives found.')}</p>
              </div>
            ) : (
              <div className="system-table-responsive-wrapper">
                <table className="system-storage-table" aria-label={t('Drive Volumes Detail')}>
                  <thead>
                    <tr>
                      <th scope="col">{t('Drive')}</th>
                      <th scope="col">{t('Format')}</th>
                      <th scope="col">{t('Used')}</th>
                      <th scope="col">{t('Capacity')}</th>
                      <th scope="col">{t('Available')}</th>
                      <th scope="col">{t('% Used')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.storage.drives.map((drive) => {
                      const isLowSpace = drive.usedPercent >= 90;
                      return (
                        <tr
                          key={drive.rootPath}
                          className={isLowSpace ? 'drive-row-warning' : ''}
                        >
                          <td className="drive-cell-name">
                            <span className="drive-root">{drive.rootPath}</span>
                            <span className="drive-name">({drive.volumeName})</span>
                            {isLowSpace && (
                              <span className="system-badge low-space-badge">{t('Low Space')}</span>
                            )}
                          </td>
                          <td className="drive-cell-fs">
                            <span className="system-badge fs-badge">{drive.fileSystem}</span>
                          </td>
                          <td className="drive-cell-used">{formatBytes(drive.usedBytes)}</td>
                          <td className="drive-cell-total">{formatBytes(drive.totalBytes)}</td>
                          <td className="drive-cell-avail">{formatBytes(drive.availableBytes)}</td>
                          <td className="drive-cell-percent">
                            <div className="drive-percent-wrapper">
                              <div
                                className="system-progress-track drive-mini-track"
                                role="progressbar"
                                aria-valuenow={drive.usedPercent}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-label={t('Drive {0} capacity', drive.rootPath)}
                              >
                                <div
                                  className={`system-progress-fill ${getLoadColorClass(
                                    drive.usedPercent
                                  )}`}
                                  style={{
                                    width: `${Math.min(
                                      100,
                                      Math.max(0, drive.usedPercent)
                                    )}%`,
                                  }}
                                />
                              </div>
                              <span className="drive-percent-val">
                                {localizeQuantity(`${drive.usedPercent.toFixed(1)}%`)}
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* System Runtime & Telemetry Ledger */}
          <section
            className="system-runtime-ledger-section"
            role="region"
            aria-label={t('Windows and DeskPilot uptime')}
          >
            <div className="system-card">
              <div className="system-card-header">
                <span className="system-card-title">{t('Uptime')}</span>
                <span className="system-badge os-badge">{metrics.system.osName}</span>
              </div>
              <div className="system-card-body">
                <div className="system-runtime-grid">
                  <div className="runtime-metric-tile">
                    <span className="runtime-label">{t('PC running for')}</span>
                    <strong className="runtime-hero">
                      {formatUptime(metrics.system.uptimeSeconds)}
                    </strong>
                    <span className="runtime-caption">{t('Since Windows last started')}</span>
                  </div>

                  <div className="runtime-metric-tile">
                    <span className="runtime-label">{t('DeskPilot running for')}</span>
                    <strong className="runtime-hero">
                      {formatUptime(metrics.system.appUptimeSeconds)}
                    </strong>
                    <span className="runtime-caption">{t('Since DeskPilot started')}</span>
                  </div>

                  <div className="runtime-metric-tile">
                    <span className="runtime-label">{t('Architecture')}</span>
                    <strong className="runtime-val">{metrics.system.architecture}</strong>
                    <span className="runtime-caption">{t('Processor architecture')}</span>
                  </div>

                  <div className="runtime-metric-tile">
                    <span className="runtime-label">{t('Last updated')}</span>
                    <strong className="runtime-val">
                      {new Date(metrics.sampledAtMs).toLocaleTimeString(formatLocale())}
                    </strong>
                    <span className="runtime-caption">{t('Time of the latest reading')}</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
};
