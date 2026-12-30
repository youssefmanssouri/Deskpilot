import { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';
import { t } from '../lib/i18n';

/** Cells of empty space around the code, which cameras need to find it. */
const MARGIN = 4;
const PICTURE_CELL_PX = 10;

/** The dark cells of a QR code, row by row. Null when the text is too long for one. */
export function qrCells(text: string): boolean[][] | null {
  try {
    // By default only the low byte of each character is used, which breaks accents.
    qrcode.stringToBytes = (s: string) => [...new TextEncoder().encode(s)];
    const code = qrcode(0, 'M');
    code.addData(text);
    code.make();
    const size = code.getModuleCount();
    return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => code.isDark(row, col)));
  } catch {
    return null;
  }
}

/** Copies the code as a picture, black on white whatever the theme. */
export async function copyQrPicture(text: string): Promise<void> {
  const cells = qrCells(text);
  if (!cells) throw new Error('No code');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = (cells.length + 2 * MARGIN) * PICTURE_CELL_PX;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#000';
  cells.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) context.fillRect((x + MARGIN) * PICTURE_CELL_PX, (y + MARGIN) * PICTURE_CELL_PX, PICTURE_CELL_PX, PICTURE_CELL_PX);
    })
  );
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('No picture');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
}

interface QrPanelProps {
  /** What the code contains; null while the copied link is being read, "" when there is none. */
  text: string | null;
  /** The text is the copied link, not something typed. */
  isCopiedLink: boolean;
}

/** A QR code drawn on this PC, to open a link on a phone. */
export function QrPanel({ text, isCopiedLink }: QrPanelProps) {
  const cells = useMemo(() => (text ? qrCells(text) : null), [text]);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(text !== null && text !== '' && !cells), [text, cells]);
  if (text === null) return <div className="launcher-ask" />;
  if (!cells) {
    return (
      <div className="launcher-ask" role="status">
        <h2>{failed ? t('This is too long for a QR code') : t('No link to show yet')}</h2>
        {!failed && <p>{t('Copy a link and type “qr” again, or type it here: “qr example.com”.')}</p>}
      </div>
    );
  }
  const size = cells.length + 2 * MARGIN;
  const path = cells
    .flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + MARGIN} ${y + MARGIN}h1v1h-1z` : '')))
    .join('');
  return (
    <div className="launcher-ask launcher-qr">
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t('QR code')} shapeRendering="crispEdges">
        <rect width={size} height={size} fill="#fff" />
        <path d={path} fill="#000" />
      </svg>
      <h2>{t('Point your phone’s camera here')}</h2>
      <p className="launcher-qr-text">{text.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')}</p>
      <p>{isCopiedLink ? t('The last link you copied. Nothing is uploaded.') : t('Nothing is uploaded.')}</p>
    </div>
  );
}
