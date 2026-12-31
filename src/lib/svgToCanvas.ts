/**
 * Draws the shapes of an SVG that is part of the page. DeskPilot's pages may not load pictures
 * from memory, so the shapes are drawn one by one with the colours the page gives them.
 */
export function drawSvg(context: CanvasRenderingContext2D, svg: SVGSVGElement, x: number, y: number, width: number): void {
  const box = svg.viewBox.baseVal;
  const scale = width / box.width;
  context.save();
  context.translate(x - box.x * scale, y - box.y * scale);
  context.scale(scale, scale);
  for (const shape of svg.querySelectorAll<SVGElement>('path, circle, ellipse')) {
    const number = (name: string) => Number(shape.getAttribute(name));
    const path = new Path2D(shape.getAttribute('d') ?? undefined);
    if (shape.tagName === 'circle') path.arc(number('cx'), number('cy'), number('r'), 0, 2 * Math.PI);
    if (shape.tagName === 'ellipse') path.ellipse(number('cx'), number('cy'), number('rx'), number('ry'), 0, 0, 2 * Math.PI);
    const style = getComputedStyle(shape);
    context.globalAlpha = Number(style.opacity);
    if (style.fill !== 'none') {
      context.fillStyle = style.fill;
      context.fill(path);
    }
    if (style.stroke !== 'none') {
      context.strokeStyle = style.stroke;
      context.lineWidth = parseFloat(style.strokeWidth);
      context.lineCap = style.strokeLinecap as CanvasLineCap;
      context.stroke(path);
    }
  }
  context.restore();
}
