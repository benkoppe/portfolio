/**
 * "Koppe" as one continuous stroke, designed upright in y-down units: baseline 0, x-height -280,
 * cap height -680, descender +300.
 */
import type { DesignPoint, ScoreSpec } from "./artwork";

const K: DesignPoint[] = [
  [-40, -430],
  [15, -590],
  [85, -675],
  [105, -650],
  [85, -440],
  [62, -200],
  [45, 0],
  [95, -190],
  [170, -410],
  [270, -620],
  [305, -668],
  [292, -640],
  [215, -470],
  [160, -355],
  [138, -322],
  [168, -305],
  [228, -175],
  [288, -40],
  [340, 0],
  [392, -70],
];
const o: DesignPoint[] = [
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
  [540, -244],
];
const p = (x: number): DesignPoint[] => [
  [x + 20, -262],
  [x + 34, -286],
  [x + 26, -90],
  [x + 12, 140],
  [x + 2, 296],
  [x + 30, 268],
  [x + 42, 80],
  [x + 50, -70],
  [x + 82, -228],
  [x + 140, -286],
  [x + 190, -245],
  [x + 196, -125],
  [x + 156, -20],
  [x + 96, 2],
  [x + 56, -36],
  [x + 120, -95],
  [x + 190, -170],
];
const e: DesignPoint[] = [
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

export const KOPPE: ScoreSpec = {
  strokes: [
    catmullRom([...K, ...o, ...p(560), ...p(770), ...e].map(([x, y]): DesignPoint => [x - y * SLANT, y])),
  ],
  refHeight: 680,
  capHeight: 0.46,
  tilt: (-8 * Math.PI) / 180,
  gap: 0.16,
};

function dot(cx: number, cy: number, rx: number, ry: number): DesignPoint[] {
  return catmullRom(
    [
      [cx, cy],
      [cx + rx * 0.9, cy - ry * 0.3],
      [cx + rx * 0.3, cy + ry],
      [cx - rx * 0.9, cy + ry * 0.25],
      [cx - rx * 0.2, cy - ry],
      [cx + rx * 0.6, cy - ry * 0.45],
    ],
    4,
  );
}

const SMILE_ARC: DesignPoint[] = catmullRom([
  [178, -60],
  [248, -135],
  [298, -235],
  [316, -345],
  [304, -445],
  [254, -555],
  [180, -645],
]);

export const SMILEY: ScoreSpec = {
  strokes: [dot(46, -480, 11, 13), dot(56, -225, 11, 13), SMILE_ARC],
  refHeight: 680,
  capHeight: 0.54,
  tilt: (-8 * Math.PI) / 180,
  gap: 0.22,
  speed: 0.13,
};

function catmullRom(pts: DesignPoint[], steps = 7): DesignPoint[] {
  const out: DesignPoint[] = [];
  const q = [pts[0], ...pts, pts[pts.length - 1]];
  const knot = (a: DesignPoint, b: DesignPoint) => Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])) || 1e-4;
  for (let i = 1; i < q.length - 2; i++) {
    const [p0, p1, p2, p3] = [q[i - 1], q[i], q[i + 1], q[i + 2]];
    const t0 = 0;
    const t1 = t0 + knot(p0, p1);
    const t2 = t1 + knot(p1, p2);
    const t3 = t2 + knot(p2, p3);
    for (let s = 0; s < steps; s++) {
      const t = t1 + ((t2 - t1) * s) / steps;
      const lerp = (a: DesignPoint, b: DesignPoint, ta: number, tb: number): DesignPoint => {
        const u = (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u];
      };
      const a1 = lerp(p0, p1, t0, t1);
      const a2 = lerp(p1, p2, t1, t2);
      const a3 = lerp(p2, p3, t2, t3);
      out.push(lerp(lerp(a1, a2, t0, t2), lerp(a2, a3, t1, t3), t1, t2));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
