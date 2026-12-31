export type Point = [x: number, y: number];

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type DrawTool = 'arrow' | 'box' | 'pen' | 'blur' | 'text';

/** Something drawn on a screenshot, in pixels of the screen. */
export type Mark =
  | { tool: 'arrow' | 'box' | 'blur'; from: Point; to: Point; color: string; scale: number }
  | { tool: 'pen'; points: Point[]; color: string; scale: number }
  | { tool: 'text'; at: Point; text: string; color: string; scale: number };

/** The rectangle between two corners, kept inside the picture. */
export function areaBetween(a: Point, b: Point, limit: { width: number; height: number }): Area {
  const clamp = (value: number, max: number) => Math.round(Math.min(max, Math.max(0, value)));
  const [left, right] = [a[0], b[0]].map((x) => clamp(x, limit.width)).sort((p, q) => p - q);
  const [top, bottom] = [a[1], b[1]].map((y) => clamp(y, limit.height)).sort((p, q) => p - q);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Too small to be meant as an area: the user only clicked. */
export function isClick({ width, height }: Area, scale: number): boolean {
  return width < 6 * scale || height < 6 * scale;
}

export function hexColor([r, g, b]: Iterable<number>): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

export const TEXT_SIZE = 26;
export const TEXT_FONT = '700 {size}px "Manrope Variable", sans-serif';

/** Squares large enough that nothing under them can be read again. */
function hide(context: CanvasRenderingContext2D, area: Area, scale: number): void {
  if (area.width < 1 || area.height < 1) return;
  const size = 14 * scale;
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(area.width / size));
  small.height = Math.max(1, Math.round(area.height / size));
  const smallContext = small.getContext('2d');
  if (!smallContext) return;
  smallContext.imageSmoothingQuality = 'high';
  smallContext.drawImage(context.canvas, area.x, area.y, area.width, area.height, 0, 0, small.width, small.height);
  context.save();
  context.imageSmoothingEnabled = false;
  context.drawImage(small, area.x, area.y, area.width, area.height);
  context.restore();
}

export function drawMark(context: CanvasRenderingContext2D, mark: Mark): void {
  const { scale } = mark;
  if (mark.tool === 'blur') {
    hide(context, areaBetween(mark.from, mark.to, context.canvas), scale);
    return;
  }
  context.save();
  context.strokeStyle = mark.color;
  context.fillStyle = mark.color;
  context.lineWidth = 5 * scale;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  if (mark.tool === 'pen') {
    mark.points.forEach(([x, y], i) => (i ? context.lineTo(x, y) : context.moveTo(x, y)));
    context.stroke();
  } else if (mark.tool === 'text') {
    context.font = TEXT_FONT.replace('{size}', String(TEXT_SIZE * scale));
    context.textBaseline = 'top';
    context.fillText(mark.text, ...mark.at);
  } else if (mark.tool === 'box') {
    const { x, y, width, height } = areaBetween(mark.from, mark.to, context.canvas);
    context.roundRect(x, y, width, height, Math.min(8 * scale, width / 2, height / 2));
    context.stroke();
  } else {
    const [[x1, y1], [x2, y2]] = [mark.from, mark.to];
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.min(24 * scale, Math.hypot(x2 - x1, y2 - y1) / 2);
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    for (const side of [-0.55, 0.55]) {
      context.moveTo(x2, y2);
      context.lineTo(x2 - head * Math.cos(angle + side), y2 - head * Math.sin(angle + side));
    }
    context.stroke();
  }
  context.restore();
}

/** Part of the screen as its own picture, with everything drawn on it. */
export async function cutOut(screen: CanvasImageSource, limit: { width: number; height: number }, area: Area, marks: Mark[], zoom = 1): Promise<Blob> {
  const full = document.createElement('canvas');
  full.width = limit.width;
  full.height = limit.height;
  const context = full.getContext('2d');
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(area.width * zoom));
  out.height = Math.max(1, Math.round(area.height * zoom));
  const outContext = out.getContext('2d');
  if (!context || !outContext) throw new Error('canvas');
  context.drawImage(screen, 0, 0);
  marks.forEach((mark) => drawMark(context, mark));
  outContext.imageSmoothingQuality = 'high';
  outContext.drawImage(full, area.x, area.y, area.width, area.height, 0, 0, out.width, out.height);
  return new Promise((resolve, reject) =>
    out.toBlob((png) => (png ? resolve(png) : reject(new Error('png'))), 'image/png')
  );
}

/** "Screenshot 2027-01-14 15.30.05.png" */
export function screenshotName(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-');
  return `Screenshot ${day} ${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('.')}.png`;
}
