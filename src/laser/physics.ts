/**
 * Each letter collides as a band of equal circles just inside its outline, which handles
 * concave glyphs and keeps contacts cheap. Sequential impulses with friction, Baumgarte
 * correction, substeps and sleeping, in viewport px.
 */
import { context2d } from "./canvas";
import { clamp, type Pt, type Rect } from "./geometry";

/** A piece of the sheet, relative to the origin it is added with. */
export interface Cutout {
  path: Path2D;
  bbox: Rect;
}

/** Fixed once a body is built. Everything is in the body's local frame, centred on its mass. */
interface Shape {
  readonly path: Path2D;
  readonly radius: number;
  readonly circles: readonly Pt[];
  readonly hash: ReadonlyMap<number, readonly number[]>;
  readonly cell: number;
  readonly bound: number;
  readonly invMass: number;
  readonly invInertia: number;
}

interface Body {
  readonly shape: Shape;
  /** Where the piece was cut from, relative to the origin passed to `add`. */
  readonly home: Pt;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  spin: number;
  asleep: boolean;
  stillTime: number;
  /** Passes through obstacles until clear of them, since pieces are born under the head. */
  ghost: boolean;
}

interface Placement {
  x: number;
  y: number;
  angle: number;
}

/** One body's part in a contact. A static side, a wall or obstacle, has no body and no give. */
interface ContactSide {
  readonly body: Body | null;
  /** From the body's centre to the contact point. */
  readonly offset: Pt;
  readonly invMass: number;
  readonly invInertia: number;
}

interface BodySide extends ContactSide {
  readonly body: Body;
}

interface Contact {
  readonly a: BodySide;
  readonly b: ContactSide;
  /** Points from b towards a. */
  readonly normal: Pt;
  readonly normalMass: number;
  readonly tangentMass: number;
  readonly bias: number;
  normalImpulse: number;
  tangentImpulse: number;
}

interface Drag {
  readonly body: Body;
  /** The grabbed point, in the body's local frame. */
  readonly anchor: Pt;
  readonly pointerId: number;
  /** Where the cursor was when the current frame began. */
  from: Pt;
  target: Pt;
}

interface Homing {
  readonly start: number;
  readonly dur: number;
  readonly origin: () => Pt;
  readonly from: ReadonlyMap<Body, Placement>;
}

export interface PhysicsOptions {
  /** A viewport-sized canvas the caller has placed on the page. */
  ctx: CanvasRenderingContext2D;
  colors: { fill: string; edge: string };
  /** Asks the caller to call `frame` on the next animation frame. */
  requestFrame: () => void;
  /** Removes every listener the simulation adds when aborted. */
  signal: AbortSignal;
}

export interface Physics {
  /** Steps and draws one animation frame. Only call it after `requestFrame`. */
  frame(now: number): void;
  add(cutout: Cutout, origin: Pt, step: number): void;
  /** Flies every piece back to its hole over `ms`. `origin` is re-read since the page may scroll. */
  home(ms: number, origin: () => Pt): void;
  clear(): void;
  setObstacles(rects: Rect[]): void;
}

const GRAVITY = 2600;
const MIN_SUBSTEPS = 3;
const MAX_SUBSTEPS = 64;
/**
 * The furthest a body may move in one substep, as a fraction of its circle radius. Collisions are
 * only checked between substeps, so a faster body skips the thin band of circles along an outline
 * and lodges inside the other letter, where nothing pushes it out.
 */
const MAX_SUBSTEP_TRAVEL = 1;
const SPIN_KEPT_PER_S = 0.998 ** 180;
/**
 * Air resistance on a held letter's swing about the grabbed point, slowing it by
 * (SWING_DAMPING + SWING_DRAG * |spin|) * spin per second, so fast whirls die quickly and gentle
 * swings linger.
 */
const SWING_DAMPING = 3.5;
const SWING_DRAG = 2;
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

const MAX_SPEED = 4000;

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

const STATIC_SIDE: ContactSide = { body: null, offset: { x: 0, y: 0 }, invMass: 0, invInertia: 0 };

function bodySide(body: Body, px: number, py: number): BodySide {
  return {
    body,
    offset: { x: px - body.x, y: py - body.y },
    invMass: body.asleep ? 0 : body.shape.invMass,
    invInertia: body.asleep ? 0 : body.shape.invInertia,
  };
}

function pointVelocity({ body, offset }: ContactSide): Pt {
  if (!body) return { x: 0, y: 0 };
  return { x: body.vx - body.spin * offset.y, y: body.vy + body.spin * offset.x };
}

const key = (ix: number, iy: number) => (ix + 2048) * 4096 + (iy + 2048);

export function createPhysics({ ctx, colors, requestFrame, signal }: PhysicsOptions): Physics {
  const hit = context2d(document.createElement("canvas"));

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
    ctx.canvas.width = Math.round(width * dpr);
    ctx.canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const b of bodies) {
      b.x = clamp(b.x, b.shape.bound * 0.3, Math.max(b.shape.bound * 0.3, width - b.shape.bound * 0.3));
      wake(b);
    }
    render(performance.now());
    kick();
  }
  addEventListener("resize", resize, { signal });
  resize();

  function wake(b: Body) {
    b.asleep = false;
    b.stillTime = 0;
  }

  function add({ path, bbox: bb }: Cutout, origin: Pt, step: number) {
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
      shape: {
        path: local,
        radius: r,
        circles,
        hash,
        cell,
        bound,
        invMass: 1 / mass,
        invInertia: 1 / inertia,
      },
      home: { x: cx, y: cy },
      x: cx + origin.x,
      y: cy + origin.y,
      angle: 0,
      vx: (Math.random() - 0.5) * 70,
      vy: -90 - Math.random() * 70,
      spin: (Math.random() - 0.5) * 2.2,
      asleep: false,
      stillTime: 0,
      ghost: true,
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
    const sa = bodySide(a, px, py);
    const sb = b ? bodySide(b, px, py) : STATIC_SIDE;
    const rnA = sa.offset.x * ny - sa.offset.y * nx;
    const rnB = sb.offset.x * ny - sb.offset.y * nx;
    const kN = sa.invMass + sb.invMass + sa.invInertia * rnA * rnA + sb.invInertia * rnB * rnB;
    if (kN <= 0) return;
    const tx = -ny;
    const ty = nx;
    const rtA = sa.offset.x * ty - sa.offset.y * tx;
    const rtB = sb.offset.x * ty - sb.offset.y * tx;
    const kT = sa.invMass + sb.invMass + sa.invInertia * rtA * rtA + sb.invInertia * rtB * rtB;
    const va = pointVelocity(sa);
    const vb = pointVelocity(sb);
    const vn = (va.x - vb.x) * nx + (va.y - vb.y) * ny;
    const bias =
      Math.min(MAX_BIAS, (Math.max(0, pen - SLOP) * BETA) / dt) + (vn < -80 ? -RESTITUTION * vn : 0);
    cs.push({
      a: sa,
      b: sb,
      normal: { x: nx, y: ny },
      normalMass: 1 / kN,
      tangentMass: kT > 0 ? 1 / kT : 0,
      bias,
      normalImpulse: 0,
      tangentImpulse: 0,
    });
  }

  function walls(b: Body, cs: Contact[], dt: number) {
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const r = b.shape.radius;
    if (b.y + b.shape.bound < height && b.x - b.shape.bound > 0 && b.x + b.shape.bound < width) return;
    for (const p of b.shape.circles) {
      const x = b.x + c * p.x - s * p.y;
      const y = b.y + s * p.x + c * p.y;
      if (y + r > height) contact(cs, b, null, 0, -1, x, y + r, y + r - height, dt);
      if (x - r < 0) contact(cs, b, null, 1, 0, x - r, y, r - x, dt);
      if (x + r > width) contact(cs, b, null, -1, 0, x + r, y, x + r - width, dt);
    }
  }

  const nearRect = (b: Body, o: Rect) =>
    b.x + b.shape.bound > o.x0 &&
    b.x - b.shape.bound < o.x1 &&
    b.y + b.shape.bound > o.y0 &&
    b.y - b.shape.bound < o.y1;

  function boxes(b: Body, cs: Contact[], dt: number) {
    const near = obstacles.filter((o) => nearRect(b, o));
    if (!near.length) {
      b.ghost = false;
      return;
    }
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const r = b.shape.radius;
    let touching = false;
    for (const p of b.shape.circles) {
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
    if (Math.hypot(a.x - b.x, a.y - b.y) > a.shape.bound + b.shape.bound) return;
    if (a.shape.circles.length > b.shape.circles.length) [a, b] = [b, a];
    const speed = (q: Body) => Math.hypot(q.vx, q.vy) + Math.abs(q.spin) * q.shape.bound;
    if (a.asleep && !b.asleep && speed(b) > SLEEP_V * 2) wake(a);
    if (b.asleep && !a.asleep && speed(a) > SLEEP_V * 2) wake(b);
    const ca = Math.cos(a.angle);
    const sa = Math.sin(a.angle);
    const cb = Math.cos(b.angle);
    const sb = Math.sin(b.angle);
    const rr = a.shape.radius + b.shape.radius;
    for (const p of a.shape.circles) {
      const wx = a.x + ca * p.x - sa * p.y;
      const wy = a.y + sa * p.x + ca * p.y;
      const dx = wx - b.x;
      const dy = wy - b.y;
      const lx = cb * dx + sb * dy;
      const ly = -sb * dx + cb * dy;
      const ix = Math.floor(lx / b.shape.cell);
      const iy = Math.floor(ly / b.shape.cell);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oy = -1; oy <= 1; oy++) {
          const list = b.shape.hash.get(key(ix + ox, iy + oy));
          if (!list) continue;
          for (const i of list) {
            const q = b.shape.circles[i];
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
              wx - nx * (a.shape.radius - pen / 2),
              wy - ny * (a.shape.radius - pen / 2),
              pen,
              dt,
            );
          }
        }
      }
    }
  }

  function solve(c: Contact) {
    const { a, b, normal } = c;
    const apply = (px: number, py: number) => {
      a.body.vx += px * a.invMass;
      a.body.vy += py * a.invMass;
      a.body.spin += a.invInertia * (a.offset.x * py - a.offset.y * px);
      if (b.body) {
        b.body.vx -= px * b.invMass;
        b.body.vy -= py * b.invMass;
        b.body.spin -= b.invInertia * (b.offset.x * py - b.offset.y * px);
      }
    };
    const relativeVelocity = (): Pt => {
      const va = pointVelocity(a);
      const vb = pointVelocity(b);
      return { x: va.x - vb.x, y: va.y - vb.y };
    };
    let v = relativeVelocity();
    const vn = v.x * normal.x + v.y * normal.y;
    let l = -(vn - c.bias) * c.normalMass;
    const old = c.normalImpulse;
    c.normalImpulse = Math.max(0, old + l);
    l = c.normalImpulse - old;
    apply(l * normal.x, l * normal.y);

    v = relativeVelocity();
    const tx = -normal.y;
    const ty = normal.x;
    const vt = v.x * tx + v.y * ty;
    const max = FRICTION * c.normalImpulse;
    const oldT = c.tangentImpulse;
    c.tangentImpulse = clamp(oldT - vt * c.tangentMass, -max, max);
    const lt = c.tangentImpulse - oldT;
    apply(lt * tx, lt * ty);
  }

  /**
   * The cursor holds the letter by a pin at the grabbed point, which moves to `target` by the end
   * of the substep. The move is capped like any other substep, so a letter blocked by another
   * pushes against it instead of jumping through.
   */
  function pin(dt: number, target: Pt | null) {
    if (!drag || !target) return;
    const b = drag.body;
    wake(b);
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    const rx = c * drag.anchor.x - s * drag.anchor.y;
    const ry = s * drag.anchor.x + c * drag.anchor.y;
    const vpx = b.vx - b.spin * ry;
    const vpy = b.vy + b.spin * rx;
    // Slow the swing about the pin, keeping the pin's velocity. Slowing the spin about the centre
    // would move the pin, and the pin would put the spin straight back.
    b.spin /= 1 + dt * (SWING_DAMPING + SWING_DRAG * Math.abs(b.spin));
    b.vx = vpx + b.spin * ry;
    b.vy = vpy - b.spin * rx;
    let ex = b.x + rx - target.x;
    let ey = b.y + ry - target.y;
    const gap = Math.hypot(ex, ey);
    const reach = MAX_SUBSTEP_TRAVEL * b.shape.radius;
    if (gap > reach) {
      ex *= reach / gap;
      ey *= reach / gap;
    }
    const k11 = b.shape.invMass + b.shape.invInertia * ry * ry;
    const k12 = -b.shape.invInertia * rx * ry;
    const k22 = b.shape.invMass + b.shape.invInertia * rx * rx;
    const det = k11 * k22 - k12 * k12 || 1;
    const dvx = -vpx - ex / dt;
    const dvy = -vpy - ey / dt;
    const px = (k22 * dvx - k12 * dvy) / det;
    const py = (-k12 * dvx + k11 * dvy) / det;
    b.vx += px * b.shape.invMass;
    b.vy += py * b.shape.invMass;
    b.spin += b.shape.invInertia * (rx * py - ry * px);
  }

  function step(dt: number, dragTarget: Pt | null) {
    for (const b of bodies) {
      if (b.asleep) continue;
      b.vy += GRAVITY * dt;
      b.spin *= SPIN_KEPT_PER_S ** dt;
    }
    pin(dt, dragTarget);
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
      // The held letter follows the cursor however fast it moves.
      if (sp > MAX_SPEED && drag?.body !== b) {
        b.vx *= MAX_SPEED / sp;
        b.vy *= MAX_SPEED / sp;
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
        x = f.x + (o.x + b.home.x - f.x) * e;
        y = f.y + (o.y + b.home.y - f.y) * e;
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
      ctx.fill(b.shape.path, "evenodd");
      ctx.shadowColor = "transparent";
      if (edge > 0) {
        ctx.globalAlpha = edge;
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = colors.edge;
        ctx.stroke(b.shape.path);
      }
      ctx.restore();
    }
  }

  function substepsFor(dt: number) {
    let substeps = MIN_SUBSTEPS;
    for (const b of bodies) {
      if (b.asleep) continue;
      let travel = (Math.hypot(b.vx, b.vy) + Math.abs(b.spin) * b.shape.bound) * dt;
      if (drag?.body === b)
        travel = Math.max(travel, Math.hypot(drag.target.x - drag.from.x, drag.target.y - drag.from.y));
      substeps = Math.max(substeps, Math.ceil(travel / (MAX_SUBSTEP_TRAVEL * b.shape.radius)));
    }
    return Math.min(substeps, MAX_SUBSTEPS);
  }

  /** Spreads the cursor's movement since the last frame evenly over the frame's substeps. */
  function cursorAt({ from, target }: Drag, fraction: number): Pt {
    return { x: from.x + (target.x - from.x) * fraction, y: from.y + (target.y - from.y) * fraction };
  }

  function frame(now: number) {
    const dt = Math.min(1 / 30, (now - last) / 1000);
    last = now;
    if (!homing && dt > 0) {
      const substeps = substepsFor(dt);
      for (let i = 0; i < substeps; i++) step(dt / substeps, drag && cursorAt(drag, (i + 1) / substeps));
    }
    if (drag) drag.from = drag.target;
    render(now);
    const homingActive = homing && now - homing.start < homing.dur;
    if (bodies.length && (drag || homingActive || bodies.some((b) => !b.asleep))) requestFrame();
    else running = false;
  }

  function kick() {
    if (running) return;
    running = true;
    last = performance.now();
    requestFrame();
  }

  function pick(x: number, y: number): { body: Body; anchor: Pt } | null {
    for (let i = bodies.length - 1; i >= 0; i--) {
      const b = bodies[i];
      const dx = x - b.x;
      const dy = y - b.y;
      if (dx * dx + dy * dy > (b.shape.bound + 8) ** 2) continue;
      const c = Math.cos(b.angle);
      const s = Math.sin(b.angle);
      const lx = c * dx + s * dy;
      const ly = -s * dx + c * dy;
      if (hit.isPointInPath(b.shape.path, lx, ly, "evenodd")) return { body: b, anchor: { x: lx, y: ly } };
      for (const q of b.shape.circles)
        if ((lx - q.x) ** 2 + (ly - q.y) ** 2 < (b.shape.radius + 6) ** 2)
          return { body: b, anchor: { x: lx, y: ly } };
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
        body: p.body,
        anchor: p.anchor,
        pointerId: e.pointerId,
        from: { x: e.clientX, y: e.clientY },
        target: { x: e.clientX, y: e.clientY },
      };
      bodies.push(...bodies.splice(bodies.indexOf(p.body), 1));
      document.documentElement.classList.add("laser-dragging");
      kick();
    },
    { passive: false, signal },
  );
  addEventListener(
    "pointermove",
    (e) => {
      if (drag && e.pointerId === drag.pointerId) {
        drag.target = { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.pointerType === "mouse" && bodies.length && !homing) {
        document.documentElement.classList.toggle("laser-grabbable", !!pick(e.clientX, e.clientY));
      }
    },
    { signal },
  );
  const release = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag = null;
    document.documentElement.classList.remove("laser-dragging");
    kick();
  };
  addEventListener("pointerup", release, { signal });
  addEventListener("pointercancel", release, { signal });
  addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      if (t && !homing && pick(t.clientX, t.clientY)) e.preventDefault();
    },
    { passive: false, signal },
  );

  return {
    frame,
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
