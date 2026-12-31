import { useEffect, useState } from 'react';
import { t } from '../lib/i18n';
import { deskpilotApi, type FilePreviewDto, type FileResultDto } from '../lib/ipc';
import { formatBytes } from '../components/SystemMonitor';
import { PictureCanvas } from './PictureCanvas';

/** Moving quickly through the list must not read every file on the way. */
const DELAY_MS = 120;

interface PreviewPaneProps {
  file: FileResultDto;
  isBig: boolean;
  onToggleBig: () => void;
}

/** What is in the selected file, next to the results. */
export function PreviewPane({ file, isBig, onToggleBig }: PreviewPaneProps) {
  const [info, setInfo] = useState<{ id: string; preview: FilePreviewDto; picture: Blob | null } | null>(null);

  useEffect(() => {
    let isCurrent = true;
    const timer = setTimeout(() => {
      Promise.all([deskpilotApi.getFilePreview(file.id), deskpilotApi.getFilePicture(file.id).catch(() => null)])
        .then(([preview, picture]) => isCurrent && preview && 'extension' in preview && setInfo({ id: file.id, preview, picture }))
        .catch(() => {});
    }, DELAY_MS);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [file.id]);

  const shown = info?.id === file.id ? info : null;
  const { extension, bytes, pages, text, isOnline } = shown?.preview ?? {};
  const facts = shown && [
    extension?.toUpperCase(),
    pages && (pages === 1 ? t('1 page') : t('{0} pages', pages)),
    formatBytes(bytes),
  ];
  return (
    <aside className={`launcher-preview ${isBig ? 'big' : ''}`} aria-label={t('Preview')} onClick={onToggleBig}>
      <div className="launcher-preview-page">
        {shown?.picture ? (
          <PictureCanvas picture={shown.picture} maxSize={1200} />
        ) : text ? (
          <pre>{text}</pre>
        ) : (
          <span className="launcher-preview-none">
            {!shown ? '' : isOnline ? t('This file is online. Open it to download it.') : t('No preview for this file')}
          </span>
        )}
      </div>
      <p>{facts?.filter(Boolean).join(', ') ?? ' '}</p>
    </aside>
  );
}
