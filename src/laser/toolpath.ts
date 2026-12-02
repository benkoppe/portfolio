import { clamp, dist, easeInOut, lerp, smoothstep, type Point } from "./geometry";
import type { Piece, Sheet } from "./sheet";

/** A point along a beam path with the absolute toolpath time (in seconds) it is reached. */
export interface TimedPoint extends Point {
  t: number;
}

export type BeamMode = "cut" | "score";

export type Move =
  | { kind: "dwell"; start: number; end: number; at: Point }
  | { kind: "travel"; start: number; end: number; from: Point; to: Point }
  | { kind: "pierce"; start: number; end: number; at: Point }
  | {
      kind: "beam";
      mode: BeamMode;
      start: number;
      end: number;
      points: TimedPoint[];
      frees: Piece | null;
    };

export interface Toolpath {
  moves: Move[];
  duration: number;
  /** Where the head waits before the first cut, and returns to on replay. */
  start: Point;
}

/** `pierce` falls from 1 to 0 through a pierce, and is 0 while cutting. */
export type HeadPose = { at: Point; firing: false } | { at: Point; firing: true; pierce: number };

const FEED_PX_S: Record<BeamMode, number> = { cut: 820, score: 1500 };
const CORNER_SLOWDOWN: Record<BeamMode, number> = { cut: 0.72, score: 0.45 };
const PIERCE_S: Record<BeamMode, number> = { cut: 0.07, score: 0.03 };
const TRAVEL_PX_S = 1700;
const TRAVEL_MIN_S = 0.14;
const HOLD_S = 0.35;
const SETTLE_S = 0.2;
const OUTRO_S = 0.8;
const CORNER_LOOKAHEAD = 3;
const SMOOTHING_RADIUS = 6;

/** Plans each glyph's counters, then its bodies, nearest first. Then the signature, and back to `park`. */
export function planToolpath(sheet: Sheet, park: Point): Toolpath {
  const planned: { mode: BeamMode; points: Point[]; frees: Piece | null }[] = [];
  let cursor: Point = { x: 0, y: 0 };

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
          const { points } = remaining[ci].outline;
          for (let i = 0; i < points.length; i += 3) {
            const d = dist(cursor, points[i]);
            if (d < bestDist) {
              bestDist = d;
              bestContour = ci;
              bestPoint = i;
            }
          }
        }
        const { outline, frees } = remaining.splice(bestContour, 1)[0];
        const points = [...outline.points.slice(bestPoint), ...outline.points.slice(0, bestPoint)];
        points.push(points[0]);
        planned.push({ mode: "cut", points, frees });
        cursor = points[0];
      }
    }
  }

  if (sheet.signature.length > 1) {
    planned.push({ mode: "score", points: sheet.signature, frees: null });
  }

  const start = planned[0]?.points[0] ?? park;
  const moves: Move[] = [{ kind: "dwell", start: 0, end: HOLD_S, at: start }];
  let time = HOLD_S;
  cursor = start;

  for (const [index, step] of planned.entries()) {
    const first = step.points[0];
    if (index > 0) {
      const travelDur = TRAVEL_MIN_S + dist(cursor, first) / TRAVEL_PX_S;
      moves.push({ kind: "travel", start: time, end: time + travelDur, from: cursor, to: first });
      time += travelDur;
    }

    const pierceDur = PIERCE_S[step.mode];
    moves.push({ kind: "pierce", start: time, end: time + pierceDur, at: first });
    time += pierceDur;

    const timedPoints = scheduleBeamPoints(step.points, step.mode, time);
    const end = timedPoints[timedPoints.length - 1].t;
    moves.push({ kind: "beam", mode: step.mode, start: time, end, points: timedPoints, frees: step.frees });
    time = end;
    cursor = step.points[step.points.length - 1];
  }

  moves.push({ kind: "dwell", start: time, end: time + SETTLE_S, at: cursor });
  time += SETTLE_S;
  moves.push({ kind: "travel", start: time, end: time + OUTRO_S, from: cursor, to: park });
  return { moves, duration: time + OUTRO_S, start };
}

export function poseAt(path: Toolpath, time: number): HeadPose {
  const move = path.moves.find((m) => time < m.end) ?? path.moves[path.moves.length - 1];
  const duration = move.end - move.start || 1;
  const progress = clamp((time - move.start) / duration, 0, 1);

  switch (move.kind) {
    case "dwell":
      return { at: move.at, firing: false };
    case "travel":
      return { at: lerp(move.from, move.to, easeInOut(progress)), firing: false };
    case "pierce":
      return { at: move.at, firing: true, pierce: 1 - progress };
    case "beam":
      return { at: sampleAt(move.points, time).point, firing: true, pierce: 0 };
    default: {
      const unhandled: never = move;
      return unhandled;
    }
  }
}

/** Returns the recently burned sub-paths still glowing within `[time - windowSeconds, time]`. */
export function activeTrails(path: Toolpath, time: number, windowSeconds: number): TimedPoint[][] {
  const trails: TimedPoint[][] = [];
  for (const move of path.moves) {
    if (move.kind !== "beam") continue;
    if (time < move.start || time - windowSeconds > move.end) continue;
    const from = Math.max(move.start, time - windowSeconds);
    const to = Math.min(time, move.end);
    if (to <= from) continue;
    trails.push(sweep(move.points, from, to));
  }
  return trails;
}

/** Extracts the slice of a timed path covered between `[from, to]`, with interpolated ends. */
export function sweep(points: readonly TimedPoint[], from: number, to: number): TimedPoint[] {
  const start = sampleAt(points, from);
  const end = sampleAt(points, to);
  const slice: TimedPoint[] = [{ ...start.point, t: from }];
  for (let i = start.index + 1; i <= end.index; i++) {
    slice.push(points[i]);
  }
  slice.push({ ...end.point, t: to });
  return slice;
}

/** Returns the interpolated point at `time` and the index of the sample just before it. */
function sampleAt(points: readonly TimedPoint[], time: number): { point: Point; index: number } {
  const clamped = clamp(time, points[0].t, points[points.length - 1].t);
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= clamped) lo = mid;
    else hi = mid;
  }
  const span = points[hi].t - points[lo].t || 1;
  return {
    point: lerp(points[lo], points[hi], clamp((clamped - points[lo].t) / span, 0, 1)),
    index: lo,
  };
}

/** Assigns absolute timestamps to each point, easing feed rate down into corners. */
function scheduleBeamPoints(points: readonly Point[], mode: BeamMode, startTime: number): TimedPoint[] {
  const closed = mode === "cut";
  const feed = FEED_PX_S[mode];
  const slowdown = CORNER_SLOWDOWN[mode];
  const uniqueCount = closed ? points.length - 1 : points.length;
  const wrap = (i: number) => ((i % uniqueCount) + uniqueCount) % uniqueCount;
  const at = (i: number) => (closed ? points[wrap(i)] : points[clamp(i, 0, uniqueCount - 1)]);

  const cornerFactors: number[] = [];
  for (let i = 0; i < uniqueCount; i++) {
    const prev = at(i - CORNER_LOOKAHEAD);
    const curr = at(i);
    const next = at(i + CORNER_LOOKAHEAD);
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    const angle = mag > 0 ? Math.acos(clamp((v1x * v2x + v1y * v2y) / mag, -1, 1)) : 0;
    cornerFactors.push(1 - slowdown * smoothstep(0.2, 1.7, angle));
  }

  const timed: TimedPoint[] = [{ x: points[0].x, y: points[0].y, t: startTime }];
  for (let i = 1; i < points.length; i++) {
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
    const prevTime = timed[i - 1].t;
    const nextTime = prevTime + dist(points[i - 1], points[i]) / (feed * (sum / count));
    timed.push({ x: points[i].x, y: points[i].y, t: nextTime });
  }
  return timed;
}
