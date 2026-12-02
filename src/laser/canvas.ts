export const DPR_CAP = 2;

export function cappedDpr(cap = DPR_CAP): number {
  return Math.min(cap, window.devicePixelRatio || 1);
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

/**
 * Sets a Canvas 2D shadow in CSS px. Shadow blur and offsets are unaffected by the CTM, so they
 * must be scaled by `dpr` to stay consistent across 1x and Retina displays.
 */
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
