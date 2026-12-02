/**
 * The job, as pure data: a timeline of machine moves, planned once per layout and read
 * every frame. Nothing here changes during playback.
 */
import { clamp, dist, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import type { Piece, Sheet } from "./sheet";

/** A path the beam follows, with the time (from the move's start) each point is reached. */
export interface Stroke {
  pts: Pt[];
  times: number[];
}

export type Move =
  | { kind: "travel"; t0: number; dur: number; from: Pt; to: Pt }
  | { kind: "pierce"; t0: number; dur: number; at: Pt }
  /** A through-cut. A letter body's outline frees its piece; a counter frees nothing. */
  | { kind: "cut"; t0: number; dur: number; stroke: Stroke; frees: Piece | null }
  /** Line work (the signature): a finer cut that never frees anything. */
  | { kind: "score"; t0: number; dur: number; stroke: Stroke };

export type BeamMove = Extract<Move, { kind: "cut" | "score" }>;

export interface Toolpath {
  moves: Move[];
  duration: number;
  /** The first cut point, where the head waits before firing and returns to on replay. */
  start: Pt;
}

/** Where the head is and what the beam is doing at time `t`. */
export interface Pose {
  at: Pt;
  beam: boolean;
  /** 1 → 0 through a pierce dwell, else 0. */
  pierce: number;
}

const FEED = 820; // px/s cutting speed on straights
const SIG_FEED = 1500; // px/s: the signature is quick line work
const TRAVEL_SPEED = 1700; // px/s for rapid moves between cuts
const TRAVEL_MIN = 0.14;
const PIERCE = 0.07; // dwell before each cut
const SIG_PIERCE = 0.03;
const HOLD = 0.35; // pause before the first pierce
const SETTLE = 0.45; // pause after the last cut, before heading to rest
const OUTRO = 0.8; // the trip back to rest

/**
 * Plan the job: each glyph's counters, then its bodies, each group nearest-first from where
 * the head is; then the signature in one stroke; then a beat, and back to rest.
 */
export function planToolpath(sheet: Sheet): Toolpath {
  const beams: ({ kind: "cut"; stroke: Stroke; frees: Piece | null } | { kind: "score"; stroke: Stroke })[] =
    [];
  let pos: Pt = { x: 0, y: 0 };
  for (const glyph of sheet.glyphs) {
    const groups = [
      glyph.holes.map((outline) => ({ outline, frees: null })),
      glyph.pieces.map((p) => ({ outline: p.outline, frees: p })),
    ];
    for (const left of groups) {
      while (left.length) {
        let best = 0,
          bestI = 0,
          bestD = Infinity;
        left.forEach(({ outline }, ci) => {
          for (let i = 0; i < outline.pts.length; i += 3) {
            const d = dist(pos, outline.pts[i]);
            if (d < bestD) ((bestD = d), (best = ci), (bestI = i));
          }
        });
        const { outline, frees } = left.splice(best, 1)[0];
        const pts = [...outline.pts.slice(bestI), ...outline.pts.slice(0, bestI)];
        pts.push(pts[0]);
        beams.push({ kind: "cut", stroke: { pts, times: cutTimes(pts, true, FEED) }, frees });
        pos = pts[0];
      }
    }
  }
  if (sheet.signature.length > 1) {
    const pts = sheet.signature;
    beams.push({ kind: "score", stroke: { pts, times: cutTimes(pts, false, SIG_FEED, 0.45) } });
  }

  const start = beams[0]?.stroke.pts[0] ?? sheet.park;
  const moves: Move[] = [{ kind: "travel", t0: 0, dur: HOLD, from: start, to: start }];
  let t = HOLD;
  pos = start;
  beams.forEach((beam, i) => {
    const { pts, times } = beam.stroke;
    if (i > 0) {
      const dur = TRAVEL_MIN + dist(pos, pts[0]) / TRAVEL_SPEED;
      moves.push({ kind: "travel", t0: t, dur, from: pos, to: pts[0] });
      t += dur;
    }
    const pierce = beam.kind === "score" ? SIG_PIERCE : PIERCE;
    moves.push({ kind: "pierce", t0: t, dur: pierce, at: pts[0] });
    t += pierce;
    const dur = times[times.length - 1];
    moves.push({ ...beam, t0: t, dur });
    t += dur;
    pos = pts[pts.length - 1];
  });
  moves.push({ kind: "travel", t0: t, dur: SETTLE, from: pos, to: pos });
  t += SETTLE;
  moves.push({ kind: "travel", t0: t, dur: OUTRO, from: pos, to: sheet.park });
  return { moves, duration: t + OUTRO, start };
}

export function poseAt(path: Toolpath, t: number): Pose {
  const m = path.moves.find((m) => t < m.t0 + m.dur) ?? path.moves[path.moves.length - 1];
  const lt = clamp(t - m.t0, 0, m.dur);
  switch (m.kind) {
    case "travel":
      return { at: lerp(m.from, m.to, easeInOut(lt / m.dur)), beam: false, pierce: 0 };
    case "pierce":
      return { at: m.at, beam: true, pierce: 1 - lt / m.dur };
    default:
      return { at: pointAt(m.stroke, lt).p, beam: true, pierce: 0 };
  }
}

/**
 * The track the beam covered on `stroke` between two times: the interpolated end points with
 * every sampled point in between, and the time each was reached.
 */
export function sweep(stroke: Stroke, from: number, to: number): Stroke {
  const a = pointAt(stroke, from),
    b = pointAt(stroke, to);
  const pts = [a.p],
    times = [from];
  for (let i = a.i + 1; i <= b.i; i++) (pts.push(stroke.pts[i]), times.push(stroke.times[i]));
  pts.push(b.p);
  times.push(to);
  return { pts, times };
}

/** The point reached at time `t`, and the index of the sample just before it. */
function pointAt({ pts, times }: Stroke, t: number): { p: Pt; i: number } {
  t = clamp(t, 0, times[times.length - 1]);
  let lo = 0,
    hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = times[hi] - times[lo] || 1;
  return { p: lerp(pts[lo], pts[hi], clamp((t - times[lo]) / span, 0, 1)), i: lo };
}

/**
 * Time to reach each point at `feed` px/s, slowing into corners like a real motion
 * controller. The slowdown is eased over a window so the head never jumps between speeds.
 * `closed` paths wrap around when measuring the corner angle.
 */
function cutTimes(pts: Pt[], closed: boolean, feed: number, slowdown = 0.72) {
  const n = closed ? pts.length - 1 : pts.length;
  const at = (i: number) => (closed ? pts[((i % n) + n) % n] : pts[clamp(i, 0, n - 1)]);
  const f: number[] = [1];
  for (let i = 1; i < pts.length; i++) {
    const a = at(i - 3),
      b = at(i),
      c = at(i + 3);
    const v1x = b.x - a.x,
      v1y = b.y - a.y,
      v2x = c.x - b.x,
      v2y = c.y - b.y;
    const ang = Math.acos(
      clamp((v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1), -1, 1),
    );
    f.push(1 - slowdown * smoothstep(0.2, 1.7, ang));
  }
  const R = 6;
  const times = [0];
  for (let i = 1; i < pts.length; i++) {
    let sum = 0,
      cnt = 0;
    for (let j = Math.max(0, i - R); j <= Math.min(pts.length - 1, i + R); j++) {
      sum += f[j];
      cnt++;
    }
    times.push(times[i - 1] + dist(pts[i - 1], pts[i]) / (feed * (sum / cnt)));
  }
  return times;
}
