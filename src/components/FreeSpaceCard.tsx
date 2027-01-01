import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import { deskpilotApi, IpcError, type DiskSpaceDto, type SizedFileDto } from '../lib/ipc';
import { Dialog } from './Dialog';
import { isWindowsDrive } from './pipTips';
import { formatBytes } from './SystemMonitor';
import { useSharedSystemMetrics } from './useSystemMetrics';
import './SettingsView.css';
import './FreeSpaceCard.css';

type Question = 'downloads' | 'biggest' | 'temporary' | 'recycle-bin';

const sumBytes = (files: SizedFileDto[]) => files.reduce((sum, f) => sum + f.bytes, 0);
const countItems = (count: number) => (count === 1 ? t('1 item') : t('{0} items', count));

/** What fills the Windows drive, and freeing it. Nothing is deleted before the user confirms it. */
export function FreeSpaceCard() {
  const drive = useSharedSystemMetrics()?.metrics?.storage.drives.find(isWindowsDrive);
  const [space, setSpace] = useState<DiskSpaceDto | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isMounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const next = await deskpilotApi.getDiskSpace();
      if (isMounted.current) setSpace(next);
    } catch (err) {
      if (!isMounted.current) return;
      setSpace(null);
      // The reason a file could not be deleted matters more.
      setError((earlier) => earlier ?? IpcError.fromResponse(err).message);
    }
  }, []);

  useEffect(() => {
    isMounted.current = true;
    void load();
    return () => {
      isMounted.current = false;
    };
  }, [load]);

  const free = async (done: string, request: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await request();
      if (isMounted.current) setMessage(done);
    } catch (err) {
      if (isMounted.current) setError(IpcError.fromResponse(err).message);
    }
    if (!isMounted.current) return;
    setQuestion(null);
    await load();
    if (isMounted.current) setBusy(false);
  };

  const recycle = (files: SizedFileDto[]) =>
    void free(t('Moved to the Recycle Bin.'), () => deskpilotApi.recycleFiles(files.map((f) => f.id), true));

  const close = () => setQuestion(null);

  const rows = space && [
    {
      id: 'downloads' as const,
      name: t('Old downloads'),
      help: t('In Downloads, not changed for 3 months'),
      count: space.oldDownloads.length,
      bytes: sumBytes(space.oldDownloads),
      button: t('Choose files'),
      label: t('Choose old downloads'),
    },
    {
      id: 'biggest' as const,
      name: t('Biggest files'),
      help: t('In your folders, over 50 MB'),
      count: space.biggest.length,
      bytes: sumBytes(space.biggest),
      button: t('Choose files'),
      label: t('Choose big files'),
    },
    {
      id: 'temporary' as const,
      name: t('Temporary files'),
      help: t('Left behind by apps, not changed for a week'),
      ...space.temporary,
      button: t('Delete'),
      label: t('Delete temporary files'),
    },
    {
      id: 'recycle-bin' as const,
      name: t('Recycle Bin'),
      help: countItems(space.recycleBin.count),
      ...space.recycleBin,
      button: t('Empty it'),
      label: t('Empty the Recycle Bin'),
    },
  ];

  return (
    <section className="settings-card" aria-labelledby="free-space-title">
      <div className="free-space-head">
        <h2 id="free-space-title" className="settings-card-title">
          {t('Free up space')}
        </h2>
        {drive && (
          <span className="settings-muted">
            {t('{0} free of {1}', formatBytes(drive.availableBytes), formatBytes(drive.totalBytes))}
          </span>
        )}
      </div>
      {drive && (
        <div
          className={`free-space-bar ${drive.usedPercent >= 90 ? 'full' : ''}`.trim()}
          role="img"
          aria-label={t('{0}% of the drive is used', drive.usedPercent.toFixed(0))}
        >
          <i style={{ width: `${Math.min(100, drive.usedPercent)}%` }} />
        </div>
      )}
      {!rows && !error && <p className="settings-muted">{t('Looking through your files…')}</p>}
      {rows && (
        <>
          <ul className="free-space-list">
            {rows.map((row) => (
              <li key={row.id}>
                <span className="settings-row-text">
                  <span className="settings-row-label">{row.name}</span>
                  <span className="settings-row-help">{row.count ? row.help : t('Nothing here')}</span>
                </span>
                <strong>{formatBytes(row.bytes)}</strong>
                <button
                  type="button"
                  className="settings-button"
                  aria-label={row.label}
                  disabled={busy || !row.count}
                  onClick={() => setQuestion(row.id)}
                >
                  {row.button}
                </button>
              </li>
            ))}
          </ul>
          <p className="settings-muted">
            {t('Files you choose go to the Recycle Bin. Empty it to get their space back.')}
          </p>
        </>
      )}
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-note" role="status">
          {message}
        </p>
      )}

      {space && question === 'downloads' && (
        <ChooseFiles title={t('Old downloads')} files={space.oldDownloads} busy={busy} onChoose={recycle} onClose={close} />
      )}
      {space && question === 'biggest' && (
        <ChooseFiles title={t('Biggest files')} files={space.biggest} busy={busy} onChoose={recycle} onClose={close} />
      )}
      {space && question === 'temporary' && (
        <Confirm
          title={t('Delete {0} temporary files?', space.temporary.count)}
          detail={t('Apps left them behind and didn’t change them for a week. They are deleted for good.')}
          label={t('Delete')}
          busy={busy}
          onConfirm={() => void free(t('The temporary files are gone.'), () => deskpilotApi.deleteTemporaryFiles(true))}
          onClose={close}
        />
      )}
      {space && question === 'recycle-bin' && (
        <Confirm
          title={t('Empty the recycle bin?')}
          detail={t('Everything in it is deleted for good.')}
          label={t('Empty it')}
          busy={busy}
          onConfirm={() => void free(t('The Recycle Bin is empty.'), () => deskpilotApi.runPcCommand('empty-bin', true))}
          onClose={close}
        />
      )}
    </section>
  );
}

interface ChooseFilesProps {
  title: string;
  files: SizedFileDto[];
  busy: boolean;
  onChoose: (files: SizedFileDto[]) => void;
  onClose: () => void;
}

/** A list to choose from. Nothing is chosen at first. */
function ChooseFiles({ title, files, busy, onChoose, onClose }: ChooseFilesProps) {
  const [chosenIds, setChosenIds] = useState<ReadonlySet<string>>(new Set());
  const chosen = files.filter((f) => chosenIds.has(f.id));
  const toggle = (id: string) => {
    const next = new Set(chosenIds);
    if (!next.delete(id)) next.add(id);
    setChosenIds(next);
  };
  return (
    <Dialog title={title} onClose={onClose} className="free-space-dialog">
      <label className="free-space-all">
        <input
          type="checkbox"
          checked={chosen.length === files.length}
          disabled={busy}
          onChange={(e) => setChosenIds(new Set(e.target.checked ? files.map((f) => f.id) : []))}
        />
        {t('Choose all')}
      </label>
      <ul className="free-space-files">
        {files.map((file) => (
          <li key={file.id}>
            <label>
              <input type="checkbox" checked={chosenIds.has(file.id)} disabled={busy} onChange={() => toggle(file.id)} />
              <span className="free-space-file">
                <span title={file.name}>{file.name}</span>
                <span className="settings-row-help">{file.folder}</span>
              </span>
              <strong>{formatBytes(file.bytes)}</strong>
            </label>
          </li>
        ))}
      </ul>
      <p className="settings-muted">{t('You can get them back from the Recycle Bin until you empty it.')}</p>
      <div className="free-space-buttons">
        <strong>{formatBytes(sumBytes(chosen))}</strong>
        <button type="button" className="settings-button" disabled={busy} onClick={onClose}>
          {t('Cancel')}
        </button>
        <button
          type="button"
          className="settings-button primary"
          disabled={busy || !chosen.length}
          onClick={() => onChoose(chosen)}
        >
          {chosen.length === 1
            ? t('Move 1 file to the Recycle Bin')
            : t('Move {0} files to the Recycle Bin', chosen.length)}
        </button>
      </div>
    </Dialog>
  );
}

interface ConfirmProps {
  title: string;
  detail: string;
  label: string;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** Asks before something is deleted for good. */
function Confirm({ title, detail, label, busy, onConfirm, onClose }: ConfirmProps) {
  return (
    <Dialog title={title} onClose={onClose} className="free-space-dialog">
      <p className="settings-muted">{detail}</p>
      <div className="free-space-buttons">
        <button type="button" className="settings-button" disabled={busy} onClick={onClose}>
          {t('Cancel')}
        </button>
        <button type="button" className="settings-button primary" disabled={busy} onClick={onConfirm}>
          {label}
        </button>
      </div>
    </Dialog>
  );
}
