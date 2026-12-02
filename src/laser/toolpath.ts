import { clamp, dist, easeInOut, lerp, smoothstep, type Point } from "./geometry";
import type { Outline, Piece, Sheet } from "./sheet";

export type BurnKind = "cut" | "score";

export interface GlowPoint extends Point {
  heat: number;
}

export type HeadPose = { at: Point; firing: false } | { at: Point; firing: true; pierce: number };

export interface ToolpathStep {
  pose: HeadPose;
  burned: { kind: BurnKind; points: Point[] }[];
  freed: Piece[];
  trails: GlowPoint[][];
}

export interface Toolpath {
  readonly start: Point;
  readonly duration: number;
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
  | { kind: "burn"; burn: BurnKind; duration: number; segments: Segment[]; frees?: Piece };

const MOTION = {
  feed: { cut: 820, score: 1500 } as Record<BurnKind, number>,
  cornerSlowdown: { cut: 0.72, score: 0.45 } as Record<BurnKind, number>,
  pierce: { cut: 0.07, score: 0.03 } as Record<BurnKind, number>,
  travelSpeed: 1700,
  travelMin: 0.14,
  hold: 0.35,
  settle: 0.2,
  outro: 0.8,
};

export function planToolpath(sheet: Sheet, park: Point): Toolpath {
  const strokes: { burn: BurnKind; points: Point[]; frees?: Piece }[] = [];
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
        strokes.push({ burn: "cut", points, frees });
        cursor = points[0];
      }
    }
  }

  for (const points of sheet.scores) {
    if (points.length > 1) {
      strokes.push({ burn: "score", points });
    }
  }

  const start = strokes[0]?.points[0] ?? park;
  const moves: Move[] = [{ kind: "dwell", duration: MOTION.hold }];
  let totalDuration = MOTION.hold;
  cursor = start;

  for (const [index, stroke] of strokes.entries()) {
    const entry = stroke.points[0];
    if (index > 0) {
      const travelDur = MOTION.travelMin + dist(cursor, entry) / MOTION.travelSpeed;
      moves.push({ kind: "travel", duration: travelDur, to: entry });
      totalDuration += travelDur;
    }

    const pierceDur = MOTION.pierce[stroke.burn];
    moves.push({ kind: "pierce", duration: pierceDur });
    totalDuration += pierceDur;

    const speedScale = stroke.burn === "score" ? sheet.scoreSpeed : 1;
    const { segments, duration: burnDur } = buildSegments(stroke.points, stroke.burn, speedScale);
    moves.push({ kind: "burn", burn: stroke.burn, duration: burnDur, segments, frees: stroke.frees });
    totalDuration += burnDur;
    cursor = stroke.points[stroke.points.length - 1];
  }

  moves.push({ kind: "dwell", duration: MOTION.settle });
  moves.push({ kind: "travel", duration: MOTION.outro, to: park });
  totalDuration += MOTION.settle + MOTION.outro;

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
        case "burn":
          pose = { at: pointAlong(pos, move.segments, localTime), firing: true, pierce: 0 };
          break;
      }
    }

    if (move.kind === "burn") {
      const burnFrom = clamp(prevTime - start, 0, move.duration);
      const burnTo = clamp(time - start, 0, move.duration);
      if (burnTo > burnFrom) {
        burned.push({ kind: move.burn, points: sliceSegments(pos, move.segments, burnFrom, burnTo) });
      }
      if (move.frees && prevTime < end && end <= time) {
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

function buildSegments(
  points: readonly Point[],
  kind: BurnKind,
  speedScale = 1,
): { segments: Segment[]; duration: number } {
  const closed = kind === "cut";
  const feed = MOTION.feed[kind] * speedScale;
  const slowdown = MOTION.cornerSlowdown[kind];
  const uniqueCount = closed ? points.length - 1 : points.length;
  const wrap = (i: number) => ((i % uniqueCount) + uniqueCount) % uniqueCount;
  const at = (i: number) => (closed ? points[wrap(i)] : points[clamp(i, 0, uniqueCount - 1)]);

  const cornerFactors: number[] = [];
  for (let i = 0; i < uniqueCount; i++) {
    const prev = at(i - 3);
    const curr = at(i);
    const next = at(i + 3);
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const mag = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    const angle = mag > 0 ? Math.acos(clamp((v1x * v2x + v1y * v2y) / mag, -1, 1)) : 0;
    cornerFactors.push(1 - slowdown * smoothstep(0.2, 1.7, angle));
  }

  const radius = 6;
  const segments: Segment[] = [];
  let duration = 0;
  for (let i = 1; i < points.length; i++) {
    let sum = 0;
    let count = 0;
    const lo = closed ? i - radius : Math.max(0, i - radius);
    const hi = closed ? i + radius : Math.min(uniqueCount - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      sum += cornerFactors[closed ? wrap(j) : j];
      count++;
    }
    const segDur = dist(points[i - 1], points[i]) / (feed * (sum / count));
    segments.push({ to: points[i], duration: segDur });
    duration += segDur;
  }
  return { segments, duration };
}
