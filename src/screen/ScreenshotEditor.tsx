import { useEffect, useRef, useState } from 'react';
import { t } from '../lib/i18n';
import { deskpilotApi } from '../lib/ipc';
import { areaBetween, cutOut, isClick, screenshotName, TEXT_SIZE, type Area, type DrawTool, type Mark, type Point } from './marks';
import { ScreenCanvas } from './ScreenCanvas';
import type { ScreenToolProps } from './ScreenWindow';

const ICONS: Record<'area' | DrawTool | 'undo', string> = {
  area: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M8 12h8',
  arrow: 'M5 19 19 5M10 5h9v9',
  box: 'M5 5h14v14H5z',
  pen: 'M4 20l1-5L16 4l4 4L9 19z',
  text: 'M5 6V4h14v2M12 4v16M9 20h6',
  blur: 'M5 5h4v4H5zM15 5h4v4h-4zM10 10h4v4h-4zM5 15h4v4H5zM15 15h4v4h-4z',
  undo: 'M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3',
};
const COLORS = ['#FFD640', '#F0443A', '#2F7BF0'];
/** Room the buttons need below the area, in pixels of the page. */
const BAR_ROOM = 76;

export function ScreenshotEditor({ screen, scale, onClose, onError }: ScreenToolProps) {
  const [area, setArea] = useState<Area | null>(null);
  const [tool, setTool] = useState<'area' | DrawTool>('area');
  const [color, setColor] = useState(COLORS[0]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [draft, setDraft] = useState<Mark | null>(null);
  const [from, setFrom] = useState<Point | null>(null);
  const [writing, setWriting] = useState<{ at: Point; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const textRef = useRef<HTMLInputElement>(null);
  const at = (e: React.PointerEvent): Point => [e.clientX * scale, e.clientY * scale];
  const isChoosing = tool === 'area';

  const withText = (): Mark[] =>
    writing?.text.trim() ? [...marks, { tool: 'text', at: writing.at, text: writing.text.trim(), color, scale }] : marks;
  const finishText = () => {
    setMarks(withText());
    setWriting(null);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isBusy) return;
    e.preventDefault();
    if (writing) {
      finishText();
      return;
    }
    const point = at(e);
    if (tool === 'text') {
      setWriting({ at: point, text: '' });
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setFrom(point);
    if (isChoosing) {
      setMarks([]);
      setArea(null);
    } else setDraft(tool === 'pen' ? { tool, points: [point], color, scale } : { tool, from: point, to: point, color, scale });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!from) return;
    const point = at(e);
    if (isChoosing) setArea(areaBetween(from, point, screen));
    else
      setDraft((d) =>
        !d || d.tool === 'text' ? d : d.tool === 'pen' ? { ...d, points: [...d.points, point] } : { ...d, to: point }
      );
  };

  const onPointerUp = () => {
    if (!from) return;
    setFrom(null);
    if (isChoosing) {
      // A click takes the whole screen.
      if (!area || isClick(area, scale)) setArea({ x: 0, y: 0, width: screen.width, height: screen.height });
      setTool('arrow');
    } else if (draft) {
      setMarks([...marks, draft]);
      setDraft(null);
    }
  };

  const undo = () => (writing ? setWriting(null) : setMarks(marks.slice(0, -1)));

  const finish = async (action: (png: Blob) => Promise<boolean>) => {
    if (!area || isBusy) return;
    setIsBusy(true);
    try {
      if (await action(await cutOut(screen, screen, area, withText()))) onClose();
    } catch (err) {
      onError(err);
    } finally {
      setIsBusy(false);
    }
  };
  const copy = () => finish((png) => deskpilotApi.copyPicture(png).then(() => true));
  const save = () => finish((png) => deskpilotApi.savePicture(png, screenshotName(new Date())));

  useEffect(() => {
    if (writing) textRef.current?.focus();
  }, [writing?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!area || from) return;
      const key = e.key.toLowerCase();
      if (writing) {
        if (e.key === 'Enter') finishText();
        else if (e.key === 'Escape') setWriting(null);
        else return;
      } else if (e.ctrlKey && key === 'c') void copy();
      else if (e.ctrlKey && key === 's') void save();
      else if (e.ctrlKey && key === 'z') undo();
      else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) void copy();
      else return;
      e.preventDefault();
    };
    // First, so that Esc while writing doesn't close the window.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const names: Record<'area' | DrawTool, string> = {
    area: t('Choose the area again'),
    arrow: t('Arrow'),
    box: t('Box'),
    pen: t('Pen'),
    text: t('Text'),
    blur: t('Hide something'),
  };
  const shown = area && !(from && isChoosing && isClick(area, scale)) ? area : null;
  const bottom = area ? (area.y + area.height) / scale : 0;
  const barTop = bottom + BAR_ROOM < window.innerHeight ? bottom + 14 : Math.max(8, window.innerHeight - BAR_ROOM);
  const middle = area ? (area.x + area.width / 2) / scale : 0;
  const icon = (path: string) => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );

  return (
    <>
      <div className={`screen-area ${tool === 'text' ? 'writes' : ''}`} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}>
        <ScreenCanvas screen={screen} area={shown} marks={draft ? [...marks, draft] : marks} />
        {isChoosing && !from && (
          <p className="screen-message" role="status">
            {t('Draw a box around what you want, or click for the whole screen. Esc cancels.')}
          </p>
        )}
      </div>
      {writing && (
        <input
          ref={textRef}
          className="screen-text"
          aria-label={t('Text')}
          style={{ left: writing.at[0] / scale, top: writing.at[1] / scale, fontSize: TEXT_SIZE, color }}
          value={writing.text}
          maxLength={200}
          size={Math.max(6, writing.text.length + 1)}
          onChange={(e) => setWriting({ ...writing, text: e.target.value })}
        />
      )}
      {area && !(from && isChoosing) && !isChoosing && (
        <div className="screen-tools" role="toolbar" aria-label={t('Screenshot')} style={{ top: barTop, left: `clamp(300px, ${middle}px, 100vw - 300px)` }}>
          {(Object.keys(names) as (keyof typeof names)[]).map((id) => (
            <button key={id} type="button" className="screen-tool" aria-label={names[id]} title={names[id]} aria-pressed={tool === id} onClick={() => setTool(id)}>
              {icon(ICONS[id])}
            </button>
          ))}
          <span className="screen-line" />
          {COLORS.map((c) => (
            <button key={c} type="button" className="screen-dot" aria-label={t('Colour {0}', c)} aria-pressed={c === color} style={{ backgroundColor: c }} onClick={() => setColor(c)} />
          ))}
          <button type="button" className="screen-tool" aria-label={t('Undo')} title={t('Undo')} disabled={!marks.length && !writing} onClick={undo}>
            {icon(ICONS.undo)}
          </button>
          <span className="screen-line" />
          <button type="button" className="screen-button" disabled={isBusy} onClick={() => void save()}>
            {t('Save')}
          </button>
          <button type="button" className="screen-button primary" disabled={isBusy} onClick={() => void copy()}>
            {t('Copy')}
          </button>
        </div>
      )}
    </>
  );
}
