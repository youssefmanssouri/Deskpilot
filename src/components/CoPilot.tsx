import { useEffect, useState } from 'react';
import { deskpilotApi, type ApplicationDto, type DriveMetricsDto, type LaunchHistoryEntryDto } from '../lib/ipc';
import { t } from '../lib/i18n';
import type { ProcessFocus } from './ProcessMonitor';
import {
  getPilotRank,
  getPipMood,
  moodText,
  pokeLines,
  RANK_FLIGHTS,
  rankName,
  type PipMood,
} from './pipRules';
import { PipPlane } from './PipPlane';
import { PipOutfits } from './PipOutfits';
import { WeekCard } from './WeekCard';
import { findHeaviestProgram, findUsualApp, getPipTip } from './pipTips';
import { getSkyPeriod } from '../lib/sky';
import './CoPilot.css';

/** How long a clicked line stays before Pip goes back to the current mood. */
export const POKE_LINE_MS = 4000;

/** While the PC struggles, how often Pip checks which program is behind it. */
export const HEAVIEST_CHECK_MS = 5000;

/** Tips the user closed. Kept until DeskPilot closes, so Pip does not nag. */
const dismissedTips = new Set<string>();

/**
 * The program behind a "hot" or "heavy" mood. Processes are only listed during those moods.
 * Processor use is measured between two lists, so that answer arrives with the second one.
 */
function useHeaviestProgram(mood: PipMood): ProcessFocus | null {
  const [heaviest, setHeaviest] = useState<ProcessFocus | null>(null);
  const sortBy = mood === 'hot' ? 'cpuNow' : mood === 'heavy' ? 'memory' : null;
  useEffect(() => {
    setHeaviest(null);
    if (!sortBy) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      const result = await deskpilotApi.listProcesses().catch(() => null);
      if (!isCurrent) return;
      setHeaviest(findHeaviestProgram(result?.processes ?? [], sortBy));
      timer = setTimeout(check, HEAVIEST_CHECK_MS);
    };
    void check();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [sortBy]);
  return heaviest?.sortBy === sortBy ? heaviest : null;
}

const STARS = [[53, 70], [56, 16], [59, 44], [63, 24], [65, 78], [82, 14], [86, 76], [90, 60], [97, 22], [96, 82]];
const CONFETTI = Array.from({ length: 14 }, (_, i) => i);

export interface CoPilotProps {
  applications: ApplicationDto[];
  /** Apps opened from DeskPilot; every launch is a flight. */
  history: LaunchHistoryEntryDto[];
  launching: boolean;
  justLaunched: boolean;
  cpuHistory: number[];
  memoryPercent: number | null;
  drives: DriveMetricsDto[];
  now: Date;
  onOpenApp: (applicationId: string) => void;
  onShowProcess: (focus: ProcessFocus) => void;
  onShowSystem: () => void;
  onFreeSpace: () => void;
}

/**
 * Pip, the co-pilot: a small character on Home that reacts to this PC (time of day, processor,
 * memory, opened apps) and points out what is worth a look.
 */
export function CoPilot({
  applications,
  history,
  launching,
  justLaunched,
  cpuHistory,
  memoryPercent,
  drives,
  now,
  onOpenApp,
  onShowProcess,
  onShowSystem,
  onFreeSpace,
}: CoPilotProps) {
  const flights = history.reduce((sum, e) => sum + e.launchCount, 0);
  const [pokes, setPokes] = useState(0);
  const [isPoked, setIsPoked] = useState(false);
  const [, setDismissCount] = useState(0);
  const [open, setOpen] = useState<'outfits' | 'week' | null>(null);

  useEffect(() => {
    if (!isPoked) return;
    const timer = setTimeout(() => setIsPoked(false), POKE_LINE_MS);
    return () => clearTimeout(timer);
  }, [isPoked, pokes]);

  const period = getSkyPeriod(now);
  const { level, toNext } = getPilotRank(flights);
  const actual = getPipMood({ launching, justLaunched, flights, cpuHistory, memoryPercent, period });
  const heaviest = useHeaviestProgram(actual);
  const tip = getPipTip({
    mood: actual,
    heaviest,
    drives,
    usualApp: findUsualApp(history, applications, now),
    dismissed: dismissedTips,
    onOpenApp,
    onShowProcess,
    onShowSystem,
    onFreeSpace,
  });
  // A click, or something to say, wakes Pip up.
  const mood = actual === 'asleep' && (isPoked || tip) ? 'calm' : actual;
  const isFlyingOff = mood === 'takeoff' || mood === 'promoted';
  const lines = pokeLines();
  const pokeLine = isPoked && !isFlyingOff ? lines[(pokes - 1) % lines.length] : null;
  const shownTip = isFlyingOff || pokeLine ? null : tip;
  const from = RANK_FLIGHTS[level];
  const progress = toNext === null ? 100 : ((flights - from) / (toNext + flights - from)) * 100;

  return (
    <section className={`copilot copilot--${period}`} data-mood={mood} aria-label={t('Pip, your co-pilot')}>
      <div className="copilot-sky" aria-hidden="true">
        {period === 'night' &&
          STARS.map(([x, y]) => <i key={x} className="copilot-star" style={{ left: `${x}%`, top: `${y}%` }} />)}
        <i className="copilot-sun" />
        <i className="copilot-cloud copilot-cloud--far" />
        <i className="copilot-cloud copilot-cloud--mid" />
        <i className="copilot-cloud copilot-cloud--near" />
      </div>

      <div className="copilot-text">
        <p className="copilot-line">{pokeLine ?? shownTip?.text ?? moodText(mood, period, level)}</p>
        {shownTip && (
          <div className="copilot-actions">
            <button type="button" className="copilot-action" onClick={shownTip.action}>
              {shownTip.actionLabel}
            </button>
            <button
              type="button"
              className="copilot-dismiss"
              onClick={() => {
                dismissedTips.add(shownTip.key);
                setDismissCount((n) => n + 1);
              }}
            >
              {t('Not now')}
            </button>
          </div>
        )}
        <div className="copilot-rank">
          <span className="copilot-badge">
            <span className="copilot-stripes" aria-hidden="true">
              {Array.from({ length: level + 1 }, (_, i) => (
                <i key={i} />
              ))}
            </span>
            {rankName(level)}
          </span>
          <span>{flights === 1 ? t('1 flight') : t('{0} flights', flights)}</span>
          {toNext !== null && <span>{t('{0} to {1}', toNext, rankName(level + 1))}</span>}
        </div>
        <div className="copilot-progress" aria-hidden="true">
          <i style={{ width: `${progress}%` }} />
        </div>
        <div className="copilot-links">
          <button type="button" onClick={() => setOpen('outfits')}>
            {t('Dress Pip')}
          </button>
          <button type="button" onClick={() => setOpen('week')}>
            {t('My week')}
          </button>
        </div>
      </div>

      <button
        type="button"
        className="copilot-pip"
        aria-label={t('Say hi to Pip')}
        onClick={() => {
          setPokes((n) => n + 1);
          setIsPoked(true);
        }}
      >
        {/* A new key restarts the roll on every click. */}
        <span key={pokes} className={`copilot-roll ${isPoked ? 'rolling' : ''}`.trim()}>
          <PipPlane mood={mood} />
        </span>
        {mood === 'asleep' && (
          <span className="copilot-zzz" aria-hidden="true">
            <i>z</i>
            <i>z</i>
            <i>Z</i>
          </span>
        )}
      </button>

      {mood === 'promoted' && (
        <div className="copilot-confetti" aria-hidden="true">
          {CONFETTI.map((i) => (
            <i key={i} style={{ left: `${4 + i * 7}%`, animationDelay: `${(i % 5) * 0.09}s` }} />
          ))}
        </div>
      )}
      {/* Announces only what the user asked for by clicking, not every mood change. */}
      <span className="visually-hidden" role="status">
        {pokeLine}
      </span>
      {open === 'outfits' && <PipOutfits flights={flights} onClose={() => setOpen(null)} />}
      {open === 'week' && <WeekCard history={history} now={now} onClose={() => setOpen(null)} />}
    </section>
  );
}
