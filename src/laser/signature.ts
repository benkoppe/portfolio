/**
 * A hand-drawn "Koppe" signature as ONE continuous stroke, so the cutter can sign it in a
 * single, unbroken pass (no pen lifts, no jumps between letters).
 *
 * Points are designed upright, letter by letter, in y-down units: baseline 0,
 * x-height -280, cap height -680, descender +300. They're slanted like handwriting and
 * smoothed with a centripetal Catmull-Rom spline. Used at build time only.
 */
type P = [number, number];

const K: P[] = [
  [-40, -430],
  [15, -590],
  [85, -675],
  [105, -650], // lead-in flourish to the top of the stem
  [85, -440],
  [62, -200],
  [45, 0], // stem
  [95, -190],
  [170, -410],
  [270, -620],
  [305, -668],
  [292, -640], // arm, with a small hook
  [215, -470],
  [160, -355],
  [138, -322],
  [168, -305], // into the waist, small loop
  [228, -175],
  [288, -40],
  [340, 0],
  [392, -70], // leg, flowing into the o
];
const o: P[] = [
  [480, -262],
  [438, -282],
  [398, -200],
  [400, -55],
  [452, 0],
  [512, -70],
  [528, -195],
  [500, -272],
  [470, -262],
  [492, -238],
  [540, -244], // close with a small loop, exit
];
const p = (x: number): P[] => [
  [x + 20, -262],
  [x + 34, -286], // up to the stem
  [x + 26, -90],
  [x + 12, 140],
  [x + 2, 296],
  [x + 30, 268],
  [x + 42, 80],
  [x + 50, -70], // descender loop
  [x + 82, -228],
  [x + 140, -286],
  [x + 190, -245],
  [x + 196, -125],
  [x + 156, -20],
  [x + 96, 2],
  [x + 56, -36], // bowl
  [x + 120, -95],
  [x + 190, -170], // exit up towards the next letter
];
const e: P[] = [
  [1012, -130],
  [1070, -185],
  [1096, -245],
  [1066, -284],
  [1016, -258],
  [992, -160],
  [1006, -45],
  [1058, 0],
  [1122, -35],
  [1180, -115],
  [1214, -170],
];

const SLANT = 0.24;

/** Cap height of the design, for sizing against other type. */
export const SIGNATURE_CAP = 680;

/** The signature as a dense polyline (design units, baseline at y = 0). */
export const KOPPE: P[] = catmullRom(
  [...K, ...o, ...p(560), ...p(770), ...e].map(([x, y]): P => [x - y * SLANT, y]),
);

/** Centripetal Catmull-Rom spline through `pts` (no cusps or self-intersections in segments). */
function catmullRom(pts: P[], steps = 7): P[] {
  const out: P[] = [];
  const q = [pts[0], ...pts, pts[pts.length - 1]];
  const knot = (a: P, b: P) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1e-4;
  for (let i = 1; i < q.length - 2; i++) {
    const [p0, p1, p2, p3] = [q[i - 1], q[i], q[i + 1], q[i + 2]];
    const t0 = 0,
      t1 = t0 + knot(p0, p1),
      t2 = t1 + knot(p1, p2),
      t3 = t2 + knot(p2, p3);
    for (let s = 0; s < steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const lerp = (a: P, b: P, ta: number, tb: number): P => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const A1 = lerp(p0, p1, t0, t1),
        A2 = lerp(p1, p2, t1, t2),
        A3 = lerp(p2, p3, t2, t3);
      out.push(lerp(lerp(A1, A2, t0, t2), lerp(A2, A3, t1, t3), t1, t2));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
