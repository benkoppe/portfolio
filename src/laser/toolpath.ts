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

/** A cooling trail segment from a recently cut or scored stroke. */
export interface ActiveTrail {
  stroke: Stroke;
  moveStartTime: number;
}

const FEED_PX_S: Record<BeamKind, number> = { cut: 820, score: 1500 };
const CORNER_SLOWDOWN: Record<BeamKind, number> = { cut: 0.72, score: 0.45 };
const PIERCE_S: Record<BeamKind, number> = { cut: 0.07, score: 0.03 };
const TRAVEL_PX_S = 1700;
const TRAVEL_MIN_S = 0.14;
const HOLD_S = 0.35;
const SETTLE_S = 0.2;
const OUTRO_S = 0.8;
const CORNER_LOOKAHEAD = 3;
const SMOOTHING_RADIUS = 6;

/** Plans each glyph's counters, then its bodies, nearest first. Then the signature, and back to `park`. */
export function planToolpath(sheet: Sheet, park: Pt): Toolpath {
  const beams: Beam[] = [];
  let cursor: Pt = { x: 0, y: 0 };

  for (const glyph of sheet.glyphs) {
    const groups = [
      glyph.holes.map((outline) => ({ outline, frees: null as Piece | null })),
      glyph.pieces.map((piece) => ({ outline: piece.outline, frees: piece as Piece | null })),
    ];

    for (const remaining of groups) {
      while (remaining.length) {
        let bestContour = 0;
        let bestPoint = 0;
        let bestDist = Infinity;
        for (let ci = 0; ci < remaining.length; ci++) {
          const { pts } = remaining[ci].outline;
          for (let i = 0; i < pts.length; i += 3) {
            const d = dist(cursor, pts[i]);
            if (d < bestDist) {
              bestDist = d;
              bestContour = ci;
              bestPoint = i;
            }
          }
        }
        const { outline, frees } = remaining.splice(bestContour, 1)[0];
        const pts = [...outline.pts.slice(bestPoint), ...outline.pts.slice(0, bestPoint)];
        pts.push(pts[0]);
        beams.push({ kind: "cut", stroke: { pts, times: beamTimes(pts, "cut") }, frees });
        cursor = pts[0];
      }
    }
  }

  if (sheet.signature.length > 1) {
    const pts = sheet.signature;
    beams.push({ kind: "score", stroke: { pts, times: beamTimes(pts, "score") } });
  }

  const start = beams[0]?.stroke.pts[0] ?? park;
  const moves: Move[] = [{ kind: "dwell", t0: 0, dur: HOLD_S, at: start }];
  let time = HOLD_S;
  cursor = start;

  for (const [index, beam] of beams.entries()) {
    const { pts, times } = beam.stroke;
    if (index > 0) {
      const travelDur = TRAVEL_MIN_S + dist(cursor, pts[0]) / TRAVEL_PX_S;
      moves.push({ kind: "travel", t0: time, dur: travelDur, from: cursor, to: pts[0] });
      time += travelDur;
    }
    const pierceDur = PIERCE_S[beam.kind];
    moves.push({ kind: "pierce", t0: time, dur: pierceDur, at: pts[0] });
    time += pierceDur;

    const beamDur = times[times.length - 1];
    moves.push({ ...beam, t0: time, dur: beamDur });
    time += beamDur;
    cursor = pts[pts.length - 1];
  }

  moves.push({ kind: "dwell", t0: time, dur: SETTLE_S, at: cursor });
  time += SETTLE_S;
  moves.push({ kind: "travel", t0: time, dur: OUTRO_S, from: cursor, to: park });
  return { moves, duration: time + OUTRO_S, start };
}

export function poseAt(path: Toolpath, time: number): Pose {
  const move = path.moves.find((m) => time < m.t0 + m.dur) ?? path.moves[path.moves.length - 1];
  const localTime = clamp(time - move.t0, 0, move.dur);
  switch (move.kind) {
    case "dwell":
      return { at: move.at, firing: false };
    case "travel":
      return { at: lerp(move.from, move.to, easeInOut(localTime / move.dur)), firing: false };
    case "pierce":
      return { at: move.at, firing: true, pierce: 1 - localTime / move.dur };
    case "cut":
    case "score":
      return { at: pointAt(move.stroke, localTime).point, firing: true, pierce: 0 };
    default: {
      const unhandled: never = move;
      return unhandled;
    }
  }
}

/** Returns the recently burned sub-strokes still glowing within `[time - windowSeconds, time]`. */
export function activeTrails(path: Toolpath, time: number, windowSeconds: number): ActiveTrail[] {
  const trails: ActiveTrail[] = [];
  for (const move of path.moves) {
    if (move.kind !== "cut" && move.kind !== "score") continue;
    if (time < move.t0 || time - windowSeconds > move.t0 + move.dur) continue;
    const from = Math.max(0, time - move.t0 - windowSeconds);
    const to = Math.min(time - move.t0, move.dur);
    if (to <= from) continue;
    trails.push({ stroke: sweep(move.stroke, from, to), moveStartTime: move.t0 });
  }
  return trails;
}

/** The part of `stroke` the beam covers between two times, with interpolated ends. */
export function sweep(stroke: Stroke, from: number, to: number): Stroke {
  const start = pointAt(stroke, from);
  const end = pointAt(stroke, to);
  const pts = [start.point];
  const times = [from];
  for (let i = start.index + 1; i <= end.index; i++) {
    pts.push(stroke.pts[i]);
    times.push(stroke.times[i]);
  }
  pts.push(end.point);
  times.push(to);
  return { pts, times };
}

/** The point reached at `time`, and the index of the sample just before it. */
function pointAt({ pts, times }: Stroke, time: number): { point: Pt; index: number } {
  const clamped = clamp(time, 0, times[times.length - 1]);
  let lo = 0;
  let hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= clamped) lo = mid;
    else hi = mid;
  }
  const span = times[hi] - times[lo] || 1;
  return {
    point: lerp(pts[lo], pts[hi], clamp((clamped - times[lo]) / span, 0, 1)),
    index: lo,
  };
}

/** Time to reach each point, easing the feed down into corners like a real motion controller. */
function beamTimes(pts: readonly Pt[], kind: BeamKind): number[] {
  const closed = kind === "cut";
  const feed = FEED_PX_S[kind];
  const slowdown = CORNER_SLOWDOWN[kind];
  const uniqueCount = closed ? pts.length - 1 : pts.length;
  const wrap = (i: number) => ((i % uniqueCount) + uniqueCount) % uniqueCount;
  const sample = (i: number) => (closed ? pts[wrap(i)] : pts[clamp(i, 0, uniqueCount - 1)]);

  const cornerFactors: number[] = [];
  for (let i = 0; i < uniqueCount; i++) {
    const prev = sample(i - CORNER_LOOKAHEAD);
    const curr = sample(i);
    const next = sample(i + CORNER_LOOKAHEAD);
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    const angle = mag > 0 ? Math.acos(clamp((v1x * v2x + v1y * v2y) / mag, -1, 1)) : 0;
    cornerFactors.push(1 - slowdown * smoothstep(0.2, 1.7, angle));
  }

  const times = [0];
  for (let i = 1; i < pts.length; i++) {
    let sum = 0;
    let count = 0;
    if (closed) {
      for (let j = i - SMOOTHING_RADIUS; j <= i + SMOOTHING_RADIUS; j++) {
        sum += cornerFactors[wrap(j)];
        count++;
      }
    } else {
      const lo = Math.max(0, i - SMOOTHING_RADIUS);
      const hi = Math.min(uniqueCount - 1, i + SMOOTHING_RADIUS);
      for (let j = lo; j <= hi; j++) {
        sum += cornerFactors[j];
        count++;
      }
    }
    times.push(times[i - 1] + dist(pts[i - 1], pts[i]) / (feed * (sum / count)));
  }
  return times;
}
