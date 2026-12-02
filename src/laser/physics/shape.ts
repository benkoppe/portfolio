import { clamp, type Point, type Rect } from "../geometry";

/** A piece of the sheet, relative to the origin it is added with. */
export interface Cutout {
  path: Path2D;
  bbox: Rect;
}

/** Immutable collision and mass geometry for a body, centered on its center of mass. */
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

const CIRCLE_RADIUS_FACTOR = 0.62;
const HASH_OFFSET = 2048;
const HASH_STRIDE = 4096;

/** Sample ring around a grid cell to detect points near the glyph's boundary. */
const BOUNDARY_RING: readonly [number, number][] = [
  [2, 0],
  [-2, 0],
  [0, 2],
  [0, -2],
  [1.4, 1.4],
  [-1.4, 1.4],
  [1.4, -1.4],
  [-1.4, -1.4],
];

/** Collision-circle spacing derived from the name slot height. */
export function bodyStepFor(slotHeight: number): number {
  return clamp(slotHeight / 24, 3.5, 8);
}

export function spatialKey(cellX: number, cellY: number): number {
  return (cellX + HASH_OFFSET) * HASH_STRIDE + (cellY + HASH_OFFSET);
}

/**
 * Voxelizes a cutout on a uniform grid to compute its mass, moment of inertia, and a thin band of
 * equal boundary collision circles indexed in a local spatial hash.
 */
export function buildShape(
  { path, bbox }: Cutout,
  step: number,
  hitCtx: CanvasRenderingContext2D,
): { shape: Shape; centroid: Point } | null {
  const isInside = (x: number, y: number) => hitCtx.isPointInPath(path, x, y, "evenodd");
  const samples: { x: number; y: number; onBoundary: boolean }[] = [];

  for (let y = bbox.top + step / 2; y < bbox.bottom; y += step) {
    for (let x = bbox.left + step / 2; x < bbox.right; x += step) {
      if (!isInside(x, y)) continue;
      const onBoundary = BOUNDARY_RING.some(([dx, dy]) => !isInside(x + dx * step, y + dy * step));
      samples.push({ x, y, onBoundary });
    }
  }
  if (!samples.length) return null;

  let cx = 0;
  let cy = 0;
  for (const sample of samples) {
    cx += sample.x;
    cy += sample.y;
  }
  cx /= samples.length;
  cy /= samples.length;

  const cellMass = step * step;
  const totalMass = cellMass * samples.length;
  const cellSelfInertia = (step * step) / 6;
  let inertia = 0;
  for (const sample of samples) {
    const dx = sample.x - cx;
    const dy = sample.y - cy;
    inertia += cellMass * (dx * dx + dy * dy + cellSelfInertia);
  }

  const radius = step * CIRCLE_RADIUS_FACTOR;
  const circles: Point[] = [];
  for (const sample of samples) {
    if (sample.onBoundary) circles.push({ x: sample.x - cx, y: sample.y - cy });
  }

  const cell = radius * 2;
  const hash = new Map<number, number[]>();
  let bound = 0;
  for (const [index, circle] of circles.entries()) {
    const bucketKey = spatialKey(Math.floor(circle.x / cell), Math.floor(circle.y / cell));
    const bucket = hash.get(bucketKey);
    if (bucket) bucket.push(index);
    else hash.set(bucketKey, [index]);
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
