/**
 * Top-down laser cutter that cuts a name out of the page.
 *
 * Layers (bottom → top):
 *   under   – the holes: the dark bed below the sheet, with inner shadows. Everywhere
 *             else is transparent, so the page itself (the sheet of wood) shows.
 *   scorch  – faint brown burn halo along cuts (CSS blur + opacity)
 *   kerf    – the thin cut line
 *   fx      – laser glow, trail, sparks, smoke, gantry + head
 *
 * Cut-out letters are handed to a small physics sim (physics.ts) that drops them
 * to the bottom of the viewport, where they can be dragged and thrown.
 */

import { createPhysics, HOME_FLIGHT, type Physics } from "./physics";

export interface LaserData {
  /** Layout box in font units (1000 = 1em). */
  w: number;
  h: number;
  /** One entry per glyph, each a list of closed contours as SVG path data. */
  glyphs: string[][];
  /** The signature: one continuous open stroke, flat [x0, y0, x1, y1, ...], same units. */
  sig: number[];
}

interface Pt {
  x: number;
  y: number;
}

interface Contour {
  glyph: number;
  pts: Pt[];
  path: Path2D;
  depth: number;
}

interface Piece {
  outer: Contour;
  holes: Contour[];
  path: Path2D;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  dropAt: number;
  dropped: boolean;
}

type Seg =
  | { kind: "travel"; t0: number; dur: number; a: Pt; b: Pt; ease: (x: number) => number }
  | { kind: "dwell"; t0: number; dur: number; p: Pt }
  | {
      kind: "cut";
      t0: number;
      dur: number;
      pts: Pt[];
      times: number[];
      drawnTo: number;
      /** Line work (the signature): a slightly wider kerf, nothing falls out. */
      line?: boolean;
    };

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
  kind: "spark" | "smoke";
  r: number;
}

// ── Tuning ────────────────────────────────────────────────────────────────
const FEED = 820; // px/s cutting speed on straights (slows into corners)
const TRAVEL_SPEED = 1700; // px/s for rapid moves between contours
const TRAVEL_MIN = 0.14;
const PIERCE = 0.07; // dwell before each cut
const HOLD = 0.35; // pause at rest before starting
const OUTRO = 0.8;
const TRAIL = 0.16; // seconds of glowing trail behind the beam
const RESET = 0.9; // replay: letters fly back into their holes while the head returns to the start
const SCORCH_OPACITY = 0.24; // matches .laser-scorch in LaserName.astro
const RAIL_W = 22; // aluminium extrusion width
const FX_BLEED = 160; // px the machine layer extends below the header (room for shadows)
// Carriage plate around the head; a little taller than wide to fit the maker's mark below it.
const CARRIAGE_W = 54;
const CARRIAGE_H = 48;
const SIG_FEED = 1500; // px/s: the signature is quick line work
const SIG_PIERCE = 0.03;
const SAMPLE_PX = 1.5; // contour sampling resolution in CSS px
const DPR_CAP = 2;

const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);

function pointInPoly(p: Pt, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function cssVar(el: Element, name: string, fallback: string) {
  return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
}

export function initLaser(root: HTMLElement) {
  const json = root.querySelector<HTMLScriptElement>("[data-laser-json]");
  const slot = root.querySelector<HTMLElement>("[data-laser-slot]");
  if (!json || !slot) return;
  const data: LaserData = JSON.parse(json.textContent || "{}");

  const make = (cls: string) => {
    const c = document.createElement("canvas");
    c.className = `laser-layer laser-${cls}`;
    c.setAttribute("aria-hidden", "true");
    root.prepend(c);
    return c;
  };
  // prepend in reverse so DOM order is bottom → top
  const fxC = make("fx");
  const kerfC = make("kerf");
  const scorchC = make("scorch");
  const underC = make("under");
  const canvases = [underC, scorchC, kerfC, fxC];
  const [under, scorch, kerf, fx] = canvases.map((c) => c.getContext("2d")!);

  const colors = {
    wood: cssVar(root, "--wood", "#f0e5d1"),
    under: cssVar(root, "--under", "#1f1c19"),
  };
  // Cut edges in wood come out charred.
  const physics: Physics = createPhysics({ fill: colors.wood, edge: "rgba(52,30,14,0.85)" });
  let physStep = 6; // collision-circle spacing, scales with the name's size

  const params = new URLSearchParams(location.search);
  const slow = Number(params.get("slow")) || 1;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Hidden SVG used to sample glyph outlines.
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
  document.body.appendChild(svg);
  const sampler = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.appendChild(sampler);

  let W = 0,
    H = 0,
    dpr = 1;
  let contours: Contour[] = [];
  let piecesList: Piece[] = [];
  let segs: Seg[] = [];
  let total = 0;
  let parkA: Pt = { x: 0, y: 0 };
  let startA: Pt = { x: 0, y: 0 }; // first cut point, where each run begins
  let headPos: Pt = { x: 0, y: 0 }; // where the machine was last drawn
  let sigs: Pt[][] = []; // signature strokes in header px, evenly resampled
  let particles: Particle[] = [];
  let raf = 0;
  let start = 0;
  let lastT = 0;
  let done = false;

  function layout() {
    const rb = root.getBoundingClientRect();
    const sb = slot!.getBoundingClientRect();
    W = rb.width;
    H = rb.height;
    dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
    for (const c of canvases) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    // The machine's layer bleeds below the header so its soft shadows fade out
    // naturally instead of being chopped off at the header's bottom edge.
    fxC.height = Math.round((H + FX_BLEED) * dpr);
    fxC.style.height = `${H + FX_BLEED}px`;
    for (const ctx of [under, scorch, kerf, fx]) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    physStep = clamp(sb.height / 24, 3.5, 8);

    const s = sb.width / data.w;
    const ox = sb.left - rb.left;
    const oy = sb.top - rb.top;
    const m = new DOMMatrix([s, 0, 0, s, ox, oy]);
    const step = SAMPLE_PX / s;

    contours = [];
    data.glyphs.forEach((g, gi) => {
      for (const d of g) {
        sampler.setAttribute("d", d);
        const len = sampler.getTotalLength();
        const n = Math.max(8, Math.ceil(len / step));
        const pts: Pt[] = [];
        for (let i = 0; i < n; i++) {
          const p = sampler.getPointAtLength((i / n) * len);
          pts.push({ x: p.x * s + ox, y: p.y * s + oy });
        }
        const path = new Path2D();
        path.addPath(new Path2D(d), m);
        contours.push({ glyph: gi, pts, path, depth: 0 });
      }
    });

    // Nesting depth within each glyph: odd = hole (counter), even = outer.
    for (const c of contours) {
      c.depth = contours.filter((o) => o !== c && o.glyph === c.glyph && pointInPoly(c.pts[0], o.pts)).length;
    }

    piecesList = contours
      .filter((c) => c.depth % 2 === 0)
      .map((outer) => {
        const holes = contours.filter(
          (h) => h.glyph === outer.glyph && h.depth === outer.depth + 1 && pointInPoly(h.pts[0], outer.pts),
        );
        const path = new Path2D();
        path.addPath(outer.path);
        holes.forEach((h) => path.addPath(h.path));
        const xs = outer.pts.map((p) => p.x),
          ys = outer.pts.map((p) => p.y);
        return {
          outer,
          holes,
          path,
          bbox: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
          dropAt: Infinity,
          dropped: false,
        };
      });

    // Resting spot: just right of the name and signature, level with the name's middle.
    // If there's no room (narrow screens), it waits above the signature instead.
    const gap = clamp(sb.height * 0.55, 44, 90);
    const right = ox + sb.width + gap;
    parkA =
      right <= W - 40
        ? { x: right, y: oy + sb.height * 0.55 }
        : { x: W - 40, y: Math.max(CARRIAGE_H / 2 + 8, oy - CARRIAGE_H / 2 - 12) };

    // Signature strokes: into header px, resampled evenly for smooth timing.
    sigs = (data.sig?.length ? [data.sig] : []).map((flat) => {
      const raw: Pt[] = [];
      for (let i = 0; i + 1 < flat.length; i += 2) raw.push({ x: flat[i] * s + ox, y: flat[i + 1] * s + oy });
      const out: Pt[] = [raw[0]];
      let carry = 0;
      for (let i = 1; i < raw.length; i++) {
        const a = raw[i - 1],
          b = raw[i],
          len = dist(a, b);
        let d = SAMPLE_PX - carry;
        while (d <= len) {
          out.push({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
          d += SAMPLE_PX;
        }
        carry = len - (d - SAMPLE_PX);
      }
      out.push(raw[raw.length - 1]);
      return out;
    });

    plan();
  }

  /** Build the toolpath: per glyph, holes first (inside-out), nearest-neighbour ordering. */
  function plan() {
    segs = [];
    // Order cuts starting from the top-left of the name.
    let pos: Pt = { x: 0, y: 0 };
    let t = 0;

    // Per-point cut timings at unit feed; scaled to CUT_TIME afterwards.
    const cuts: { seg: Extract<Seg, { kind: "cut" }>; contour: Contour | null }[] = [];

    const glyphCount = data.glyphs.length;
    for (let g = 0; g < glyphCount; g++) {
      const inG = contours.filter((c) => c.glyph === g);
      const groups = [inG.filter((c) => c.depth % 2 === 1), inG.filter((c) => c.depth % 2 === 0)];
      for (const group of groups) {
        const left = [...group];
        while (left.length) {
          let best = 0,
            bestI = 0,
            bestD = Infinity;
          left.forEach((c, ci) => {
            for (let i = 0; i < c.pts.length; i += 3) {
              const d = dist(pos, c.pts[i]);
              if (d < bestD) ((bestD = d), (best = ci), (bestI = i));
            }
          });
          const c = left.splice(best, 1)[0];
          const pts = [...c.pts.slice(bestI), ...c.pts.slice(0, bestI)];
          pts.push(pts[0]);

          const times = cutTimes(pts, true, FEED);
          const seg = { kind: "cut" as const, t0: 0, dur: times[times.length - 1], pts, times, drawnTo: 0 };
          cuts.push({ seg, contour: c });
          pos = pts[0];
        }
      }
    }

    // Then the signature, in writing order: quick line work.
    for (const pts of sigs) {
      if (pts.length < 2) continue;
      const times = cutTimes(pts, false, SIG_FEED, 0.45);
      const seg = {
        kind: "cut" as const,
        t0: 0,
        dur: times[times.length - 1],
        pts,
        times,
        drawnTo: 0,
        line: true,
      };
      cuts.push({ seg, contour: null });
    }

    // The head starts sitting on the first cut point, holds for a beat, then fires.
    startA = cuts[0]?.seg.pts[0] ?? parkA;
    pos = startA;
    segs.push({ kind: "travel", t0: 0, dur: HOLD, a: startA, b: startA, ease: easeInOut });
    t = HOLD;
    for (const { seg, contour } of cuts) {
      const target = seg.pts[0];
      if (target !== pos) {
        const dur = TRAVEL_MIN + dist(pos, target) / TRAVEL_SPEED;
        segs.push({ kind: "travel", t0: t, dur, a: pos, b: target, ease: easeInOut });
        t += dur;
      }
      const pierce = seg.line ? SIG_PIERCE : PIERCE;
      segs.push({ kind: "dwell", t0: t, dur: pierce, p: target });
      t += pierce;
      seg.t0 = t;
      segs.push(seg);
      t += seg.dur;
      const piece = piecesList.find((p) => p.outer === contour);
      if (piece) piece.dropAt = t;
      // Carry on from where the cut ended: outlines close on their start, but open strokes
      // (the signature) finish somewhere else.
      pos = seg.pts[seg.pts.length - 1];
    }
    // Return to rest beside the name.
    segs.push({ kind: "travel", t0: t, dur: OUTRO, a: pos, b: parkA, ease: easeInOut });
    t += OUTRO;
    total = t;
  }

  /**
   * Cumulative time to reach each point at `feed` px/s, slowing into corners like a real
   * motion controller. `closed` paths wrap around when measuring the corner angle.
   */
  function cutTimes(pts: Pt[], closed: boolean, feed: number, slowdown = 0.72) {
    const n = closed ? pts.length - 1 : pts.length;
    const at = (i: number) => (closed ? pts[((i % n) + n) % n] : pts[clamp(i, 0, n - 1)]);
    // Speed factor per point from the local turning angle...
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
      f.push(1 - slowdown * smoothstep(0.2, 1.7, ang)); // slow into corners
    }
    // ...eased over a window, so the head decelerates and accelerates smoothly rather
    // than jumping between speeds.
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

  // ── Drawing helpers ──────────────────────────────────────────────────────
  function cutPointAt(seg: Extract<Seg, { kind: "cut" }>, lt: number): { p: Pt; i: number } {
    const { times, pts } = seg;
    lt = clamp(lt, 0, seg.dur);
    let lo = 0,
      hi = times.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= lt) lo = mid;
      else hi = mid;
    }
    const span = times[hi] - times[lo] || 1;
    const f = clamp((lt - times[lo]) / span, 0, 1);
    const a = pts[lo],
      b = pts[hi];
    return { p: { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }, i: lo };
  }

  /** Burn marks along a cut. Line work (the signature) is a slightly wider through-cut. */
  function strokeMarks(points: Pt[], line = false) {
    if (points.length < 2) return;
    for (const [ctx, width, color] of [
      [scorch, line ? 4.5 : 7, "#5a3418"],
      [kerf, line ? 1.7 : 1.1, colors.under],
    ] as const) {
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
  }

  function drawCutProgress(seg: Extract<Seg, { kind: "cut" }>, upTo: number) {
    if (upTo <= seg.drawnTo) return;
    const a = cutPointAt(seg, seg.drawnTo);
    const b = cutPointAt(seg, upTo);
    const pts = [a.p];
    for (let i = a.i + 1; i <= b.i; i++) pts.push(seg.pts[i]);
    pts.push(b.p);
    strokeMarks(pts, seg.line);
    seg.drawnTo = upTo;
  }

  function punch(piece: Piece) {
    for (const ctx of [scorch, kerf]) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill(piece.path, "evenodd");
      ctx.restore();
    }
    // The material below, visible only through the hole, with an inner shadow
    // where the page edge casts onto it.
    under.save();
    under.clip(piece.path, "evenodd");
    under.fillStyle = colors.under;
    under.fillRect(0, 0, W, H);
    under.shadowColor = "rgba(0,0,0,0.55)";
    under.shadowBlur = 7;
    under.shadowOffsetX = 1.5;
    under.shadowOffsetY = 3;
    const ring = new Path2D();
    ring.rect(-W, -H, W * 3, H * 3);
    ring.addPath(piece.path);
    under.fillStyle = "#000";
    under.fill(ring, "evenodd");
    under.restore();
  }

  function resetSurfaces() {
    for (const ctx of [under, scorch, kerf]) ctx.clearRect(0, 0, W, H);
    for (const c of [underC, scorchC, kerfC]) c.style.opacity = "";
    fx.clearRect(0, 0, W, H + FX_BLEED);
  }

  function headAt(t: number): { p: Pt; on: boolean; pierce: number; seg?: Extract<Seg, { kind: "cut" }> } {
    for (const s of segs) {
      if (t < s.t0 + s.dur || s === segs[segs.length - 1]) {
        const lt = clamp(t - s.t0, 0, s.dur);
        if (s.kind === "travel") {
          const e = s.ease(lt / s.dur);
          return {
            p: { x: s.a.x + (s.b.x - s.a.x) * e, y: s.a.y + (s.b.y - s.a.y) * e },
            on: false,
            pierce: 0,
          };
        }
        if (s.kind === "dwell") return { p: s.p, on: true, pierce: 1 - lt / s.dur };
        return { p: cutPointAt(s, lt).p, on: true, pierce: 0, seg: s };
      }
    }
    return { p: parkA, on: false, pierce: 0 };
  }

  function heatColor(h: number, alpha: number) {
    // h: 1 = white-hot, 0 = cooled
    const r = 255;
    const g = Math.round(90 + 160 * h);
    const b = Math.round(20 + 200 * Math.pow(h, 2.2));
    return `rgba(${r},${g},${b},${alpha})`;
  }

  function drawFx(t: number, dt: number) {
    fx.clearRect(0, 0, W, H + FX_BLEED);
    const head = headAt(t);
    const { p, on } = head;

    // Glowing trail behind the beam (current cut + any cut still within the trail window).
    for (const s of segs) {
      if (s.kind !== "cut") continue;
      if (t < s.t0 || t - TRAIL > s.t0 + s.dur) continue;
      const lt = Math.min(t - s.t0, s.dur);
      const a = cutPointAt(s, Math.max(0, t - s.t0 - TRAIL));
      const b = cutPointAt(s, lt);
      fx.save();
      fx.lineCap = "round";
      fx.shadowColor = "rgba(255,120,30,0.9)";
      fx.shadowBlur = 8;
      let prev = a.p;
      const pts = [...s.pts.slice(a.i + 1, b.i + 1), b.p];
      for (let i = 0; i < pts.length; i++) {
        const idx = Math.min(a.i + 1 + i, s.times.length - 1);
        const pt = i === pts.length - 1 ? lt : s.times[idx];
        const age = clamp((t - (s.t0 + pt)) / TRAIL, 0, 1);
        const h = 1 - age;
        fx.strokeStyle = heatColor(h, h * 0.95);
        fx.lineWidth = 0.8 + 1.6 * h;
        fx.beginPath();
        fx.moveTo(prev.x, prev.y);
        fx.lineTo(pts[i].x, pts[i].y);
        fx.stroke();
        prev = pts[i];
      }
      fx.restore();
    }

    // Spawn particles
    if (on) {
      const rate = head.pierce > 0 ? 260 : 140;
      const n = Math.random() < (rate * dt) % 1 ? Math.ceil(rate * dt) : Math.floor(rate * dt);
      for (let i = 0; i < n; i++) {
        const ang = Math.random() * Math.PI * 2;
        const sp = 40 + Math.random() * 160;
        particles.push({
          x: p.x,
          y: p.y,
          vx: Math.cos(ang) * sp,
          vy: Math.sin(ang) * sp,
          born: t,
          life: 0.06 + Math.random() * 0.16,
          kind: "spark",
          r: 0,
        });
      }
      if (Math.random() < 30 * dt) {
        particles.push({
          x: p.x,
          y: p.y,
          vx: 30 + Math.random() * 25,
          vy: -10 - Math.random() * 30,
          born: t,
          life: 0.5 + Math.random() * 0.5,
          kind: "smoke",
          r: 2 + Math.random() * 3,
        });
      }
    }

    // Smoke (air assist pushes it away)
    particles = particles.filter((q) => t - q.born < q.life);
    for (const q of particles) {
      const a = (t - q.born) / q.life;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      if (q.kind === "smoke") {
        const r = q.r + a * 14;
        const g = fx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r);
        g.addColorStop(0, `rgba(70,62,55,${0.07 * (1 - a)})`);
        g.addColorStop(1, "rgba(70,62,55,0)");
        fx.fillStyle = g;
        fx.beginPath();
        fx.arc(q.x, q.y, r, 0, Math.PI * 2);
        fx.fill();
      }
    }
    // Sparks
    fx.save();
    fx.lineCap = "round";
    for (const q of particles) {
      if (q.kind !== "spark") continue;
      const a = (t - q.born) / q.life;
      fx.strokeStyle = heatColor(1 - a, 1 - a);
      fx.lineWidth = 1.1 * (1 - a) + 0.3;
      fx.beginPath();
      fx.moveTo(q.x, q.y);
      fx.lineTo(q.x - q.vx * 0.018, q.y - q.vy * 0.018);
      fx.stroke();
    }
    fx.restore();

    // Hot spot
    if (on) {
      const flick = 0.9 + Math.random() * 0.2;
      const R = (28 + 16 * head.pierce) * flick;
      const g = fx.createRadialGradient(p.x, p.y, 0, p.x, p.y, R);
      g.addColorStop(0, "rgba(255,255,245,1)");
      g.addColorStop(0.12, "rgba(255,236,190,0.95)");
      g.addColorStop(0.35, "rgba(255,150,50,0.45)");
      g.addColorStop(1, "rgba(255,110,20,0)");
      fx.fillStyle = g;
      fx.beginPath();
      fx.arc(p.x, p.y, R, 0, Math.PI * 2);
      fx.fill();
    }

    drawMachine(p, on, head.pierce);
  }

  /** Brushed-aluminium texture, generated once. */
  let brushed: CanvasPattern | null = null;
  function brushedPattern() {
    if (brushed) return brushed;
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 64;
    const g = c.getContext("2d")!;
    for (let y = 0; y < c.height; y++) {
      for (let i = 0; i < 6; i++) {
        const x = Math.random() * c.width;
        const len = 20 + Math.random() * 120;
        const v = Math.random() < 0.5 ? 255 : 0;
        g.fillStyle = `rgba(${v},${v},${v},${0.03 + Math.random() * 0.06})`;
        g.fillRect(x, y, len, 1);
        g.fillRect(x - c.width, y, len, 1);
      }
    }
    brushed = fx.createPattern(c, "repeat");
    return brushed!;
  }

  /** An aluminium extrusion from `o`, running `len` px in direction `angle`. */
  function drawRail(o: Pt, angle: number, len: number) {
    const bh = RAIL_W;
    fx.save();
    fx.translate(o.x, o.y);
    fx.rotate(angle);
    // shadow offsets are in screen space, so the light stays consistent
    fx.save();
    partShadow(0.2, 24, 12, 18);
    fx.fillStyle = "#d4d2cd";
    fx.fillRect(0, -bh / 2, len, bh);
    fx.restore();
    const bg = fx.createLinearGradient(0, -bh / 2, 0, bh / 2);
    bg.addColorStop(0, "#f6f5f2");
    bg.addColorStop(0.35, "#e2e0dc");
    bg.addColorStop(1, "#c3c1bc");
    fx.fillStyle = bg;
    fx.fillRect(0, -bh / 2, len, bh);
    fx.fillStyle = brushedPattern();
    fx.fillRect(0, -bh / 2, len, bh);
    // T-slot groove along the extrusion
    fx.fillStyle = "#a7a5a0";
    fx.fillRect(0, -2.5, len, 5);
    fx.fillStyle = "rgba(0,0,0,0.28)";
    fx.fillRect(0, -2.5, len, 1);
    fx.fillStyle = "rgba(255,255,255,0.55)";
    fx.fillRect(0, 2.5, len, 0.75);
    // crisp edges
    fx.fillStyle = "rgba(255,255,255,0.9)";
    fx.fillRect(0, -bh / 2, len, 0.75);
    fx.fillStyle = "rgba(0,0,0,0.25)";
    fx.fillRect(0, bh / 2 - 0.75, len, 0.75);
    fx.restore();
  }

  /** Collision boxes for the machine, in viewport px (the header scrolls; the letters don't). */
  function syncObstacles() {
    // While working, the machine moves above the sheet and doesn't hit the letters;
    // once parked it's solid.
    if (!done) return physics.setObstacles([]);
    const rb = root.getBoundingClientRect();
    const p = { x: headPos.x + rb.left, y: headPos.y + rb.top };
    const rail = RAIL_W / 2;
    physics.setObstacles([
      {
        x0: p.x - CARRIAGE_W / 2,
        y0: p.y - CARRIAGE_H / 2,
        x1: p.x + CARRIAGE_W / 2,
        y1: p.y + CARRIAGE_H / 2,
      },
      // The rails run on forever (up and to the right), so the whole quadrant they enclose
      // is unreachable: one solid region from the vertical rail rightwards, from the
      // horizontal rail upwards without limit. Nothing can be thrown over into the corner,
      // and anything already in there when the machine parks falls out through the bottom.
      { x0: p.x - rail, y0: -1e6, x1: rb.right + 1e4, y1: p.y + rail },
    ]);
  }

  /** Soft shadow for a machine part; light from the top-left, so it falls down-right. */
  function partShadow(alpha: number, blur: number, ox: number, oy: number) {
    fx.shadowColor = `rgba(40,30,20,${alpha})`;
    fx.shadowBlur = blur;
    fx.shadowOffsetX = ox;
    fx.shadowOffsetY = oy;
  }

  function drawMachine(p: Pt, on: boolean, pierce: number) {
    headPos = p;
    syncObstacles();
    // Light comes from the top-left, so everything casts down-right.
    // ── Two aluminium extrusions meeting at the carriage: one up, one right ──
    drawRail(p, -Math.PI / 2, p.y + 60); // vertical arm, up and off the top
    drawRail(p, 0, W - p.x + 60); // horizontal arm, out to the right

    // ── Carriage plate riding on the gantry ──
    const cw = CARRIAGE_W,
      ch = CARRIAGE_H;
    const cx = p.x - cw / 2,
      cy = p.y - ch / 2;
    fx.save();
    partShadow(0.28, 14, 7, 11);
    fx.fillStyle = "#dddbd6";
    fx.beginPath();
    fx.roundRect(cx, cy, cw, ch, 4);
    fx.fill();
    fx.restore();
    fx.save();
    fx.beginPath();
    fx.roundRect(cx, cy, cw, ch, 4);
    fx.clip();
    const pg = fx.createLinearGradient(cx, cy, cx + cw, cy + ch);
    pg.addColorStop(0, "#f4f3f0");
    pg.addColorStop(1, "#c6c4bf");
    fx.fillStyle = pg;
    fx.fillRect(cx, cy, cw, ch);
    fx.translate(cx, cy);
    fx.fillStyle = brushedPattern();
    fx.fillRect(0, 0, cw, ch);
    fx.restore();
    fx.lineWidth = 0.75;
    fx.strokeStyle = "rgba(0,0,0,0.30)";
    fx.beginPath();
    fx.roundRect(cx + 0.375, cy + 0.375, cw - 0.75, ch - 0.75, 4);
    fx.stroke();
    fx.strokeStyle = "rgba(255,255,255,0.8)";
    fx.beginPath();
    fx.moveTo(cx + 4, cy + 1.2);
    fx.lineTo(cx + cw - 4, cy + 1.2);
    fx.stroke();
    // cap screws
    for (const [sx, sy] of [
      [cx + 6.5, cy + 6.5],
      [cx + cw - 6.5, cy + 6.5],
      [cx + 6.5, cy + ch - 6.5],
      [cx + cw - 6.5, cy + ch - 6.5],
    ]) {
      const sg = fx.createRadialGradient(sx - 0.8, sy - 0.8, 0, sx, sy, 2.4);
      sg.addColorStop(0, "#ffffff");
      sg.addColorStop(0.6, "#b9b7b2");
      sg.addColorStop(1, "#7e7c77");
      fx.fillStyle = sg;
      fx.beginPath();
      fx.arc(sx, sy, 2.3, 0, Math.PI * 2);
      fx.fill();
      fx.fillStyle = "rgba(0,0,0,0.55)";
      fx.beginPath();
      fx.arc(sx, sy, 0.9, 0, Math.PI * 2);
      fx.fill();
    }

    // ── Laser head: black anodised tube with a brass nozzle ──
    const R = 15;
    fx.save();
    partShadow(0.38, 12, 10, 15);
    const hg = fx.createRadialGradient(p.x - 5, p.y - 6, 1, p.x, p.y, R);
    hg.addColorStop(0, "#4d4c4a");
    hg.addColorStop(0.7, "#262524");
    hg.addColorStop(1, "#141413");
    fx.fillStyle = hg;
    fx.beginPath();
    fx.arc(p.x, p.y, R, 0, Math.PI * 2);
    fx.fill();
    fx.restore();
    // rim highlight (top-left) and machined step
    fx.lineWidth = 1;
    fx.strokeStyle = "rgba(255,255,255,0.30)";
    fx.beginPath();
    fx.arc(p.x, p.y, R - 0.7, Math.PI * 1.05, Math.PI * 1.6);
    fx.stroke();
    fx.strokeStyle = "rgba(0,0,0,0.65)";
    fx.beginPath();
    fx.arc(p.x, p.y, 10.5, 0, Math.PI * 2);
    fx.stroke();
    fx.strokeStyle = "rgba(255,255,255,0.10)";
    fx.beginPath();
    fx.arc(p.x, p.y, 11.4, Math.PI * 1.0, Math.PI * 1.7);
    fx.stroke();
    // brass nozzle
    const ng = fx.createRadialGradient(p.x - 2.2, p.y - 2.6, 0.5, p.x, p.y, 7.5);
    ng.addColorStop(0, "#fbe8bd");
    ng.addColorStop(0.45, "#cfa25a");
    ng.addColorStop(1, "#6f4d22");
    fx.fillStyle = ng;
    fx.beginPath();
    fx.arc(p.x, p.y, 7.2, 0, Math.PI * 2);
    fx.fill();
    const cg = fx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 3.4);
    cg.addColorStop(0, "#2a1d0c");
    cg.addColorStop(1, "#8a6431");
    fx.fillStyle = cg;
    fx.beginPath();
    fx.arc(p.x, p.y, 3.4, 0, Math.PI * 2);
    fx.fill();
    fx.fillStyle = on ? "#fff4dc" : "#0c0905";
    fx.beginPath();
    fx.arc(p.x, p.y, 1.3, 0, Math.PI * 2);
    fx.fill();

    // Light bloom spilling over the head while firing.
    if (on) {
      const k = 0.85 + Math.random() * 0.3;
      const Rb = (34 + 18 * pierce) * k;
      fx.save();
      fx.globalCompositeOperation = "screen";
      const bl = fx.createRadialGradient(p.x, p.y, 0, p.x, p.y, Rb);
      bl.addColorStop(0, `rgba(255,214,150,${0.55 + 0.3 * pierce})`);
      bl.addColorStop(0.25, "rgba(255,150,70,0.22)");
      bl.addColorStop(1, "rgba(255,120,40,0)");
      fx.fillStyle = bl;
      fx.beginPath();
      fx.arc(p.x, p.y, Rb, 0, Math.PI * 2);
      fx.fill();
      fx.restore();
    }
  }

  // ── Loop ────────────────────────────────────────────────────────────────
  function frame(now: number) {
    const t = (now - start) / 1000 / slow;
    const dt = Math.max(0, t - lastT);
    lastT = t;

    for (const s of segs) {
      if (s.kind === "cut" && t > s.t0) drawCutProgress(s, Math.min(t - s.t0, s.dur));
    }
    for (const p of piecesList) {
      if (!p.dropped && t >= p.dropAt) {
        punch(p);
        p.dropped = true;
        // The freed letter becomes a physical body, starting exactly where it was cut.
        const rb = root.getBoundingClientRect();
        physics.add(p.path, p.bbox, { x: rb.left, y: rb.top }, physStep);
      }
    }
    drawFx(t, dt);

    if (t < total) raf = requestAnimationFrame(frame);
    else finish();
  }

  function finish() {
    done = true;
    particles = [];
    fx.clearRect(0, 0, W, H + FX_BLEED);
    drawMachine(parkA, false, 0); // the machine stays, parked beside the name
    root.classList.add("laser-done");
  }

  function renderFinal() {
    resetSurfaces();
    for (const c of contours) strokeMarks([...c.pts, c.pts[0]]);
    for (const pts of sigs) strokeMarks(pts, true);
    piecesList.forEach(punch);
    finish();
  }

  function play() {
    cancelAnimationFrame(raf);
    layout();
    resetSurfaces();
    particles = [];
    done = false;
    root.classList.remove("laser-done");
    root.classList.add("laser-ready");
    if (reduced) return renderFinal();
    drawMachine(startA, false, 0); // no blank frame before the first tick
    start = performance.now();
    lastT = 0;
    raf = requestAnimationFrame(frame);
  }

  let lastW = 0;
  const ro = new ResizeObserver(() => {
    const w = root.getBoundingClientRect().width;
    if (Math.abs(w - lastW) < 1) return;
    lastW = w;
    if (!contours.length) return;
    cancelAnimationFrame(raf);
    layout();
    renderFinal();
  });

  // The machine scrolls with the page but the letters are fixed to the viewport.
  addEventListener("scroll", syncObstacles, { passive: true });

  const go = () => {
    lastW = root.getBoundingClientRect().width;
    play();
    ro.observe(root);
  };
  // Module scripts run after the DOM is parsed, and the slot's size comes from CSS
  // alone, so we can start immediately.
  go();

  /** Fade the cut name back into the page while the head moves to the first cut point, then cut again. */
  function replay() {
    if (reduced || !contours.length) return play();
    cancelAnimationFrame(raf);
    done = false; // the machine is moving again: not solid
    // Fallen letters get sucked back into their holes (the header may have scrolled).
    physics.home(RESET * slow * 1000, () => {
      const rb = root.getBoundingClientRect();
      return { x: rb.left, y: rb.top };
    });
    const from = headPos;
    const t0 = performance.now();
    const step = (now: number) => {
      const a = clamp((now - t0) / 1000 / slow / RESET, 0, 1);
      const e = easeInOut(a);
      fx.clearRect(0, 0, W, H + FX_BLEED);
      // As the letters seat, the holes, scorch and kerf lines heal back into fresh wood.
      const heal = 1 - smoothstep(HOME_FLIGHT, 1, a);
      underC.style.opacity = kerfC.style.opacity = String(heal);
      scorchC.style.opacity = String(SCORCH_OPACITY * heal);
      drawMachine({ x: from.x + (startA.x - from.x) * e, y: from.y + (startA.y - from.y) * e }, false, 0);
      if (a < 1) raf = requestAnimationFrame(step);
      else {
        physics.clear();
        play();
      }
    };
    raf = requestAnimationFrame(step);
  }

  document.querySelectorAll("[data-laser-replay]").forEach((b) => b.addEventListener("click", replay));
  void done;
}
