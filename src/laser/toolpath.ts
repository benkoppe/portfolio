import { clamp, dist, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import type { Piece, Sheet } from "./sheet";

/** A path the beam follows, with the time from the move's start that each point is reached. */
export interface Stroke {
  pts: Pt[];
  times: number[];
}

/** A cut through the sheet frees a letter body. Scoring is line work and frees nothing. */
type Beam = { kind: "cut"; stroke: Stroke; frees: Piece | null } | { kind: "score"; stroke: Stroke };

type Motion =
  { kind: "dwell"; at: Pt } | { kind: "travel"; from: Pt; to: Pt } | { kind: "pierce"; at: Pt } | Beam;

export type Move = Motion & { t0: number; dur: number };

export interface Toolpath {
  moves: Move[];
  duration: number;
  /** Where the head waits before the first cut, and returns to on replay. */
  start: Pt;
}

/** `pierce` falls from 1 to 0 through a pierce, and is 0 while cutting. */
export type Pose = { at: Pt; firing: false } | { at: Pt; firing: true; pierce: number };

export type BeamKind = Beam["kind"];

const FEED_PX_S: Record<BeamKind, number> = { cut: 820, score: 1500 };
const CORNER_SLOWDOWN: Record<BeamKind, number> = { cut: 0.72, score: 0.45 };
const PIERCE_S: Record<BeamKind, number> = { cut: 0.07, score: 0.03 };
const TRAVEL_PX_S = 1700;
const TRAVEL_MIN_S = 0.14;
const HOLD_S = 0.35;
const SETTLE_S = 0.2;
const OUTRO_S = 0.8;

/** Each glyph's counters, then its bodies, nearest first. Then the signature, and back to rest. */
export function planToolpath(sheet: Sheet): Toolpath {
  const beams: Beam[] = [];
  let pos: Pt = { x: 0, y: 0 };
  for (const glyph of sheet.glyphs) {
    const groups = [
      glyph.holes.map((outline) => ({ outline, frees: null })),
      glyph.pieces.map((p) => ({ outline: p.outline, frees: p })),
    ];
    for (const left of groups) {
      while (left.length) {
        let best = 0;
        let bestI = 0;
        let bestD = Infinity;
        for (let ci = 0; ci < left.length; ci++) {
          const { pts } = left[ci].outline;
          for (let i = 0; i < pts.length; i += 3) {
            const d = dist(pos, pts[i]);
            if (d < bestD) {
              bestD = d;
              best = ci;
              bestI = i;
            }
          }
        }
        const { outline, frees } = left.splice(best, 1)[0];
        const pts = [...outline.pts.slice(bestI), ...outline.pts.slice(0, bestI)];
        pts.push(pts[0]);
        beams.push({ kind: "cut", stroke: { pts, times: beamTimes(pts, "cut") }, frees });
        pos = pts[0];
      }
    }
  }
  if (sheet.signature.length > 1) {
    const pts = sheet.signature;
    beams.push({ kind: "score", stroke: { pts, times: beamTimes(pts, "score") } });
  }

  const start = beams[0]?.stroke.pts[0] ?? sheet.park;
  const moves: Move[] = [{ kind: "dwell", t0: 0, dur: HOLD_S, at: start }];
  let t = HOLD_S;
  pos = start;
  for (const [i, beam] of beams.entries()) {
    const { pts, times } = beam.stroke;
    if (i > 0) {
      const dur = TRAVEL_MIN_S + dist(pos, pts[0]) / TRAVEL_PX_S;
      moves.push({ kind: "travel", t0: t, dur, from: pos, to: pts[0] });
      t += dur;
    }
    const pierce = PIERCE_S[beam.kind];
    moves.push({ kind: "pierce", t0: t, dur: pierce, at: pts[0] });
    t += pierce;
    const dur = times[times.length - 1];
    moves.push({ ...beam, t0: t, dur });
    t += dur;
    pos = pts[pts.length - 1];
  }
  moves.push({ kind: "dwell", t0: t, dur: SETTLE_S, at: pos });
  t += SETTLE_S;
  moves.push({ kind: "travel", t0: t, dur: OUTRO_S, from: pos, to: sheet.park });
  return { moves, duration: t + OUTRO_S, start };
}

export function poseAt(path: Toolpath, t: number): Pose {
  const m = path.moves.find((m) => t < m.t0 + m.dur) ?? path.moves[path.moves.length - 1];
  const lt = clamp(t - m.t0, 0, m.dur);
  switch (m.kind) {
    case "dwell":
      return { at: m.at, firing: false };
    case "travel":
      return { at: lerp(m.from, m.to, easeInOut(lt / m.dur)), firing: false };
    case "pierce":
      return { at: m.at, firing: true, pierce: 1 - lt / m.dur };
    case "cut":
    case "score":
      return { at: pointAt(m.stroke, lt).p, firing: true, pierce: 0 };
    default: {
      const unhandled: never = m;
      return unhandled;
    }
  }
}

/** The part of `stroke` the beam covers between two times, with interpolated ends. */
export function sweep(stroke: Stroke, from: number, to: number): Stroke {
  const a = pointAt(stroke, from);
  const b = pointAt(stroke, to);
  const pts = [a.p];
  const times = [from];
  for (let i = a.i + 1; i <= b.i; i++) {
    pts.push(stroke.pts[i]);
    times.push(stroke.times[i]);
  }
  pts.push(b.p);
  times.push(to);
  return { pts, times };
}

/** The point reached at time `t`, and the index of the sample just before it. */
function pointAt({ pts, times }: Stroke, time: number): { p: Pt; i: number } {
  const t = clamp(time, 0, times[times.length - 1]);
  let lo = 0;
  let hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = times[hi] - times[lo] || 1;
  return { p: lerp(pts[lo], pts[hi], clamp((t - times[lo]) / span, 0, 1)), i: lo };
}

/** Time to reach each point, easing the feed down into corners like a real motion controller. */
function beamTimes(pts: Pt[], kind: BeamKind): number[] {
  const closed = kind === "cut";
  const feed = FEED_PX_S[kind];
  const slowdown = CORNER_SLOWDOWN[kind];
  const n = closed ? pts.length - 1 : pts.length;
  const at = (i: number) => (closed ? pts[((i % n) + n) % n] : pts[clamp(i, 0, n - 1)]);
  const factor: number[] = [1];
  for (let i = 1; i < pts.length; i++) {
    const a = at(i - 3);
    const b = at(i);
    const c = at(i + 3);
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = c.x - b.x;
    const v2y = c.y - b.y;
    const ang = Math.acos(
      clamp((v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1), -1, 1),
    );
    factor.push(1 - slowdown * smoothstep(0.2, 1.7, ang));
  }
  const radius = 6;
  const times = [0];
  for (let i = 1; i < pts.length; i++) {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(pts.length - 1, i + radius); j++) {
      sum += factor[j];
      count++;
    }
    times.push(times[i - 1] + dist(pts[i - 1], pts[i]) / (feed * (sum / count)));
  }
  return times;
}
