/**
 * Each letter collides as a band of equal circles just inside its outline, which handles
 * concave glyphs and keeps contacts cheap. Sequential impulses with friction, Baumgarte
 * correction, substeps and sleeping, in viewport px.
 */
import { context2d } from "./canvas";
import { clamp, type Pt, type Rect } from "./geometry";

interface Circle {
  x: number;
  y: number;
}

interface Body {
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  spin: number;
  invMass: number;
  invInertia: number;
  radius: number;
  circles: Circle[];
  hash: Map<number, number[]>;
  cell: number;
  bound: number;
  path: Path2D;
  asleep: boolean;
  stillTime: number;
  /** Passes through obstacles until clear of them, since pieces are born under the head. */
  ghost: boolean;
  /** Where the piece was cut from, relative to the origin passed to `add`. */
  homeX: number;
  homeY: number;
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
  normalMass: number;
  tangentMass: number;
  normalImpulse: number;
  tangentImpulse: number;
  bias: number;
}

interface Drag {
  body: Body;
  anchorX: number;
  anchorY: number;
  targetX: number;
  targetY: number;
  pointerId: number;
}

interface Homing {
  start: number;
  dur: number;
  origin: () => Pt;
  from: Map<Body, { x: number; y: number; angle: number }>;
}

export interface Physics {
  /** `path` and `bbox` are relative to `origin`, in viewport px. */
  add(path: Path2D, bbox: Rect, origin: Pt, step: number): void;
  /** Flies every piece back to its hole over `ms`. `origin` is re-read since the page may scroll. */
  home(ms: number, origin: () => Pt): void;
  clear(): void;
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

/** The share of `home()` spent flying. The rest fades the shadow and the charred edge. */
export const HOME_FLIGHT = 0.8;

const GRAB_ERP = 0.3;

const RING: [number, number][] = [
  [2, 0],
  [-2, 0],
  [0, 2],
  [0, -2],
  [1.4, 1.4],
  [-1.4, 1.4],
  [1.4, -1.4],
  [-1.4, -1.4],
];

const FACE_NORMALS: [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const key = (ix: number, iy: number) => (ix + 2048) * 4096 + (iy + 2048);

export function createPhysics(colors: { fill: string; edge: string }): Physics {
  const hit = context2d(document.createElement("canvas"));
  const cv = document.createElement("canvas");
  cv.className = "laser-physics";
  cv.setAttribute("aria-hidden", "true");
  document.body.appendChild(cv);
  const ctx = context2d(cv);

  let width = 0;
  let height = 0;
  let dpr = 1;
  const bodies: Body[] = [];
  let running = false;
  let last = 0;
  let drag: Drag | null = null;
  let homing: Homing | null = null;
  let obstacles: Rect[] = [];

  function resize() {
    width = document.documentElement.clientWidth;
    height = window.innerHeight;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(width * dpr);
    cv.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const b of bodies) {
      b.x = clamp(b.x, b.bound * 0.3, Math.max(b.bound * 0.3, width - b.bound * 0.3));
      wake(b);
    }
    render(performance.now());
    kick();
  }
  addEventListener("resize", resize);
  resize();

  function wake(b: Body) {
    b.asleep = false;
    b.stillTime = 0;
  }

  function add(path: Path2D, bb: Rect, origin: Pt, step: number) {
    const inside = (x: number, y: number) => hit.isPointInPath(path, x, y, "evenodd");
    const all: { x: number; y: number; band: boolean }[] = [];
    for (let y = bb.y0 + step / 2; y < bb.y1; y += step) {
      for (let x = bb.x0 + step / 2; x < bb.x1; x += step) {
        if (!inside(x, y)) continue;
        all.push({ x, y, band: RING.some(([dx, dy]) => !inside(x + dx * step, y + dy * step)) });
      }
    }
    if (!all.length) return;

    let cx = 0;
    let cy = 0;
    for (const p of all) {
      cx += p.x;
      cy += p.y;
    }
    cx /= all.length;
    cy /= all.length;

    const m = step * step;
    const mass = m * all.length;
    let inertia = 0;
    for (const p of all) inertia += m * ((p.x - cx) ** 2 + (p.y - cy) ** 2 + (step * step) / 6);

    const r = step * 0.62;
    const circles = all.filter((p) => p.band).map((p) => ({ x: p.x - cx, y: p.y - cy }));
    const cell = r * 2;
    const hash = new Map<number, number[]>();
    let bound = 0;
    for (const [i, c] of circles.entries()) {
      const k = key(Math.floor(c.x / cell), Math.floor(c.y / cell));
      const bucket = hash.get(k);
      if (bucket) bucket.push(i);
      else hash.set(k, [i]);
      bound = Math.max(bound, Math.hypot(c.x, c.y) + r);
    }

    const local = new Path2D();
    local.addPath(path, new DOMMatrix().translate(-cx, -cy));

    bodies.push({
      x: cx + origin.x,
      y: cy + origin.y,
      angle: 0,
      vx: (Math.random() - 0.5) * 70,
      vy: -90 - Math.random() * 70,
      spin: (Math.random() - 0.5) * 2.2,
      invMass: 1 / mass,
      invInertia: 1 / inertia,
      radius: r,
      circles,
      hash,
      cell,
      bound,
      path: local,
      asleep: false,
      stillTime: 0,
      ghost: true,
      homeX: cx,
      homeY: cy,
    });
    kick();
  }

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
    const imA = a.asleep ? 0 : a.invMass;
    const iiA = a.asleep ? 0 : a.invInertia;
    const imB = !b || b.asleep ? 0 : b.invMass;
    const iiB = !b || b.asleep ? 0 : b.invInertia;
    const rax = px - a.x;
    const ray = py - a.y;
    const rbx = b ? px - b.x : 0;
    const rby = b ? py - b.y : 0;
    const rnA = rax * ny - ray * nx;
    const rnB = rbx * ny - rby * nx;
    const kN = imA + imB + iiA * rnA * rnA + iiB * rnB * rnB;
    if (kN <= 0) return;
    const tx = -ny;
    const ty = nx;
    const rtA = rax * ty - ray * tx;
    const rtB = rbx * ty - rby * tx;
    const kT = imA + imB + iiA * rtA * rtA + iiB * rtB * rtB;
    const vax = a.vx - a.spin * ray;
    const vay = a.vy + a.spin * rax;
    const vbx = b ? b.vx - b.spin * rby : 0;
    const vby = b ? b.vy + b.spin * rbx : 0;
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
      normalMass: 1 / kN,
      tangentMass: kT > 0 ? 1 / kT : 0,
      normalImpulse: 0,
      tangentImpulse: 0,
      bias,
    });
  }

  function walls(b: Body, cs: Contact[], dt: number) {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const r = b.radius;
    if (b.y + b.bound < height && b.x - b.bound > 0 && b.x + b.bound < width) return;
    for (const p of b.circles) {
      const x = b.x + c * p.x - s * p.y;
      const y = b.y + s * p.x + c * p.y;
      if (y + r > height) contact(cs, b, null, 0, -1, x, y + r, y + r - height, dt);
      if (x - r < 0) contact(cs, b, null, 1, 0, x - r, y, r - x, dt);
      if (x + r > width) contact(cs, b, null, -1, 0, x + r, y, x + r - width, dt);
    }
  }

  const nearRect = (b: Body, o: Rect) =>
    b.x + b.bound > o.x0 && b.x - b.bound < o.x1 && b.y + b.bound > o.y0 && b.y - b.bound < o.y1;

  function boxes(b: Body, cs: Contact[], dt: number) {
    const near = obstacles.filter((o) => nearRect(b, o));
    if (!near.length) {
      b.ghost = false;
      return;
    }
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const r = b.radius;
    let touching = false;
    for (const p of b.circles) {
      const x = b.x + c * p.x - s * p.y;
      const y = b.y + s * p.x + c * p.y;
      for (const o of near) {
        if (x + r <= o.x0 || x - r >= o.x1 || y + r <= o.y0 || y - r >= o.y1) continue;
        const qx = clamp(x, o.x0, o.x1);
        const qy = clamp(y, o.y0, o.y1);
        const dx = x - qx;
        const dy = y - qy;
        const d2 = dx * dx + dy * dy;
        let nx: number;
        let ny: number;
        let pen: number;
        if (d2 > 1e-9) {
          if (d2 >= r * r) continue;
          const d = Math.sqrt(d2);
          nx = dx / d;
          ny = dy / d;
          pen = r - d;
        } else {
          const faces = [x - o.x0, o.x1 - x, y - o.y0, o.y1 - y];
          const i = faces.indexOf(Math.min(...faces));
          [nx, ny] = FACE_NORMALS[i];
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
    if (a.circles.length > b.circles.length) [a, b] = [b, a];
    const speed = (q: Body) => Math.hypot(q.vx, q.vy) + Math.abs(q.spin) * q.bound;
    if (a.asleep && !b.asleep && speed(b) > SLEEP_V * 2) wake(a);
    if (b.asleep && !a.asleep && speed(a) > SLEEP_V * 2) wake(b);
    const ca = Math.cos(a.angle);
    const sa = Math.sin(a.angle);
    const cb = Math.cos(b.angle);
    const sb = Math.sin(b.angle);
    const rr = a.radius + b.radius;
    for (const p of a.circles) {
      const wx = a.x + ca * p.x - sa * p.y;
      const wy = a.y + sa * p.x + ca * p.y;
      const dx = wx - b.x;
      const dy = wy - b.y;
      const lx = cb * dx + sb * dy;
      const ly = -sb * dx + cb * dy;
      const ix = Math.floor(lx / b.cell);
      const iy = Math.floor(ly / b.cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const list = b.hash.get(key(ix + ox, iy + oy));
          if (!list) continue;
          for (const i of list) {
            const q = b.circles[i];
            const ex = lx - q.x;
            const ey = ly - q.y;
            const d2 = ex * ex + ey * ey;
            if (d2 >= rr * rr || d2 < 1e-6) continue;
            const d = Math.sqrt(d2);
            const nx = (cb * ex - sb * ey) / d;
            const ny = (sb * ex + cb * ey) / d;
            const pen = rr - d;
            contact(
              cs,
              a,
              b,
              nx,
              ny,
              wx - nx * (a.radius - pen / 2),
              wy - ny * (a.radius - pen / 2),
              pen,
              dt,
            );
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
      a.spin += c.iiA * (c.rax * py - c.ray * px);
      if (b) {
        b.vx -= px * c.imB;
        b.vy -= py * c.imB;
        b.spin -= c.iiB * (c.rbx * py - c.rby * px);
      }
    };
    const rel = (): [number, number] => {
      const vx = a.vx - a.spin * c.ray - (b ? b.vx - b.spin * c.rby : 0);
      const vy = a.vy + a.spin * c.rax - (b ? b.vy + b.spin * c.rbx : 0);
      return [vx, vy];
    };
    let [vx, vy] = rel();
    const vn = vx * c.nx + vy * c.ny;
    let l = -(vn - c.bias) * c.normalMass;
    const old = c.normalImpulse;
    c.normalImpulse = Math.max(0, old + l);
    l = c.normalImpulse - old;
    apply(l * c.nx, l * c.ny);

    [vx, vy] = rel();
    const tx = -c.ny;
    const ty = c.nx;
    const vt = vx * tx + vy * ty;
    const max = FRICTION * c.normalImpulse;
    const oldT = c.tangentImpulse;
    c.tangentImpulse = clamp(oldT - vt * c.tangentMass, -max, max);
    const lt = c.tangentImpulse - oldT;
    apply(lt * tx, lt * ty);
  }

  function mouse(dt: number) {
    if (!drag) return;
    const b = drag.body;
    wake(b);
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const rx = c * drag.anchorX - s * drag.anchorY;
    const ry = s * drag.anchorX + c * drag.anchorY;
    const ex = b.x + rx - drag.targetX;
    const ey = b.y + ry - drag.targetY;
    const vpx = b.vx - b.spin * ry;
    const vpy = b.vy + b.spin * rx;
    const k11 = b.invMass + b.invInertia * ry * ry;
    const k12 = -b.invInertia * rx * ry;
    const k22 = b.invMass + b.invInertia * rx * rx;
    const det = k11 * k22 - k12 * k12 || 1;
    const dvx = -vpx - (ex * GRAB_ERP) / dt;
    const dvy = -vpy - (ey * GRAB_ERP) / dt;
    let px = (k22 * dvx - k12 * dvy) / det;
    let py = (-k12 * dvx + k11 * dvy) / det;
    const maxImp = (dt * 60000) / b.invMass;
    const m = Math.hypot(px, py);
    if (m > maxImp) {
      px *= maxImp / m;
      py *= maxImp / m;
    }
    b.vx += px * b.invMass;
    b.vy += py * b.invMass;
    b.spin += b.invInertia * (rx * py - ry * px);
    b.spin *= 0.96;
  }

  function step(dt: number) {
    for (const b of bodies) {
      if (b.asleep) continue;
      b.vy += GRAVITY * dt;
      b.spin *= 0.998;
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
      if (sp > 4000) {
        b.vx *= 4000 / sp;
        b.vy *= 4000 / sp;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.angle += b.spin * dt;
      if (drag?.body !== b && sp < SLEEP_V && Math.abs(b.spin) < SLEEP_W) {
        b.stillTime += dt;
        if (b.stillTime > SLEEP_TIME) {
          b.asleep = true;
          b.vx = 0;
          b.vy = 0;
          b.spin = 0;
        }
      } else b.stillTime = 0;
    }
  }

  function render(now: number) {
    ctx.clearRect(0, 0, width, height);

    let a = 1;
    let e = 1;
    let o = { x: 0, y: 0 };
    if (homing) {
      a = clamp((now - homing.start) / homing.dur, 0, 1);
      e = Math.pow(clamp(a / HOME_FLIGHT, 0, 1), 2.4);
      o = homing.origin();
    }

    for (const b of bodies) {
      let x = b.x;
      let y = b.y;
      let ang = b.angle;
      let lift = drag?.body === b ? 1 : 0;
      let edge = 1;
      const f = homing?.from.get(b);
      if (homing && f) {
        x = f.x + (o.x + b.homeX - f.x) * e;
        y = f.y + (o.y + b.homeY - f.y) * e;
        let da = (0 - f.angle) % (Math.PI * 2);
        if (da > Math.PI) da -= Math.PI * 2;
        if (da < -Math.PI) da += Math.PI * 2;
        ang = f.angle + da * e;
        edge = a < HOME_FLIGHT ? 1 : (1 - a) / (1 - HOME_FLIGHT);
        lift = edge;
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(ang);
      // Shadow offsets are in device px and ignore rotation, so the light stays top-left.
      const resting = homing ? 0 : 1;
      const k = (lo: number, hi: number) => (lo * resting * (1 - lift) + hi * lift) * dpr;
      ctx.shadowColor = `rgba(40,30,20,${(0.22 * resting * (1 - lift) + 0.26 * lift).toFixed(3)})`;
      ctx.shadowBlur = k(6, 18);
      ctx.shadowOffsetX = k(2.5, 9);
      ctx.shadowOffsetY = k(4, 14);
      ctx.fillStyle = colors.fill;
      ctx.fill(b.path, "evenodd");
      ctx.shadowColor = "transparent";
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
    if (bodies.length && (drag || homingActive || bodies.some((b) => !b.asleep))) requestAnimationFrame(loop);
    else running = false;
  }

  function kick() {
    if (running) return;
    running = true;
    last = performance.now();
    requestAnimationFrame(loop);
  }

  function pick(x: number, y: number) {
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i];
      const dx = x - b.x;
      const dy = y - b.y;
      if (dx * dx + dy * dy > (b.bound + 8) ** 2) continue;
      const c = Math.cos(b.angle);
      const s = Math.sin(b.angle);
      const lx = c * dx + s * dy;
      const ly = -s * dx + c * dy;
      if (hit.isPointInPath(b.path, lx, ly, "evenodd")) return { b, lx, ly };
      for (const q of b.circles)
        if ((lx - q.x) ** 2 + (ly - q.y) ** 2 < (b.radius + 6) ** 2) return { b, lx, ly };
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
      drag = {
        body: p.b,
        anchorX: p.lx,
        anchorY: p.ly,
        targetX: e.clientX,
        targetY: e.clientY,
        pointerId: e.pointerId,
      };
      bodies.push(...bodies.splice(bodies.indexOf(p.b), 1));
      document.documentElement.classList.add("laser-dragging");
      kick();
    },
    { passive: false },
  );
  addEventListener("pointermove", (e) => {
    if (drag && e.pointerId === drag.pointerId) {
      drag.targetX = e.clientX;
      drag.targetY = e.clientY;
      return;
    }
    if (e.pointerType === "mouse" && bodies.length && !homing) {
      document.documentElement.classList.toggle("laser-grabbable", !!pick(e.clientX, e.clientY));
    }
  });
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag = null;
    document.documentElement.classList.remove("laser-dragging");
    kick();
  };
  addEventListener("pointerup", release);
  addEventListener("pointercancel", release);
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
    home(ms: number, origin: () => Pt) {
      if (!bodies.length) return;
      drag = null;
      document.documentElement.classList.remove("laser-dragging", "laser-grabbable");
      homing = {
        start: performance.now(),
        dur: ms,
        origin,
        from: new Map(bodies.map((b) => [b, { x: b.x, y: b.y, angle: b.angle }])),
      };
      kick();
    },
    clear() {
      bodies.length = 0;
      homing = null;
      drag = null;
      ctx.clearRect(0, 0, width, height);
    },
    setObstacles(rects: Rect[]) {
      // Letters already under a newly parked machine pass through it rather than being shoved.
      if (!obstacles.length && rects.length) for (const b of bodies) b.ghost = true;
      obstacles = rects;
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
