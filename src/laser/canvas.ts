import type { Point } from "./geometry";

export function cappedDpr(): number {
  return Math.min(2, window.devicePixelRatio || 1);
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  return ctx;
}

export function sizeCanvas(ctx: CanvasRenderingContext2D, width: number, height: number, dpr: number) {
  ctx.canvas.width = Math.round(width * dpr);
  ctx.canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

export function setShadow(
  ctx: CanvasRenderingContext2D,
  dpr: number,
  color: string,
  blur: number,
  offsetX = 0,
  offsetY = 0,
) {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur * dpr;
  ctx.shadowOffsetX = offsetX * dpr;
  ctx.shadowOffsetY = offsetY * dpr;
}

export function clearShadow(ctx: CanvasRenderingContext2D) {
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = 0;
}

export function fillCircle(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

export function strokeArc(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  start = 0,
  end = Math.PI * 2,
) {
  ctx.beginPath();
  ctx.arc(x, y, radius, start, end);
  ctx.stroke();
}

export function strokePolyline(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  width: number,
  color: string,
) {
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
  ctx.stroke();
}
