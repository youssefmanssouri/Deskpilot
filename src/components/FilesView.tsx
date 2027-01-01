import { useEffect, useState } from 'react';
import { t } from '../lib/i18n';
import { deskpilotApi, IpcError, type BatchChangeDto, type BatchFilesDto } from '../lib/ipc';
import { BATCH_PROGRESS_EVENT, onTauriEvent } from '../lib/tauriEnv';
import { FreeSpaceCard } from './FreeSpaceCard';
import { formatBytes } from './SystemMonitor';
import './SettingsView.css';
import './FilesView.css';

const PREVIEW_DELAY_MS = 150;
const WIDTHS = [3840, 1920, 1280, 800];
const NOTHING: BatchChangeDto = { name: '', newType: 'same', maxWidth: null };

/** Renames, converts and resizes many files at once. Shows every new name before doing it. */
export function FilesView() {
  const [files, setFiles] = useState<BatchFilesDto | null>(null);
  const [change, setChange] = useState<BatchChangeDto>(NOTHING);
  const [newNames, setNewNames] = useState<string[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'pick' | 'run' | 'undo' | null>(null);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    deskpilotApi
      .getBatchFiles()
      .then((f) => f && Array.isArray(f.names) && setFiles(f))
      .catch(() => {});
    return onTauriEvent<number>(BATCH_PROGRESS_EVENT, setProgress);
  }, []);

  const names = files?.names ?? [];
  const makesPictures = change.newType !== 'same' || change.maxWidth !== null;
  const isUseful = names.length > 0 && (makesPictures || change.name.trim() !== '');

  useEffect(() => {
    setProblem(null);
    if (!isUseful) {
      setNewNames([]);
      return;
    }
    let isCurrent = true;
    const timer = setTimeout(() => {
      deskpilotApi.previewBatch(change).then(
        (list) => isCurrent && setNewNames(Array.isArray(list) ? list : []),
        (err) => {
          if (!isCurrent) return;
          setNewNames([]);
          setProblem(IpcError.fromResponse(err).message);
        }
      );
    }, PREVIEW_DELAY_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [change, files, isUseful]);

  const act = async (what: 'pick' | 'run' | 'undo', request: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    setMessage(null);
    setProgress(0);
    try {
      await request();
    } catch (err) {
      setError(IpcError.fromResponse(err).message);
    } finally {
      setBusy(null);
    }
  };

  const pick = () =>
    act('pick', async () => {
      const next = await deskpilotApi.pickBatchFiles();
      setFiles(next);
      if (!next.allPictures) setChange((c) => ({ ...c, newType: 'same', maxWidth: null }));
    });

  const run = () =>
    act('run', async () => {
      const before = files?.bytes ?? 0;
      const { changed, skipped, bytes } = await deskpilotApi.runBatch(change);
      const parts = [changed === 1 ? t('1 file changed.') : t('{0} files changed.', changed)];
      if (makesPictures && !skipped.length) {
        parts.push(t('{0} became {1}. Your originals are kept.', formatBytes(before), formatBytes(bytes)));
      }
      if (skipped.length) parts.push(t('Windows couldn\'t read: {0}', skipped.join(', ')));
      setMessage(parts.join(' '));
      setChange(NOTHING);
      setFiles(await deskpilotApi.getBatchFiles());
    });

  const undo = () =>
    act('undo', async () => {
      setFiles(await deskpilotApi.undoBatch());
      setMessage(t('Everything is as it was. New pictures are in the Recycle Bin.'));
    });

  const title = !names.length
    ? t('Many files at once')
    : files?.allPictures
      ? names.length === 1
        ? t('1 picture chosen')
        : t('{0} pictures chosen', names.length)
      : names.length === 1
        ? t('1 file chosen')
        : t('{0} files chosen', names.length);

  return (
    <div className="settings-view files-view">
      <FreeSpaceCard />
      <section className="settings-card" aria-labelledby="files-title">
        <div className="files-head">
          <h2 id="files-title" className="settings-card-title">
            {title}
          </h2>
          {names.length > 0 && (
            <button type="button" className="settings-button" disabled={busy !== null} onClick={() => void pick()}>
              {t('Choose others')}
            </button>
          )}
        </div>
        {names.length === 0 ? (
          <div className="files-empty">
            <p className="settings-muted">
              {t('Give a whole group of files a new name, or make pictures smaller or another type. You see every new name first.')}
            </p>
            <button type="button" className="settings-button primary" disabled={busy !== null} onClick={() => void pick()}>
              {t('Choose files')}
            </button>
          </div>
        ) : (
          <>
            <div className="files-fields">
              <label>
                <span>{t('New name')}</span>
                <input
                  type="text"
                  placeholder={t('Holiday')}
                  maxLength={100}
                  value={change.name}
                  disabled={busy !== null}
                  onChange={(e) => setChange({ ...change, name: e.target.value })}
                />
              </label>
              <label>
                <span>{t('Picture type')}</span>
                <select
                  value={change.newType}
                  disabled={busy !== null || !files?.allPictures}
                  onChange={(e) => setChange({ ...change, newType: e.target.value as BatchChangeDto['newType'] })}
                >
                  <option value="same">{t('Keep it')}</option>
                  <option value="jpg">JPG</option>
                  <option value="png">PNG</option>
                </select>
              </label>
              <label>
                <span>{t('Picture size')}</span>
                <select
                  value={change.maxWidth ?? ''}
                  disabled={busy !== null || !files?.allPictures}
                  onChange={(e) => setChange({ ...change, maxWidth: e.target.value ? Number(e.target.value) : null })}
                >
                  <option value="">{t('Keep it')}</option>
                  {WIDTHS.map((width) => (
                    <option key={width} value={width}>
                      {t('{0} pixels wide', width)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ul className="files-list" aria-label={t('New names')}>
              {names.map((name, i) => (
                <li key={`${i}-${name}`}>
                  <span title={name}>{name}</span>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 12h15M13 6l6 6-6 6" />
                  </svg>
                  <strong title={newNames[i]}>{newNames[i] ?? '—'}</strong>
                </li>
              ))}
            </ul>
            <p className="settings-muted">
              {makesPictures
                ? t('{0} now. The changed pictures are new files next to them. Your originals are kept.', formatBytes(files?.bytes))
                : t('The files stay where they are. You can undo this.')}
            </p>
          </>
        )}
        {busy === 'run' && makesPictures && (
          <progress className="files-progress" max={names.length} value={progress} aria-label={t('Changing the files')} />
        )}
        {(problem ?? error) && (
          <p className="settings-error" role="alert">
            {error ?? problem}
          </p>
        )}
        {message && (
          <p className="settings-note" role="status">
            {message}
          </p>
        )}
        {(names.length > 0 || files?.canUndo) && (
          <div className="files-buttons">
            <button type="button" className="settings-button" disabled={busy !== null || !files?.canUndo} onClick={() => void undo()}>
              {t('Undo last time')}
            </button>
            {names.length > 0 && (
              <button
                type="button"
                className="settings-button primary"
                disabled={busy !== null || !newNames.length || problem !== null}
                onClick={() => void run()}
              >
                {busy === 'run'
                  ? t('Changing…')
                  : names.length === 1
                    ? t('Change 1 file')
                    : t('Change {0} files', names.length)}
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
