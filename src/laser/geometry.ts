export interface Pt {
  x: number;
  y: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

export const lerp = (a: Pt, b: Pt, t: number): Pt => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;

export const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;

/** Rotates a vector by an angle given as `(cos, sin)`. */
export const rotate = (p: Pt, cos: number, sin: number): Pt => ({
  x: cos * p.x - sin * p.y,
  y: sin * p.x + cos * p.y,
});

/** Transforms a point from a frame at `origin` rotated by `(cos, sin)` into world coordinates. */
export const toWorld = (origin: Pt, cos: number, sin: number, local: Pt): Pt => ({
  x: origin.x + cos * local.x - sin * local.y,
  y: origin.y + sin * local.x + cos * local.y,
});

/** Transforms a world point into a frame at `origin` rotated by `(cos, sin)`. */
export const toLocal = (origin: Pt, cos: number, sin: number, world: Pt): Pt => {
  const dx = world.x - origin.x;
  const dy = world.y - origin.y;
  return {
    x: cos * dx + sin * dy,
    y: -sin * dx + cos * dy,
  };
};

/** Signed shortest angular delta from `from` to `to`, in `[-PI, PI]`. */
export function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}

export function boundsOf(pts: readonly Pt[]): Rect {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  }
  return { x0, y0, x1, y1 };
}

export function pointInPolygon(point: Pt, polygon: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    const crossesY = a.y > point.y !== b.y > point.y;
    if (crossesY && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
