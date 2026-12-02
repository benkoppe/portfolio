import { clamp, type Point, type Rect } from "../geometry";

export interface Cutout {
  path: Path2D;
  bbox: Rect;
}

export interface Shape {
  readonly path: Path2D;
  readonly radius: number;
  readonly circles: readonly Point[];
  readonly hash: ReadonlyMap<number, readonly number[]>;
  readonly cell: number;
  readonly bound: number;
  readonly invMass: number;
  readonly invInertia: number;
}

export function bodyStepFor(slotHeight: number): number {
  return clamp(slotHeight / 24, 3.5, 8);
}

export function spatialKey(cellX: number, cellY: number): number {
  return (cellX + 2048) * 4096 + (cellY + 2048);
}

/**
 * Samples the cutout on a uniform grid (with 3x3 sub-sampling per cell so thin serifs and
 * hairlines are never skipped) to build a solid circle collider and compute mass and inertia.
 */
export function buildShape(
  { path, bbox }: Cutout,
  step: number,
  hitCtx: CanvasRenderingContext2D,
): { shape: Shape; centroid: Point } | null {
  const isInside = (x: number, y: number) => hitCtx.isPointInPath(path, x, y, "evenodd");
  const sub = 3;
  const subStep = step / sub;
  const subMass = subStep * subStep;
  const subSelfInertia = (subStep * subStep) / 6;

  const subSamples: Point[] = [];
  const cellCenters: Point[] = [];

  for (let y = bbox.top; y < bbox.bottom; y += step) {
    for (let x = bbox.left; x < bbox.right; x += step) {
      let sumX = 0;
      let sumY = 0;
      let hits = 0;
      for (let sy = 0; sy < sub; sy++) {
        const py = y + (sy + 0.5) * subStep;
        for (let sx = 0; sx < sub; sx++) {
          const px = x + (sx + 0.5) * subStep;
          if (!isInside(px, py)) continue;
          subSamples.push({ x: px, y: py });
          sumX += px;
          sumY += py;
          hits++;
        }
      }
      if (hits > 0) cellCenters.push({ x: sumX / hits, y: sumY / hits });
    }
  }
  if (!subSamples.length) return null;

  let cx = 0;
  let cy = 0;
  for (const s of subSamples) {
    cx += s.x;
    cy += s.y;
  }
  cx /= subSamples.length;
  cy /= subSamples.length;

  const totalMass = subMass * subSamples.length;
  let inertia = 0;
  for (const s of subSamples) {
    const dx = s.x - cx;
    const dy = s.y - cy;
    inertia += subMass * (dx * dx + dy * dy + subSelfInertia);
  }

  const radius = step * 0.62;
  const circles = cellCenters.map((c) => ({ x: c.x - cx, y: c.y - cy }));

  const cell = radius * 2;
  const hash = new Map<number, number[]>();
  let bound = 0;
  for (const [index, circle] of circles.entries()) {
    const key = spatialKey(Math.floor(circle.x / cell), Math.floor(circle.y / cell));
    const bucket = hash.get(key);
    if (bucket) bucket.push(index);
    else hash.set(key, [index]);
    bound = Math.max(bound, Math.hypot(circle.x, circle.y) + radius);
  }

  const localPath = new Path2D();
  localPath.addPath(path, new DOMMatrix().translate(-cx, -cy));

  return {
    centroid: { x: cx, y: cy },
    shape: {
      path: localPath,
      radius,
      circles,
      hash,
      cell,
      bound,
      invMass: 1 / totalMass,
      invInertia: 1 / inertia,
    },
  };
}
