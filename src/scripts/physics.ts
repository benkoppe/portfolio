/**
 * A tiny 2D rigid-body sim for the cut-out letters.
 *
 * Each letter is a rigid body whose collision shape is a set of equal circles
 * covering the glyph (only a band near the outline; interior circles never touch
 * anything). Circles make concave shapes like "B" trivial and contacts cheap.
 * Solver: sequential impulses with accumulated clamping, Coulomb friction,
 * Baumgarte position correction, substepping and sleeping.
 *
 * World = the viewport. Bodies rest on the bottom edge of the screen.
 */

interface Circle {
  x: number;
  y: number;
}

interface Body {
  x: number;
  y: number;
  a: number;
  vx: number;
  vy: number;
  w: number;
  invM: number;
  invI: number;
  r: number;
  circles: Circle[];
  hash: Map<number, number[]>;
  cell: number;
  bound: number;
  path: Path2D;
  asleep: boolean;
  still: number;
  /** Ignores obstacles until it has fallen clear of them (it's born under the cutter head). */
  ghost: boolean;
  /** Where the piece was cut from, relative to the origin passed to `add`. */
  homeX: number;
  homeY: number;
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Contact {
  a: Body;
  b: Body | null;
  nx: number;
  ny: number;
  rax: number;
  ray: number;
  rbx: number;
  rby: number;
  imA: number;
  iiA: number;
  imB: number;
  iiB: number;
  mN: number;
  mT: number;
  jn: number;
  jt: number;
  bias: number;
}

export interface Physics {
  /** Add a cut-out piece. `path`/`bbox` are in the coordinates of `origin` (viewport px). */
  add(
    path: Path2D,
    bbox: { x0: number; y0: number; x1: number; y1: number },
    origin: { x: number; y: number },
    step: number,
  ): void;
  /**
   * Pull every piece back into the hole it was cut from over `ms`. `origin()` gives the
   * current viewport position of the coordinate space passed to `add` (it may have scrolled).
   * Pieces stay seated until `clear()`.
   */
  home(ms: number, origin: () => { x: number; y: number }): void;
  /** Remove all pieces immediately. */
  clear(): void;
  /** Static boxes (viewport px) the pieces collide with, e.g. the cutter and its rails. */
  setObstacles(rects: Rect[]): void;
}

const GRAVITY = 2600;
const SUBSTEPS = 3;
const ITERATIONS = 10;
const SLOP = 0.4;
const BETA = 0.22;
const MAX_BIAS = 400;
const RESTITUTION = 0.18;
const FRICTION = 0.55;
const SLEEP_V = 14;
const SLEEP_W = 0.12;
const SLEEP_TIME = 0.6;

/** Fraction of `home()` spent flying back; the rest is seating (shadow + edge fade). */
export const HOME_FLIGHT = 0.8;

const key = (ix: number, iy: number) => (ix + 2048) * 4096 + (iy + 2048);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export function createPhysics(colors: { fill: string; edge: string }): Physics {
  const hit = document.createElement("canvas").getContext("2d")!;
  const cv = document.createElement("canvas");
  cv.className = "laser-physics";
  cv.setAttribute("aria-hidden", "true");
  document.body.appendChild(cv);
  const ctx = cv.getContext("2d")!;

  let W = 0,
    H = 0,
    dpr = 1;
  const bodies: Body[] = [];
  let raf = 0;
  let running = false;
  let last = 0;
  let drag: { b: Body; ax: number; ay: number; tx: number; ty: number; id: number } | null = null;
  let homing: {
    start: number;
    dur: number;
    origin: () => { x: number; y: number };
    from: Map<Body, { x: number; y: number; a: number }>;
  } | null = null;
  let obstacles: Rect[] = [];

  function resize() {
    W = document.documentElement.clientWidth;
    H = window.innerHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const b of bodies) {
      b.x = clamp(b.x, b.bound * 0.3, Math.max(b.bound * 0.3, W - b.bound * 0.3));
      wake(b);
    }
    render(performance.now());
    kick();
  }
  addEventListener("resize", resize);
  resize();

  function wake(b: Body) {
    b.asleep = false;
    b.still = 0;
  }

  // ── Building bodies ───────────────────────────────────────────────────────
  function add(
    path: Path2D,
    bb: { x0: number; y0: number; x1: number; y1: number },
    origin: { x: number; y: number },
    step: number,
  ) {
    const inside = (x: number, y: number) => hit.isPointInPath(path, x, y, "evenodd");
    const ring = [
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
      [1.4, 1.4],
      [-1.4, 1.4],
      [1.4, -1.4],
      [-1.4, -1.4],
    ];
    const all: { x: number; y: number; band: boolean }[] = [];
    for (let y = bb.y0 + step / 2; y < bb.y1; y += step) {
      for (let x = bb.x0 + step / 2; x < bb.x1; x += step) {
        if (!inside(x, y)) continue;
        all.push({ x, y, band: ring.some(([dx, dy]) => !inside(x + dx * step, y + dy * step)) });
      }
    }
    if (!all.length) return;

    let cx = 0,
      cy = 0;
    for (const p of all) ((cx += p.x), (cy += p.y));
    cx /= all.length;
    cy /= all.length;

    const m = step * step; // area per sample
    const mass = m * all.length;
    let inertia = 0;
    for (const p of all) inertia += m * ((p.x - cx) ** 2 + (p.y - cy) ** 2 + (step * step) / 6);

    const r = step * 0.62;
    const circles = all.filter((p) => p.band).map((p) => ({ x: p.x - cx, y: p.y - cy }));
    const cell = r * 2;
    const hash = new Map<number, number[]>();
    let bound = 0;
    circles.forEach((c, i) => {
      const k = key(Math.floor(c.x / cell), Math.floor(c.y / cell));
      (hash.get(k) ?? hash.set(k, []).get(k)!).push(i);
      bound = Math.max(bound, Math.hypot(c.x, c.y) + r);
    });

    const local = new Path2D();
    local.addPath(path, new DOMMatrix().translate(-cx, -cy));

    bodies.push({
      x: cx + origin.x,
      y: cy + origin.y,
      a: 0,
      // a small pop out of the sheet, with a little spin
      vx: (Math.random() - 0.5) * 70,
      vy: -90 - Math.random() * 70,
      w: (Math.random() - 0.5) * 2.2,
      invM: 1 / mass,
      invI: 1 / inertia,
      r,
      circles,
      hash,
      cell,
      bound,
      path: local,
      asleep: false,
      still: 0,
      ghost: true,
      homeX: cx,
      homeY: cy,
    });
    kick();
  }

  // ── Contacts ──────────────────────────────────────────────────────────────
  function contact(
    cs: Contact[],
    a: Body,
    b: Body | null,
    nx: number,
    ny: number,
    px: number,
    py: number,
    pen: number,
    dt: number,
  ) {
    const imA = a.asleep ? 0 : a.invM,
      iiA = a.asleep ? 0 : a.invI;
    const imB = !b || b.asleep ? 0 : b.invM,
      iiB = !b || b.asleep ? 0 : b.invI;
    const rax = px - a.x,
      ray = py - a.y;
    const rbx = b ? px - b.x : 0,
      rby = b ? py - b.y : 0;
    const rnA = rax * ny - ray * nx,
      rnB = rbx * ny - rby * nx;
    const kN = imA + imB + iiA * rnA * rnA + iiB * rnB * rnB;
    if (kN <= 0) return;
    const tx = -ny,
      ty = nx;
    const rtA = rax * ty - ray * tx,
      rtB = rbx * ty - rby * tx;
    const kT = imA + imB + iiA * rtA * rtA + iiB * rtB * rtB;
    const vax = a.vx - a.w * ray,
      vay = a.vy + a.w * rax;
    const vbx = b ? b.vx - b.w * rby : 0,
      vby = b ? b.vy + b.w * rbx : 0;
    const vn = (vax - vbx) * nx + (vay - vby) * ny;
    const bias =
      Math.min(MAX_BIAS, (Math.max(0, pen - SLOP) * BETA) / dt) + (vn < -80 ? -RESTITUTION * vn : 0);
    cs.push({
      a,
      b,
      nx,
      ny,
      rax,
      ray,
      rbx,
      rby,
      imA,
      iiA,
      imB,
      iiB,
      mN: 1 / kN,
      mT: kT > 0 ? 1 / kT : 0,
      jn: 0,
      jt: 0,
      bias,
    });
  }

  function walls(b: Body, cs: Contact[], dt: number) {
    const c = Math.cos(b.a),
      s = Math.sin(b.a),
      r = b.r;
    // quick reject: nowhere near any wall
    if (b.y + b.bound < H && b.x - b.bound > 0 && b.x + b.bound < W) return;
    for (const p of b.circles) {
      const x = b.x + c * p.x - s * p.y;
      const y = b.y + s * p.x + c * p.y;
      if (y + r > H) contact(cs, b, null, 0, -1, x, y + r, y + r - H, dt);
      if (x - r < 0) contact(cs, b, null, 1, 0, x - r, y, r - x, dt);
      if (x + r > W) contact(cs, b, null, -1, 0, x + r, y, x + r - W, dt);
    }
  }

  const nearRect = (b: Body, o: Rect) =>
    b.x + b.bound > o.x0 && b.x - b.bound < o.x1 && b.y + b.bound > o.y0 && b.y - b.bound < o.y1;

  /** Circle-vs-box contacts against the static obstacles. */
  function boxes(b: Body, cs: Contact[], dt: number) {
    const near = obstacles.filter((o) => nearRect(b, o));
    if (!near.length) {
      b.ghost = false;
      return;
    }
    const c = Math.cos(b.a),
      s = Math.sin(b.a),
      r = b.r;
    let touching = false;
    for (const p of b.circles) {
      const x = b.x + c * p.x - s * p.y;
      const y = b.y + s * p.x + c * p.y;
      for (const o of near) {
        if (x + r <= o.x0 || x - r >= o.x1 || y + r <= o.y0 || y - r >= o.y1) continue;
        const qx = clamp(x, o.x0, o.x1),
          qy = clamp(y, o.y0, o.y1);
        const dx = x - qx,
          dy = y - qy;
        const d2 = dx * dx + dy * dy;
        let nx: number, ny: number, pen: number;
        if (d2 > 1e-9) {
          if (d2 >= r * r) continue;
          const d = Math.sqrt(d2);
          ((nx = dx / d), (ny = dy / d), (pen = r - d));
        } else {
          // centre inside the box: push out through the nearest face
          const faces = [x - o.x0, o.x1 - x, y - o.y0, o.y1 - y];
          const i = faces.indexOf(Math.min(...faces));
          [nx, ny] = [
            [-1, 0],
            [1, 0],
            [0, -1],
            [0, 1],
          ][i];
          pen = faces[i] + r;
        }
        touching = true;
        if (!b.ghost) contact(cs, b, null, nx, ny, qx, qy, pen, dt);
      }
    }
    if (!touching) b.ghost = false;
  }

  function pair(a: Body, b: Body, cs: Contact[], dt: number) {
    if (Math.hypot(a.x - b.x, a.y - b.y) > a.bound + b.bound) return;
    // Iterate the smaller body's circles against the bigger body's hash.
    if (a.circles.length > b.circles.length) [a, b] = [b, a];
    // Sleeping bodies are woken by anything moving into them with some speed.
    const speed = (q: Body) => Math.hypot(q.vx, q.vy) + Math.abs(q.w) * q.bound;
    if (a.asleep && !b.asleep && speed(b) > SLEEP_V * 2) wake(a);
    if (b.asleep && !a.asleep && speed(a) > SLEEP_V * 2) wake(b);
    const ca = Math.cos(a.a),
      sa = Math.sin(a.a);
    const cb = Math.cos(b.a),
      sb = Math.sin(b.a);
    const rr = a.r + b.r;
    for (const p of a.circles) {
      const wx = a.x + ca * p.x - sa * p.y;
      const wy = a.y + sa * p.x + ca * p.y;
      const dx = wx - b.x,
        dy = wy - b.y;
      const lx = cb * dx + sb * dy,
        ly = -sb * dx + cb * dy;
      const ix = Math.floor(lx / b.cell),
        iy = Math.floor(ly / b.cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const list = b.hash.get(key(ix + ox, iy + oy));
          if (!list) continue;
          for (const i of list) {
            const q = b.circles[i];
            const ex = lx - q.x,
              ey = ly - q.y;
            const d2 = ex * ex + ey * ey;
            if (d2 >= rr * rr || d2 < 1e-6) continue;
            const d = Math.sqrt(d2);
            // normal in world space, pointing from b towards a
            const nx = (cb * ex - sb * ey) / d,
              ny = (sb * ex + cb * ey) / d;
            const pen = rr - d;
            contact(cs, a, b, nx, ny, wx - nx * (a.r - pen / 2), wy - ny * (a.r - pen / 2), pen, dt);
          }
        }
      }
    }
  }

  function solve(c: Contact) {
    const { a, b } = c;
    const apply = (px: number, py: number) => {
      a.vx += px * c.imA;
      a.vy += py * c.imA;
      a.w += c.iiA * (c.rax * py - c.ray * px);
      if (b) {
        b.vx -= px * c.imB;
        b.vy -= py * c.imB;
        b.w -= c.iiB * (c.rbx * py - c.rby * px);
      }
    };
    const rel = () => {
      const vx = a.vx - a.w * c.ray - (b ? b.vx - b.w * c.rby : 0);
      const vy = a.vy + a.w * c.rax - (b ? b.vy + b.w * c.rbx : 0);
      return [vx, vy];
    };
    let [vx, vy] = rel();
    const vn = vx * c.nx + vy * c.ny;
    let l = -(vn - c.bias) * c.mN;
    const old = c.jn;
    c.jn = Math.max(0, old + l);
    l = c.jn - old;
    apply(l * c.nx, l * c.ny);

    [vx, vy] = rel();
    const tx = -c.ny,
      ty = c.nx;
    const vt = vx * tx + vy * ty;
    const max = FRICTION * c.jn;
    const oldT = c.jt;
    c.jt = clamp(oldT - vt * c.mT, -max, max);
    const lt = c.jt - oldT;
    apply(lt * tx, lt * ty);
  }

  /** Soft point constraint pulling the grabbed point towards the pointer. */
  function mouse(dt: number) {
    if (!drag) return;
    const b = drag.b;
    wake(b);
    const c = Math.cos(b.a),
      s = Math.sin(b.a);
    const rx = c * drag.ax - s * drag.ay,
      ry = s * drag.ax + c * drag.ay;
    const ex = b.x + rx - drag.tx,
      ey = b.y + ry - drag.ty;
    const vpx = b.vx - b.w * ry,
      vpy = b.vy + b.w * rx;
    const k11 = b.invM + b.invI * ry * ry,
      k12 = -b.invI * rx * ry,
      k22 = b.invM + b.invI * rx * rx;
    const det = k11 * k22 - k12 * k12 || 1;
    const ERP = 0.3;
    const dvx = -vpx - (ex * ERP) / dt,
      dvy = -vpy - (ey * ERP) / dt;
    let px = (k22 * dvx - k12 * dvy) / det;
    let py = (-k12 * dvx + k11 * dvy) / det;
    const maxImp = (dt * 60000) / b.invM; // generous but finite force
    const m = Math.hypot(px, py);
    if (m > maxImp) ((px *= maxImp / m), (py *= maxImp / m));
    b.vx += px * b.invM;
    b.vy += py * b.invM;
    b.w += b.invI * (rx * py - ry * px);
    b.w *= 0.96; // damp the swing a little so it hangs nicely
  }

  function step(dt: number) {
    for (const b of bodies) {
      if (b.asleep) continue;
      b.vy += GRAVITY * dt;
      b.w *= 0.998;
    }
    mouse(dt);
    const cs: Contact[] = [];
    for (const b of bodies) {
      if (b.asleep) continue;
      walls(b, cs, dt);
      boxes(b, cs, dt);
    }
    for (let i = 0; i < bodies.length; i++)
      for (let j = i + 1; j < bodies.length; j++) {
        if (bodies[i].asleep && bodies[j].asleep) continue;
        pair(bodies[i], bodies[j], cs, dt);
      }
    for (let k = 0; k < ITERATIONS; k++) for (const c of cs) solve(c);

    for (const b of bodies) {
      if (b.asleep) continue;
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 4000) ((b.vx *= 4000 / sp), (b.vy *= 4000 / sp));
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.a += b.w * dt;
      if (drag?.b !== b && sp < SLEEP_V && Math.abs(b.w) < SLEEP_W) {
        b.still += dt;
        if (b.still > SLEEP_TIME) {
          b.asleep = true;
          b.vx = b.vy = b.w = 0;
        }
      } else b.still = 0;
    }
  }

  // ── Rendering ─────────────────────────────────────────────────────────────
  function render(now: number) {
    ctx.clearRect(0, 0, W, H);

    // Homing: each piece is pulled back to its hole, accelerating as it goes (suction),
    // and its lift shadow and burnt edge disappear as it seats flush with the page.
    let a = 1,
      e = 1,
      o = { x: 0, y: 0 };
    if (homing) {
      a = clamp((now - homing.start) / homing.dur, 0, 1);
      e = Math.pow(clamp(a / HOME_FLIGHT, 0, 1), 2.4);
      o = homing.origin();
    }

    for (const b of bodies) {
      let x = b.x,
        y = b.y,
        ang = b.a,
        lift = drag?.b === b ? 1 : 0,
        edge = 1;
      const f = homing?.from.get(b);
      if (homing && f) {
        x = f.x + (o.x + b.homeX - f.x) * e;
        y = f.y + (o.y + b.homeY - f.y) * e;
        let da = (0 - f.a) % (Math.PI * 2);
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        ang = f.a + da * e;
        // lifted in flight, then settles flush and its burnt edge heals away
        lift = edge = a < HOME_FLIGHT ? 1 : (1 - a) / (1 - HOME_FLIGHT);
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      // Shadow offsets are in device pixels and unaffected by rotation: light stays top-left.
      // Resting: a small contact shadow. Lifted: larger and softer. Seated: none.
      const resting = homing ? 0 : 1;
      const k = (lo: number, hi: number) => (lo * resting * (1 - lift) + hi * lift) * dpr;
      ctx.shadowColor = `rgba(40,30,20,${(0.22 * resting * (1 - lift) + 0.26 * lift).toFixed(3)})`;
      ctx.shadowBlur = k(6, 18);
      ctx.shadowOffsetX = k(2.5, 9);
      ctx.shadowOffsetY = k(4, 14);
      ctx.fillStyle = colors.fill;
      ctx.fill(b.path, "evenodd");
      ctx.shadowColor = "transparent";
      // charred kerf edge
      if (edge > 0) {
        ctx.globalAlpha = edge;
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = colors.edge;
        ctx.stroke(b.path);
      }
      ctx.restore();
    }
  }

  function loop(now: number) {
    const dt = Math.min(1 / 30, (now - last) / 1000);
    last = now;
    if (!homing && dt > 0) for (let i = 0; i < SUBSTEPS; i++) step(dt / SUBSTEPS);
    render(now);
    const homingActive = homing && now - homing.start < homing.dur;
    if (bodies.length && (drag || homingActive || bodies.some((b) => !b.asleep)))
      raf = requestAnimationFrame(loop);
    else running = false;
  }

  function kick() {
    if (running) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  }
  void raf;

  // ── Interaction ───────────────────────────────────────────────────────────
  function pick(x: number, y: number) {
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i];
      const dx = x - b.x,
        dy = y - b.y;
      if (dx * dx + dy * dy > (b.bound + 8) ** 2) continue;
      const c = Math.cos(b.a),
        s = Math.sin(b.a);
      const lx = c * dx + s * dy,
        ly = -s * dx + c * dy;
      if (hit.isPointInPath(b.path, lx, ly, "evenodd")) return { b, lx, ly };
      // a little slop so thin strokes are still easy to grab (especially on touch)
      for (const q of b.circles) if ((lx - q.x) ** 2 + (ly - q.y) ** 2 < (b.r + 6) ** 2) return { b, lx, ly };
    }
    return null;
  }

  addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== 0 || homing) return;
      const p = pick(e.clientX, e.clientY);
      if (!p) return;
      e.preventDefault();
      drag = { b: p.b, ax: p.lx, ay: p.ly, tx: e.clientX, ty: e.clientY, id: e.pointerId };
      bodies.push(...bodies.splice(bodies.indexOf(p.b), 1)); // draw on top
      document.documentElement.classList.add("laser-dragging");
      kick();
    },
    { passive: false },
  );
  addEventListener("pointermove", (e) => {
    if (drag && e.pointerId === drag.id) {
      drag.tx = e.clientX;
      drag.ty = e.clientY;
      return;
    }
    if (e.pointerType === "mouse" && bodies.length && !homing) {
      document.documentElement.classList.toggle("laser-grabbable", !!pick(e.clientX, e.clientY));
    }
  });
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    document.documentElement.classList.remove("laser-dragging");
    kick();
  };
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);
  // Stop touch scrolling when the finger lands on a letter.
  addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      if (t && !homing && pick(t.clientX, t.clientY)) e.preventDefault();
    },
    { passive: false },
  );

  return {
    add,
    home(ms: number, origin: () => { x: number; y: number }) {
      if (!bodies.length) return;
      drag = null;
      document.documentElement.classList.remove("laser-dragging", "laser-grabbable");
      homing = {
        start: performance.now(),
        dur: ms,
        origin,
        from: new Map(bodies.map((b) => [b, { x: b.x, y: b.y, a: b.a }])),
      };
      kick();
    },
    clear() {
      bodies.length = 0;
      homing = null;
      drag = null;
      ctx.clearRect(0, 0, W, H);
    },
    setObstacles(rects: Rect[]) {
      // Boxes appearing (machine parked) shouldn't shove letters already under them:
      // everything passes through until it's clear.
      if (!obstacles.length && rects.length) for (const b of bodies) b.ghost = true;
      obstacles = rects;
      // Anything resting near a box that moved (cutter travelling, page scrolled) needs to react.
      let woke = false;
      for (const b of bodies) {
        if (b.asleep && rects.some((o) => nearRect(b, o))) {
          wake(b);
          woke = true;
        }
      }
      if (woke) kick();
    },
  };
}
