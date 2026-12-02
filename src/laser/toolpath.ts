import { clamp, dist, easeInOut, lerp, smoothstep, type Point } from "./geometry";
import type { Outline, Piece, Sheet } from "./sheet";

export type BurnKind = "cut" | "score";

export interface GlowPoint extends Point {
  /** Normalized heat in `[0, 1]` (1 = freshly burned, 0 = cooled). */
  heat: number;
}

/** `pierce` falls from 1 to 0 through a pierce, and is 0 while cutting. */
export type HeadPose = { at: Point; firing: false } | { at: Point; firing: true; pierce: number };

export interface ToolpathStep {
  pose: HeadPose;
  burned: { kind: BurnKind; points: Point[] }[];
  freed: Piece[];
  trails: GlowPoint[][];
}

export interface Toolpath {
  /** Where the head waits before the first cut, and returns to on replay. */
  readonly start: Point;
  readonly duration: number;
  /** Evaluates one frame interval `[prevTime, time]` in a single pass over the toolpath. */
  step(prevTime: number, time: number, trailWindow: number): ToolpathStep;
}

interface Segment {
  to: Point;
  duration: number;
}

type Move =
  | { kind: "dwell"; duration: number }
  | { kind: "travel"; duration: number; to: Point }
  | { kind: "pierce"; duration: number }
  | { kind: "cut"; duration: number; segments: Segment[]; frees?: Piece }
  | { kind: "score"; duration: number; segments: Segment[] };

const FEED_PX_S: Record<BurnKind, number> = { cut: 820, score: 1500 };
const CORNER_SLOWDOWN: Record<BurnKind, number> = { cut: 0.72, score: 0.45 };
const PIERCE_S: Record<BurnKind, number> = { cut: 0.07, score: 0.03 };
const TRAVEL_PX_S = 1700;
const TRAVEL_MIN_S = 0.14;
const HOLD_S = 0.35;
const SETTLE_S = 0.2;
const OUTRO_S = 0.8;
const CORNER_LOOKAHEAD = 3;
const SMOOTHING_RADIUS = 6;

/** Plans each glyph's counters, then its bodies, nearest first. Then the signature, and back to `park`. */
export function planToolpath(sheet: Sheet, park: Point): Toolpath {
  const strokes: ({ kind: "cut"; points: Point[]; frees?: Piece } | { kind: "score"; points: Point[] })[] =
    [];
  let cursor: Point = { x: 0, y: 0 };

  for (const glyph of sheet.glyphs) {
    const groups: { outline: Outline; frees?: Piece }[][] = [
      glyph.holes.map((outline) => ({ outline })),
      glyph.pieces.map((piece) => ({ outline: piece.outline, frees: piece })),
    ];

    for (const remaining of groups) {
      while (remaining.length) {
        const { contourIndex, pointIndex } = findNearestStart(cursor, remaining);
        const { outline, frees } = remaining.splice(contourIndex, 1)[0];
        const points = [...outline.points.slice(pointIndex), ...outline.points.slice(0, pointIndex)];
        points.push(points[0]);
        strokes.push({ kind: "cut", points, frees });
        cursor = points[0];
      }
    }
  }

  if (sheet.signature.length > 1) {
    strokes.push({ kind: "score", points: sheet.signature });
  }

  const start = strokes[0]?.points[0] ?? park;
  const moves: Move[] = [{ kind: "dwell", duration: HOLD_S }];
  let totalDuration = HOLD_S;
  cursor = start;

  for (const [index, stroke] of strokes.entries()) {
    const entry = stroke.points[0];
    if (index > 0) {
      const travelDur = TRAVEL_MIN_S + dist(cursor, entry) / TRAVEL_PX_S;
      moves.push({ kind: "travel", duration: travelDur, to: entry });
      totalDuration += travelDur;
    }

    const pierceDur = PIERCE_S[stroke.kind];
    moves.push({ kind: "pierce", duration: pierceDur });
    totalDuration += pierceDur;

    const { segments, duration: burnDur } = buildSegments(stroke.points, stroke.kind);
    if (stroke.kind === "cut") {
      moves.push({ kind: "cut", duration: burnDur, segments, frees: stroke.frees });
    } else {
      moves.push({ kind: "score", duration: burnDur, segments });
    }
    totalDuration += burnDur;
    cursor = stroke.points[stroke.points.length - 1];
  }

  moves.push({ kind: "dwell", duration: SETTLE_S });
  moves.push({ kind: "travel", duration: OUTRO_S, to: park });
  totalDuration += SETTLE_S + OUTRO_S;

  return {
    start,
    duration: totalDuration,
    step: (prevTime, time, trailWindow) => evaluateMoves(moves, start, prevTime, time, trailWindow),
  };
}

function evaluateMoves(
  moves: readonly Move[],
  initialPos: Point,
  prevTime: number,
  time: number,
  trailWindow: number,
): ToolpathStep {
  const burned: { kind: BurnKind; points: Point[] }[] = [];
  const freed: Piece[] = [];
  const trails: GlowPoint[][] = [];
  let pose: HeadPose | null = null;

  let elapsed = 0;
  let pos = initialPos;

  for (const move of moves) {
    const start = elapsed;
    const end = elapsed + move.duration;

    if (!pose && time < end) {
      const localTime = clamp(time - start, 0, move.duration);
      const progress = move.duration > 0 ? localTime / move.duration : 1;
      switch (move.kind) {
        case "dwell":
          pose = { at: pos, firing: false };
          break;
        case "travel":
          pose = { at: lerp(pos, move.to, easeInOut(progress)), firing: false };
          break;
        case "pierce":
          pose = { at: pos, firing: true, pierce: 1 - progress };
          break;
        case "cut":
        case "score":
          pose = { at: pointAlong(pos, move.segments, localTime), firing: true, pierce: 0 };
          break;
      }
    }

    if (move.kind === "cut" || move.kind === "score") {
      const burnFrom = clamp(prevTime - start, 0, move.duration);
      const burnTo = clamp(time - start, 0, move.duration);
      if (burnTo > burnFrom) {
        burned.push({ kind: move.kind, points: sliceSegments(pos, move.segments, burnFrom, burnTo) });
      }
      if (move.kind === "cut" && move.frees && prevTime < end && end <= time) {
        freed.push(move.frees);
      }
      if (time >= start && time - trailWindow <= end) {
        const localNow = time - start;
        const trailFrom = Math.max(0, localNow - trailWindow);
        const trailTo = Math.min(localNow, move.duration);
        if (trailTo > trailFrom) {
          trails.push(
            sliceSegments(pos, move.segments, trailFrom, trailTo).map((p) => ({
              x: p.x,
              y: p.y,
              heat: 1 - clamp((localNow - p.elapsed) / trailWindow, 0, 1),
            })),
          );
        }
      }
      pos = move.segments[move.segments.length - 1]?.to ?? pos;
    } else if (move.kind === "travel") {
      pos = move.to;
    }

    elapsed = end;
  }

  return { pose: pose ?? { at: pos, firing: false }, burned, freed, trails };
}

function findNearestStart(
  cursor: Point,
  candidates: readonly { outline: Outline }[],
): { contourIndex: number; pointIndex: number } {
  let contourIndex = 0;
  let pointIndex = 0;
  let bestDist = Infinity;
  for (let ci = 0; ci < candidates.length; ci++) {
    const { points } = candidates[ci].outline;
    for (let i = 0; i < points.length; i += 3) {
      const d = dist(cursor, points[i]);
      if (d < bestDist) {
        bestDist = d;
        contourIndex = ci;
        pointIndex = i;
      }
    }
  }
  return { contourIndex, pointIndex };
}

function pointAlong(start: Point, segments: readonly Segment[], time: number): Point {
  let pos = start;
  let remaining = Math.max(0, time);
  for (const seg of segments) {
    if (remaining <= seg.duration) {
      return lerp(pos, seg.to, seg.duration > 0 ? remaining / seg.duration : 1);
    }
    remaining -= seg.duration;
    pos = seg.to;
  }
  return pos;
}

/** Extracts the polyline covered between move-local times `[from, to]`, with interpolated ends. */
function sliceSegments(
  start: Point,
  segments: readonly Segment[],
  from: number,
  to: number,
): { x: number; y: number; elapsed: number }[] {
  const out: { x: number; y: number; elapsed: number }[] = [];
  let pos = start;
  let elapsed = 0;

  for (const seg of segments) {
    const segEnd = elapsed + seg.duration;
    if (segEnd > from && elapsed < to) {
      if (!out.length) {
        const u = seg.duration > 0 ? clamp((from - elapsed) / seg.duration, 0, 1) : 0;
        out.push({ ...lerp(pos, seg.to, u), elapsed: from });
      }
      if (segEnd <= to) {
        out.push({ x: seg.to.x, y: seg.to.y, elapsed: segEnd });
      } else {
        const u = seg.duration > 0 ? clamp((to - elapsed) / seg.duration, 0, 1) : 1;
        out.push({ ...lerp(pos, seg.to, u), elapsed: to });
        break;
      }
    }
    elapsed = segEnd;
    pos = seg.to;
  }
  return out;
}

/** Builds per-segment durations (`distance / speed`), easing feed rate down into corners. */
function buildSegments(points: readonly Point[], kind: BurnKind): { segments: Segment[]; duration: number } {
  const closed = kind === "cut";
  const feed = FEED_PX_S[kind];
  const slowdown = CORNER_SLOWDOWN[kind];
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

  const segments: Segment[] = [];
  let duration = 0;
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
    const segDur = dist(points[i - 1], points[i]) / (feed * (sum / count));
    segments.push({ to: points[i], duration: segDur });
    duration += segDur;
  }
  return { segments, duration };
}
