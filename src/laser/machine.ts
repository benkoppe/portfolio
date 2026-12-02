import { context2d, fillCircle, setShadow, strokeArc } from "./canvas";
import { clamp, type Point, type Rect } from "./geometry";
import type { HeadPose } from "./toolpath";

export const CARRIAGE_H = 48;

const CARRIAGE_W = 54;
const RAIL_W = 22;

export function parkPosition(header: DOMRect, slot: DOMRect, contentWidth = slot.width): Point {
  const originX = slot.left - header.left;
  const originY = slot.top - header.top;
  const gap = clamp(slot.height * 0.55, 44, 90);
  const besideX = originX + Math.max(slot.width, contentWidth) + gap;
  if (besideX <= header.width - 40) {
    return { x: besideX, y: originY + slot.height * 0.55 };
  }
  return {
    x: header.width - 40,
    y: Math.max(CARRIAGE_H / 2 + 8, originY - CARRIAGE_H / 2 - 12),
  };
}

export function machineFootprint(at: Point, viewportRight: number): Rect[] {
  const halfRail = RAIL_W / 2;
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

export class MachineRenderer {
  private brushed: CanvasPattern | string | null = null;

  paint(ctx: CanvasRenderingContext2D, pose: HeadPose, pageRight: number, dpr: number) {
    const { at } = pose;
    this.paintRail(ctx, at, -Math.PI / 2, at.y + 60, dpr);
    this.paintRail(ctx, at, 0, pageRight - at.x + 60, dpr);
    this.paintCarriage(ctx, at, dpr);
    this.paintHead(ctx, at, pose.firing, dpr);
    if (pose.firing) this.paintBloom(ctx, at, pose.pierce);
  }

  private brushedAluminium(ctx: CanvasRenderingContext2D): CanvasPattern | string {
    if (this.brushed !== null) return this.brushed;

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

    this.brushed = ctx.createPattern(canvas, "repeat") ?? "transparent";
    return this.brushed;
  }

  private paintRail(
    ctx: CanvasRenderingContext2D,
    origin: Point,
    angle: number,
    length: number,
    dpr: number,
  ) {
    const half = RAIL_W / 2;
    ctx.save();
    ctx.translate(origin.x, origin.y);
    ctx.rotate(angle);

    ctx.save();
    setShadow(ctx, dpr, "rgba(40,30,20,0.2)", 24, 12, 18);
    ctx.fillStyle = "#d4d2cd";
    ctx.fillRect(0, -half, length, RAIL_W);
    ctx.restore();

    const grad = ctx.createLinearGradient(0, -half, 0, half);
    grad.addColorStop(0, "#f6f5f2");
    grad.addColorStop(0.35, "#e2e0dc");
    grad.addColorStop(1, "#c3c1bc");
    ctx.fillStyle = grad;
    ctx.fillRect(0, -half, length, RAIL_W);

    ctx.fillStyle = this.brushedAluminium(ctx);
    ctx.fillRect(0, -half, length, RAIL_W);

    ctx.fillStyle = "#a7a5a0";
    ctx.fillRect(0, -2.5, length, 5);
    ctx.fillStyle = "rgba(0,0,0,0.28)";
    ctx.fillRect(0, -2.5, length, 1);
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillRect(0, 2.5, length, 0.75);
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillRect(0, -half, length, 0.75);
    ctx.fillStyle = "rgba(0,0,0,0.25)";
    ctx.fillRect(0, half - 0.75, length, 0.75);
    ctx.restore();
  }

  private paintCarriage(ctx: CanvasRenderingContext2D, center: Point, dpr: number) {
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
    const plate = ctx.createLinearGradient(left, top, left + CARRIAGE_W, top + CARRIAGE_H);
    plate.addColorStop(0, "#f4f3f0");
    plate.addColorStop(1, "#c6c4bf");
    ctx.fillStyle = plate;
    ctx.fillRect(left, top, CARRIAGE_W, CARRIAGE_H);
    ctx.translate(left, top);
    ctx.fillStyle = this.brushedAluminium(ctx);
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

    const inset = 6.5;
    for (const [bx, by] of [
      [left + inset, top + inset],
      [left + CARRIAGE_W - inset, top + inset],
      [left + inset, top + CARRIAGE_H - inset],
      [left + CARRIAGE_W - inset, top + CARRIAGE_H - inset],
    ]) {
      const bolt = ctx.createRadialGradient(bx - 0.8, by - 0.8, 0, bx, by, 2.4);
      bolt.addColorStop(0, "#ffffff");
      bolt.addColorStop(0.6, "#b9b7b2");
      bolt.addColorStop(1, "#7e7c77");
      ctx.fillStyle = bolt;
      fillCircle(ctx, bx, by, 2.3);
      ctx.fillStyle = "rgba(0,0,0,0.55)";
      fillCircle(ctx, bx, by, 0.9);
    }
  }

  private paintHead(ctx: CanvasRenderingContext2D, center: Point, firing: boolean, dpr: number) {
    const { x, y } = center;
    const radius = 15;

    ctx.save();
    setShadow(ctx, dpr, "rgba(40,30,20,0.38)", 12, 10, 15);
    const housing = ctx.createRadialGradient(x - 5, y - 6, 1, x, y, radius);
    housing.addColorStop(0, "#4d4c4a");
    housing.addColorStop(0.7, "#262524");
    housing.addColorStop(1, "#141413");
    ctx.fillStyle = housing;
    fillCircle(ctx, x, y, radius);
    ctx.restore();

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(255,255,255,0.30)";
    strokeArc(ctx, x, y, radius - 0.7, Math.PI * 1.05, Math.PI * 1.6);
    ctx.strokeStyle = "rgba(0,0,0,0.65)";
    strokeArc(ctx, x, y, 10.5);
    ctx.strokeStyle = "rgba(255,255,255,0.10)";
    strokeArc(ctx, x, y, 11.4, Math.PI, Math.PI * 1.7);

    const nozzle = ctx.createRadialGradient(x - 2.2, y - 2.6, 0.5, x, y, 7.5);
    nozzle.addColorStop(0, "#fbe8bd");
    nozzle.addColorStop(0.45, "#cfa25a");
    nozzle.addColorStop(1, "#6f4d22");
    ctx.fillStyle = nozzle;
    fillCircle(ctx, x, y, 7.2);

    const bore = ctx.createRadialGradient(x, y, 0, x, y, 3.4);
    bore.addColorStop(0, "#2a1d0c");
    bore.addColorStop(1, "#8a6431");
    ctx.fillStyle = bore;
    fillCircle(ctx, x, y, 3.4);

    ctx.fillStyle = firing ? "#fff4dc" : "#0c0905";
    fillCircle(ctx, x, y, 1.3);
  }

  private paintBloom(ctx: CanvasRenderingContext2D, center: Point, pierce: number) {
    const radius = (34 + 18 * pierce) * (0.85 + Math.random() * 0.3);
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const glow = ctx.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
    glow.addColorStop(0, `rgba(255,214,150,${0.55 + 0.3 * pierce})`);
    glow.addColorStop(0.25, "rgba(255,150,70,0.22)");
    glow.addColorStop(1, "rgba(255,120,40,0)");
    ctx.fillStyle = glow;
    fillCircle(ctx, center.x, center.y, radius);
    ctx.restore();
  }
}
