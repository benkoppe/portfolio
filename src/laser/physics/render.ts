import { clearShadow, setShadow } from "../canvas";
import { clamp, shortestAngleDelta, type Point } from "../geometry";
import type { Body, BodyPose } from "./world";

const HOMING_EASE_EXPONENT = 2.4;
const CHARRED_EDGE_WIDTH = 1.4;

function paintPiece(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  x: number,
  y: number,
  angle: number,
  dpr: number,
  colors: { fill: string; edge: string },
  restingShadow: number,
  lift: number,
  edgeAlpha: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  const shadowWeight = restingShadow * (1 - lift);
  const shadowAlpha = 0.22 * shadowWeight + 0.26 * lift;
  const blend = (resting: number, lifted: number) => resting * shadowWeight + lifted * lift;
  setShadow(ctx, dpr, `rgba(40,30,20,${shadowAlpha.toFixed(3)})`, blend(6, 18), blend(2.5, 9), blend(4, 14));

  ctx.fillStyle = colors.fill;
  ctx.fill(path, "evenodd");
  clearShadow(ctx);

  if (edgeAlpha > 0) {
    ctx.globalAlpha = edgeAlpha;
    ctx.lineWidth = CHARRED_EDGE_WIDTH;
    ctx.strokeStyle = colors.edge;
    ctx.stroke(path);
  }
  ctx.restore();
}

export function renderBodies(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  bodies: readonly Body[],
  colors: { fill: string; edge: string },
  draggedBody: Body | null,
) {
  ctx.clearRect(0, 0, width, height);
  for (const body of bodies) {
    const lift = draggedBody === body ? 1 : 0;
    paintPiece(ctx, body.shape.path, body.x, body.y, body.angle, dpr, colors, 1, lift, 1);
  }
}

export function renderHomingBodies(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  bodies: readonly Body[],
  snapshot: ReadonlyMap<Body, BodyPose>,
  progress: number,
  homeFlight: number,
  origin: Point,
  colors: { fill: string; edge: string },
) {
  ctx.clearRect(0, 0, width, height);
  const clamped = clamp(progress, 0, 1);
  const flightEase = Math.pow(clamp(clamped / homeFlight, 0, 1), HOMING_EASE_EXPONENT);
  const edgeAlpha = clamped < homeFlight ? 1 : (1 - clamped) / (1 - homeFlight);

  for (const body of bodies) {
    const start = snapshot.get(body);
    if (!start) {
      paintPiece(ctx, body.shape.path, body.x, body.y, body.angle, dpr, colors, 0, edgeAlpha, edgeAlpha);
      continue;
    }
    const targetX = origin.x + body.home.x;
    const targetY = origin.y + body.home.y;
    const x = start.x + (targetX - start.x) * flightEase;
    const y = start.y + (targetY - start.y) * flightEase;
    const angle = start.angle + shortestAngleDelta(start.angle, 0) * flightEase;
    paintPiece(ctx, body.shape.path, x, y, angle, dpr, colors, 0, edgeAlpha, edgeAlpha);
  }
}
