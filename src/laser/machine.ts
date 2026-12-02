import { context2d, setShadow } from "./canvas";
import { clamp, type Point, type Rect } from "./geometry";
import type { HeadPose } from "./toolpath";

const RAIL_WIDTH = 22;
const RAIL_OVERSHOOT = 60;
export const CARRIAGE_W = 54;
export const CARRIAGE_H = 48;
const PARK_EDGE_MARGIN = 40;
const NOZZLE_HOUSING_RADIUS = 15;

/** Where the head rests beside (or on narrow screens, above) the name, in header-local px. */
export function parkPosition(header: DOMRect, slot: DOMRect): Point {
  const originX = slot.left - header.left;
  const originY = slot.top - header.top;
  const gap = clamp(slot.height * 0.55, 44, 90);
  const besideX = originX + slot.width + gap;
  if (besideX <= header.width - PARK_EDGE_MARGIN) {
    return { x: besideX, y: originY + slot.height * 0.55 };
  }
  return {
    x: header.width - PARK_EDGE_MARGIN,
    y: Math.max(CARRIAGE_H / 2 + 8, originY - CARRIAGE_H / 2 - 12),
  };
}

export function paintMachine(ctx: CanvasRenderingContext2D, pose: HeadPose, pageRight: number, dpr: number) {
  const { at } = pose;
  paintRail(ctx, at, -Math.PI / 2, at.y + RAIL_OVERSHOOT, dpr);
  paintRail(ctx, at, 0, pageRight - at.x + RAIL_OVERSHOOT, dpr);
  paintCarriage(ctx, at, dpr);
  paintHead(ctx, at, pose.firing, dpr);
  if (pose.firing) paintBloom(ctx, at, pose.pierce);
}

/**
 * In viewport px. The rails run off the page up and to the right, so the whole quadrant they
 * enclose is solid and nothing can land in the corner.
 */
export function machineFootprint(at: Point, viewportRight: number): Rect[] {
  const halfRail = RAIL_WIDTH / 2;
  return [
    {
      left: at.x - CARRIAGE_W / 2,
      top: at.y - CARRIAGE_H / 2,
      right: at.x + CARRIAGE_W / 2,
      bottom: at.y + CARRIAGE_H / 2,
    },
    { left: at.x - halfRail, top: -1e6, right: viewportRight + 1e4, bottom: at.y + halfRail },
  ];
}

let brushedCanvas: HTMLCanvasElement | null = null;
const brushedPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();

function createBrushTexture(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 64;
  const g = context2d(canvas);
  for (let y = 0; y < canvas.height; y++) {
    for (let i = 0; i < 6; i++) {
      const x = Math.random() * canvas.width;
      const len = 20 + Math.random() * 120;
      const shade = Math.random() < 0.5 ? 255 : 0;
      g.fillStyle = `rgba(${shade},${shade},${shade},${0.03 + Math.random() * 0.06})`;
      g.fillRect(x, y, len, 1);
      g.fillRect(x - canvas.width, y, len, 1);
    }
  }
  return canvas;
}

function brushedAluminium(ctx: CanvasRenderingContext2D): CanvasPattern | string {
  const cached = brushedPatterns.get(ctx);
  if (cached) return cached;
  brushedCanvas ??= createBrushTexture();
  const pattern = ctx.createPattern(brushedCanvas, "repeat");
  if (!pattern) return "transparent";
  brushedPatterns.set(ctx, pattern);
  return pattern;
}

function paintRail(ctx: CanvasRenderingContext2D, origin: Point, angle: number, length: number, dpr: number) {
  const halfWidth = RAIL_WIDTH / 2;
  ctx.save();
  ctx.translate(origin.x, origin.y);
  ctx.rotate(angle);

  ctx.save();
  setShadow(ctx, dpr, "rgba(40,30,20,0.2)", 24, 12, 18);
  ctx.fillStyle = "#d4d2cd";
  ctx.fillRect(0, -halfWidth, length, RAIL_WIDTH);
  ctx.restore();

  const bodyGradient = ctx.createLinearGradient(0, -halfWidth, 0, halfWidth);
  bodyGradient.addColorStop(0, "#f6f5f2");
  bodyGradient.addColorStop(0.35, "#e2e0dc");
  bodyGradient.addColorStop(1, "#c3c1bc");
  ctx.fillStyle = bodyGradient;
  ctx.fillRect(0, -halfWidth, length, RAIL_WIDTH);

  ctx.fillStyle = brushedAluminium(ctx);
  ctx.fillRect(0, -halfWidth, length, RAIL_WIDTH);

  // Center T-slot channel and specular bevels.
  ctx.fillStyle = "#a7a5a0";
  ctx.fillRect(0, -2.5, length, 5);
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(0, -2.5, length, 1);
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.fillRect(0, 2.5, length, 0.75);
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(0, -halfWidth, length, 0.75);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(0, halfWidth - 0.75, length, 0.75);

  ctx.restore();
}

function paintCarriage(ctx: CanvasRenderingContext2D, center: Point, dpr: number) {
  const left = center.x - CARRIAGE_W / 2;
  const top = center.y - CARRIAGE_H / 2;

  ctx.save();
  setShadow(ctx, dpr, "rgba(40,30,20,0.28)", 14, 7, 11);
  ctx.fillStyle = "#dddbd6";
  ctx.beginPath();
  ctx.roundRect(left, top, CARRIAGE_W, CARRIAGE_H, 4);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(left, top, CARRIAGE_W, CARRIAGE_H, 4);
  ctx.clip();
  const plateGradient = ctx.createLinearGradient(left, top, left + CARRIAGE_W, top + CARRIAGE_H);
  plateGradient.addColorStop(0, "#f4f3f0");
  plateGradient.addColorStop(1, "#c6c4bf");
  ctx.fillStyle = plateGradient;
  ctx.fillRect(left, top, CARRIAGE_W, CARRIAGE_H);
  ctx.translate(left, top);
  ctx.fillStyle = brushedAluminium(ctx);
  ctx.fillRect(0, 0, CARRIAGE_W, CARRIAGE_H);
  ctx.restore();

  ctx.lineWidth = 0.75;
  ctx.strokeStyle = "rgba(0,0,0,0.30)";
  ctx.beginPath();
  ctx.roundRect(left + 0.375, top + 0.375, CARRIAGE_W - 0.75, CARRIAGE_H - 0.75, 4);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255,255,255,0.8)";
  ctx.beginPath();
  ctx.moveTo(left + 4, top + 1.2);
  ctx.lineTo(left + CARRIAGE_W - 4, top + 1.2);
  ctx.stroke();

  const boltInset = 6.5;
  const bolts: [number, number][] = [
    [left + boltInset, top + boltInset],
    [left + CARRIAGE_W - boltInset, top + boltInset],
    [left + boltInset, top + CARRIAGE_H - boltInset],
    [left + CARRIAGE_W - boltInset, top + CARRIAGE_H - boltInset],
  ];
  for (const [bx, by] of bolts) {
    const boltGradient = ctx.createRadialGradient(bx - 0.8, by - 0.8, 0, bx, by, 2.4);
    boltGradient.addColorStop(0, "#ffffff");
    boltGradient.addColorStop(0.6, "#b9b7b2");
    boltGradient.addColorStop(1, "#7e7c77");
    ctx.fillStyle = boltGradient;
    ctx.beginPath();
    ctx.arc(bx, by, 2.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.arc(bx, by, 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
}

function paintHead(ctx: CanvasRenderingContext2D, center: Point, firing: boolean, dpr: number) {
  ctx.save();
  setShadow(ctx, dpr, "rgba(40,30,20,0.38)", 12, 10, 15);
  const housingGradient = ctx.createRadialGradient(
    center.x - 5,
    center.y - 6,
    1,
    center.x,
    center.y,
    NOZZLE_HOUSING_RADIUS,
  );
  housingGradient.addColorStop(0, "#4d4c4a");
  housingGradient.addColorStop(0.7, "#262524");
  housingGradient.addColorStop(1, "#141413");
  ctx.fillStyle = housingGradient;
  ctx.beginPath();
  ctx.arc(center.x, center.y, NOZZLE_HOUSING_RADIUS, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.30)";
  ctx.beginPath();
  ctx.arc(center.x, center.y, NOZZLE_HOUSING_RADIUS - 0.7, Math.PI * 1.05, Math.PI * 1.6);
  ctx.stroke();

  ctx.strokeStyle = "rgba(0,0,0,0.65)";
  ctx.beginPath();
  ctx.arc(center.x, center.y, 10.5, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.beginPath();
  ctx.arc(center.x, center.y, 11.4, Math.PI * 1.0, Math.PI * 1.7);
  ctx.stroke();

  // Brass nozzle cone.
  const nozzleGradient = ctx.createRadialGradient(
    center.x - 2.2,
    center.y - 2.6,
    0.5,
    center.x,
    center.y,
    7.5,
  );
  nozzleGradient.addColorStop(0, "#fbe8bd");
  nozzleGradient.addColorStop(0.45, "#cfa25a");
  nozzleGradient.addColorStop(1, "#6f4d22");
  ctx.fillStyle = nozzleGradient;
  ctx.beginPath();
  ctx.arc(center.x, center.y, 7.2, 0, Math.PI * 2);
  ctx.fill();

  const boreGradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, 3.4);
  boreGradient.addColorStop(0, "#2a1d0c");
  boreGradient.addColorStop(1, "#8a6431");
  ctx.fillStyle = boreGradient;
  ctx.beginPath();
  ctx.arc(center.x, center.y, 3.4, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = firing ? "#fff4dc" : "#0c0905";
  ctx.beginPath();
  ctx.arc(center.x, center.y, 1.3, 0, Math.PI * 2);
  ctx.fill();
}

function paintBloom(ctx: CanvasRenderingContext2D, center: Point, pierce: number) {
  const flicker = 0.85 + Math.random() * 0.3;
  const radius = (34 + 18 * pierce) * flicker;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const bloomGradient = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
  bloomGradient.addColorStop(0, `rgba(255,214,150,${0.55 + 0.3 * pierce})`);
  bloomGradient.addColorStop(0.25, "rgba(255,150,70,0.22)");
  bloomGradient.addColorStop(1, "rgba(255,120,40,0)");
  ctx.fillStyle = bloomGradient;
  ctx.beginPath();
  ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
