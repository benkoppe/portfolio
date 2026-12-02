/**
 * The machine's form: two aluminium rails meeting at a carriage that carries the laser head.
 * Painting it and the space it occupies are the same knowledge, so its dimensions live here.
 * Light comes from the top-left, so every part casts its shadow down-right.
 */
import type { Pt, Rect } from "./geometry";

const RAIL_W = 22; // aluminium extrusion width
export const CARRIAGE_W = 54;
export const CARRIAGE_H = 48;

/**
 * Paint the machine with its head at `at`. The rails run up off the page and right to
 * `pageRight` (and beyond). `beam` lights the nozzle; `pierce` (1 → 0) brightens the bloom.
 */
export function paintMachine(
  ctx: CanvasRenderingContext2D,
  at: Pt,
  beam: boolean,
  pierce: number,
  pageRight: number,
) {
  rail(ctx, at, -Math.PI / 2, at.y + 60);
  rail(ctx, at, 0, pageRight - at.x + 60);
  carriage(ctx, at);
  head(ctx, at, beam);
  if (beam) bloom(ctx, at, pierce);
}

/**
 * The boxes the parked machine occupies, in viewport px. The rails run on forever (up and to
 * the right), so the whole quadrant they enclose is one solid region: nothing can be thrown
 * over into the corner, and anything already in there when the machine parks falls out.
 */
export function machineFootprint(at: Pt, viewportRight: number): Rect[] {
  const rail = RAIL_W / 2;
  return [
    {
      x0: at.x - CARRIAGE_W / 2,
      y0: at.y - CARRIAGE_H / 2,
      x1: at.x + CARRIAGE_W / 2,
      y1: at.y + CARRIAGE_H / 2,
    },
    { x0: at.x - rail, y0: -1e6, x1: viewportRight + 1e4, y1: at.y + rail },
  ];
}

/** Soft contact shadow for a part (shadow offsets are in screen space, so light stays fixed). */
function shadow(ctx: CanvasRenderingContext2D, alpha: number, blur: number, ox: number, oy: number) {
  ctx.shadowColor = `rgba(40,30,20,${alpha})`;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetX = ox;
  ctx.shadowOffsetY = oy;
}

/** Brushed-aluminium texture, generated on first use. */
let brushed: CanvasPattern | null = null;
function brushedAluminium(ctx: CanvasRenderingContext2D) {
  if (brushed) return brushed;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d")!;
  for (let y = 0; y < c.height; y++) {
    for (let i = 0; i < 6; i++) {
      const x = Math.random() * c.width;
      const len = 20 + Math.random() * 120;
      const v = Math.random() < 0.5 ? 255 : 0;
      g.fillStyle = `rgba(${v},${v},${v},${0.03 + Math.random() * 0.06})`;
      g.fillRect(x, y, len, 1);
      g.fillRect(x - c.width, y, len, 1);
    }
  }
  return (brushed = ctx.createPattern(c, "repeat")!);
}

/** An aluminium extrusion from `o`, running `len` px in direction `angle`. */
function rail(ctx: CanvasRenderingContext2D, o: Pt, angle: number, len: number) {
  const bh = RAIL_W;
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(angle);
  ctx.save();
  shadow(ctx, 0.2, 24, 12, 18);
  ctx.fillStyle = "#d4d2cd";
  ctx.fillRect(0, -bh / 2, len, bh);
  ctx.restore();
  const bg = ctx.createLinearGradient(0, -bh / 2, 0, bh / 2);
  bg.addColorStop(0, "#f6f5f2");
  bg.addColorStop(0.35, "#e2e0dc");
  bg.addColorStop(1, "#c3c1bc");
  ctx.fillStyle = bg;
  ctx.fillRect(0, -bh / 2, len, bh);
  ctx.fillStyle = brushedAluminium(ctx);
  ctx.fillRect(0, -bh / 2, len, bh);
  // T-slot groove along the extrusion
  ctx.fillStyle = "#a7a5a0";
  ctx.fillRect(0, -2.5, len, 5);
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(0, -2.5, len, 1);
  ctx.fillStyle = "rgba(255,255,255,0.55)";
  ctx.fillRect(0, 2.5, len, 0.75);
  // crisp edges
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.fillRect(0, -bh / 2, len, 0.75);
  ctx.fillStyle = "rgba(0,0,0,0.25)";
  ctx.fillRect(0, bh / 2 - 0.75, len, 0.75);
  ctx.restore();
}

/** The carriage plate riding on the rails, with four cap screws. */
function carriage(ctx: CanvasRenderingContext2D, p: Pt) {
  const cw = CARRIAGE_W,
    ch = CARRIAGE_H;
  const cx = p.x - cw / 2,
    cy = p.y - ch / 2;
  ctx.save();
  shadow(ctx, 0.28, 14, 7, 11);
  ctx.fillStyle = "#dddbd6";
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, 4);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cx, cy, cw, ch, 4);
  ctx.clip();
  const pg = ctx.createLinearGradient(cx, cy, cx + cw, cy + ch);
  pg.addColorStop(0, "#f4f3f0");
  pg.addColorStop(1, "#c6c4bf");
  ctx.fillStyle = pg;
  ctx.fillRect(cx, cy, cw, ch);
  ctx.translate(cx, cy);
  ctx.fillStyle = brushedAluminium(ctx);
  ctx.fillRect(0, 0, cw, ch);
  ctx.restore();
  ctx.lineWidth = 0.75;
  ctx.strokeStyle = "rgba(0,0,0,0.30)";
  ctx.beginPath();
  ctx.roundRect(cx + 0.375, cy + 0.375, cw - 0.75, ch - 0.75, 4);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.8)";
  ctx.beginPath();
  ctx.moveTo(cx + 4, cy + 1.2);
  ctx.lineTo(cx + cw - 4, cy + 1.2);
  ctx.stroke();
  for (const [sx, sy] of [
    [cx + 6.5, cy + 6.5],
    [cx + cw - 6.5, cy + 6.5],
    [cx + 6.5, cy + ch - 6.5],
    [cx + cw - 6.5, cy + ch - 6.5],
  ]) {
    const sg = ctx.createRadialGradient(sx - 0.8, sy - 0.8, 0, sx, sy, 2.4);
    sg.addColorStop(0, "#ffffff");
    sg.addColorStop(0.6, "#b9b7b2");
    sg.addColorStop(1, "#7e7c77");
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.beginPath();
    ctx.arc(sx, sy, 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
}

/** The laser head: a black anodised tube with a brass nozzle that glows while firing. */
function head(ctx: CanvasRenderingContext2D, p: Pt, beam: boolean) {
  const R = 15;
  ctx.save();
  shadow(ctx, 0.38, 12, 10, 15);
  const hg = ctx.createRadialGradient(p.x - 5, p.y - 6, 1, p.x, p.y, R);
  hg.addColorStop(0, "#4d4c4a");
  hg.addColorStop(0.7, "#262524");
  hg.addColorStop(1, "#141413");
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.arc(p.x, p.y, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  // rim highlight (top-left) and machined step
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.30)";
  ctx.beginPath();
  ctx.arc(p.x, p.y, R - 0.7, Math.PI * 1.05, Math.PI * 1.6);
  ctx.stroke();
  ctx.strokeStyle = "rgba(0,0,0,0.65)";
  ctx.beginPath();
  ctx.arc(p.x, p.y, 10.5, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,0.10)";
  ctx.beginPath();
  ctx.arc(p.x, p.y, 11.4, Math.PI * 1.0, Math.PI * 1.7);
  ctx.stroke();
  // brass nozzle
  const ng = ctx.createRadialGradient(p.x - 2.2, p.y - 2.6, 0.5, p.x, p.y, 7.5);
  ng.addColorStop(0, "#fbe8bd");
  ng.addColorStop(0.45, "#cfa25a");
  ng.addColorStop(1, "#6f4d22");
  ctx.fillStyle = ng;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 7.2, 0, Math.PI * 2);
  ctx.fill();
  const cg = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 3.4);
  cg.addColorStop(0, "#2a1d0c");
  cg.addColorStop(1, "#8a6431");
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(p.x, p.y, 3.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = beam ? "#fff4dc" : "#0c0905";
  ctx.beginPath();
  ctx.arc(p.x, p.y, 1.3, 0, Math.PI * 2);
  ctx.fill();
}

/** Light from the beam spilling over the head. */
function bloom(ctx: CanvasRenderingContext2D, p: Pt, pierce: number) {
  const k = 0.85 + Math.random() * 0.3;
  const Rb = (34 + 18 * pierce) * k;
  ctx.save();
  ctx.globalCompositeOperation = "screen";
  const bl = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, Rb);
  bl.addColorStop(0, `rgba(255,214,150,${0.55 + 0.3 * pierce})`);
  bl.addColorStop(0.25, "rgba(255,150,70,0.22)");
  bl.addColorStop(1, "rgba(255,120,40,0)");
  ctx.fillStyle = bl;
  ctx.beginPath();
  ctx.arc(p.x, p.y, Rb, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
