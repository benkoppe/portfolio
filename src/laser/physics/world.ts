/**
 * Pure 2D rigid-body simulation in viewport px. Each letter collides as a thin band of equal
 * circles just inside its outline, solved with adaptive substeps, sequential impulses, and sleeping.
 */
import { context2d } from "../canvas";
import { clamp, lerp, rotate, toLocal, type Point, type Rect } from "../geometry";
import {
  collectObstacleContacts,
  collectPairContacts,
  collectWallContacts,
  nearRect,
  solveContact,
  type Contact,
} from "./contacts";
import { buildShape, type Cutout, type Shape } from "./shape";

export interface BodyPose {
  x: number;
  y: number;
  angle: number;
}

export interface Body extends BodyPose {
  readonly shape: Shape;
  /** Center of mass relative to the origin passed to `add()`. */
  readonly home: Point;
  vx: number;
  vy: number;
  spin: number;
  asleep: boolean;
  stillTime: number;
  /** Passes through obstacles until clear of them, since pieces spawn under the head. */
  ghost: boolean;
}

interface MotionSample {
  /** World position of the grabbed pin point on the body (free of pendulum wobble). */
  pinX: number;
  pinY: number;
  angle: number;
  t: number;
}

interface DragState {
  readonly body: Body;
  /** Grabbed point in the body's local frame. */
  readonly anchor: Point;
  readonly pointerId: number;
  /** Cursor position at the start of the current frame. */
  from: Point;
  target: Point;
  elapsed: number;
  trail: MotionSample[];
}

const GRAVITY = 2600;
const MIN_SUBSTEPS = 3;
const MAX_SUBSTEPS = 64;
/**
 * Furthest a body may travel in one substep as a fraction of its circle radius, so fast letters
 * cannot tunnel through another letter's thin boundary band and lodge inside.
 */
const MAX_SUBSTEP_TRAVEL = 1;
const SPIN_KEPT_PER_S = 0.998 ** 180;
/**
 * Air resistance on a held letter's swing about the grabbed pin:
 * `(SWING_DAMPING + SWING_DRAG * |spin|) * spin` per second, so fast whirls die quickly while
 * gentle swings linger.
 */
const SWING_DAMPING = 3.5;
const SWING_DRAG = 2;
const SOLVER_ITERATIONS = 10;
const SLEEP_LINEAR_SPEED = 14;
const SLEEP_ANGULAR_SPEED = 0.12;
const SLEEP_DELAY_S = 0.6;
const MAX_SPEED = 4000;
const PICK_BOUND_PAD_PX = 8;
const PICK_CIRCLE_PAD_PX = 6;

/** Body-motion history kept while dragging to preserve flings across silent release frames. */
const THROW_HISTORY_S = 0.12;
const RELEASE_GRACE_S = 0.05;
const THROW_WINDOW_S = 0.045;
const THROW_IDLE_SPEED = 120;

function wake(body: Body) {
  body.asleep = false;
  body.stillTime = 0;
}

function maxPointSpeed(body: Body): number {
  return Math.hypot(body.vx, body.vy) + Math.abs(body.spin) * body.shape.bound;
}

function pinWorld(body: Body, anchor: Point): Point {
  const offset = rotate(anchor, Math.cos(body.angle), Math.sin(body.angle));
  return { x: body.x + offset.x, y: body.y + offset.y };
}

/**
 * Computes the pin's release velocity from recent body-pin positions, ignoring a brief stationary
 * tail (such as a silent frame on high-refresh displays or the pause while lifting off a button).
 */
function releaseVelocity(
  trail: readonly MotionSample[],
): { pinVx: number; pinVy: number; spin: number } | null {
  if (trail.length < 2) return null;
  const latest = trail[trail.length - 1];

  let endIndex = trail.length - 1;
  while (endIndex > 0) {
    const curr = trail[endIndex];
    const prev = trail[endIndex - 1];
    if (latest.t - prev.t > RELEASE_GRACE_S) break;
    const segDt = curr.t - prev.t;
    if (segDt <= 0) {
      endIndex--;
      continue;
    }
    const segSpeed = Math.hypot(curr.pinX - prev.pinX, curr.pinY - prev.pinY) / segDt;
    if (segSpeed >= THROW_IDLE_SPEED) break;
    endIndex--;
  }

  const end = trail[endIndex];
  const targetStartTime = end.t - THROW_WINDOW_S;
  let startIndex = endIndex;
  while (startIndex > 0 && trail[startIndex].t > targetStartTime) {
    startIndex--;
  }
  const start = trail[startIndex];
  const span = end.t - start.t;
  if (span <= 1e-4) return null;

  return {
    pinVx: (end.pinX - start.pinX) / span,
    pinVy: (end.pinY - start.pinY) / span,
    spin: (end.angle - start.angle) / span,
  };
}

export class PhysicsWorld {
  readonly bodies: Body[] = [];
  width = 0;
  height = 0;
  drag: DragState | null = null;

  private obstacles: Rect[] = [];
  private readonly hitCtx = context2d(document.createElement("canvas"));

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    for (const body of this.bodies) {
      const margin = body.shape.bound * 0.3;
      body.x = clamp(body.x, margin, Math.max(margin, width - margin));
      wake(body);
    }
  }

  add(cutout: Cutout, origin: Point, step: number): boolean {
    const built = buildShape(cutout, step, this.hitCtx);
    if (!built) return false;
    const { shape, centroid } = built;
    this.bodies.push({
      shape,
      home: centroid,
      x: centroid.x + origin.x,
      y: centroid.y + origin.y,
      angle: 0,
      vx: (Math.random() - 0.5) * 70,
      vy: -90 - Math.random() * 70,
      spin: (Math.random() - 0.5) * 2.2,
      asleep: false,
      stillTime: 0,
      ghost: true,
    });
    return true;
  }

  setObstacles(rects: Rect[]): boolean {
    // Letters already under a newly parked machine pass through it rather than being shoved.
    if (!this.obstacles.length && rects.length) {
      for (const body of this.bodies) body.ghost = true;
    }
    this.obstacles = rects;
    let wokeAny = false;
    for (const body of this.bodies) {
      if (body.asleep && rects.some((rect) => nearRect(body, rect))) {
        wake(body);
        wokeAny = true;
      }
    }
    return wokeAny;
  }

  pick(x: number, y: number): { body: Body; anchor: Point } | null {
    const point: Point = { x, y };
    for (let i = this.bodies.length - 1; i >= 0; i--) {
      const body = this.bodies[i];
      const dx = x - body.x;
      const dy = y - body.y;
      const boundPad = body.shape.bound + PICK_BOUND_PAD_PX;
      if (dx * dx + dy * dy > boundPad * boundPad) continue;

      const local = toLocal(body, Math.cos(body.angle), Math.sin(body.angle), point);
      if (this.hitCtx.isPointInPath(body.shape.path, local.x, local.y, "evenodd")) {
        return { body, anchor: local };
      }
      const circlePadSq = (body.shape.radius + PICK_CIRCLE_PAD_PX) ** 2;
      for (const circle of body.shape.circles) {
        const cx = local.x - circle.x;
        const cy = local.y - circle.y;
        if (cx * cx + cy * cy < circlePadSq) return { body, anchor: local };
      }
    }
    return null;
  }

  startDrag(body: Body, anchor: Point, pointerId: number, at: Point) {
    const pin = pinWorld(body, anchor);
    this.drag = {
      body,
      anchor,
      pointerId,
      from: { ...at },
      target: { ...at },
      elapsed: 0,
      trail: [{ pinX: pin.x, pinY: pin.y, angle: body.angle, t: 0 }],
    };
    const index = this.bodies.indexOf(body);
    if (index >= 0) {
      this.bodies.splice(index, 1);
      this.bodies.push(body);
    }
  }

  moveDrag(pointerId: number, at: Point): boolean {
    if (!this.drag || this.drag.pointerId !== pointerId) return false;
    this.drag.target = { ...at };
    return true;
  }

  endDrag(pointerId: number): boolean {
    if (!this.drag || this.drag.pointerId !== pointerId) return false;
    const { body, anchor, trail } = this.drag;
    this.drag = null;
    const velocity = releaseVelocity(trail);
    if (velocity && Math.hypot(velocity.pinVx, velocity.pinVy) >= THROW_IDLE_SPEED) {
      const offset = rotate(anchor, Math.cos(body.angle), Math.sin(body.angle));
      let vx = velocity.pinVx + velocity.spin * offset.y;
      let vy = velocity.pinVy - velocity.spin * offset.x;
      const speed = Math.hypot(vx, vy);
      if (speed > MAX_SPEED) {
        const scale = MAX_SPEED / speed;
        vx *= scale;
        vy *= scale;
      }
      body.vx = vx;
      body.vy = vy;
      body.spin = velocity.spin;
    }
    wake(body);
    return true;
  }

  cancelDrag() {
    this.drag = null;
  }

  snapshotPoses(): Map<Body, BodyPose> {
    const map = new Map<Body, BodyPose>();
    for (const body of this.bodies) {
      map.set(body, { x: body.x, y: body.y, angle: body.angle });
    }
    return map;
  }

  clear() {
    this.bodies.length = 0;
    this.drag = null;
  }

  isActive(): boolean {
    return this.bodies.length > 0 && (this.drag !== null || this.bodies.some((body) => !body.asleep));
  }

  stepFrame(dt: number) {
    if (dt <= 0) {
      if (this.drag) this.drag.from = this.drag.target;
      return;
    }
    const substeps = this.substepsFor(dt);
    const subDt = dt / substeps;
    for (let i = 0; i < substeps; i++) {
      const dragTarget = this.drag ? lerp(this.drag.from, this.drag.target, (i + 1) / substeps) : null;
      this.stepSubstep(subDt, dragTarget);
    }
    if (this.drag) {
      this.drag.from = this.drag.target;
      this.drag.elapsed += dt;
      const { body, anchor, trail, elapsed } = this.drag;
      const pin = pinWorld(body, anchor);
      trail.push({ pinX: pin.x, pinY: pin.y, angle: body.angle, t: elapsed });
      const cutoff = elapsed - THROW_HISTORY_S;
      while (trail.length > 2 && trail[1].t < cutoff) trail.shift();
    }
  }

  private substepsFor(dt: number): number {
    let substeps = MIN_SUBSTEPS;
    for (const body of this.bodies) {
      if (body.asleep) continue;
      let travel = maxPointSpeed(body) * dt;
      if (this.drag?.body === body) {
        travel = Math.max(
          travel,
          Math.hypot(this.drag.target.x - this.drag.from.x, this.drag.target.y - this.drag.from.y),
        );
      }
      substeps = Math.max(substeps, Math.ceil(travel / (MAX_SUBSTEP_TRAVEL * body.shape.radius)));
    }
    return Math.min(substeps, MAX_SUBSTEPS);
  }

  /**
   * Holds the dragged letter by a pin at the grabbed point, moving it toward `target` by the end
   * of the substep. Capped like any other substep so blocked letters push rather than tunnel.
   */
  private applyPinConstraint(drag: DragState, dt: number, target: Point) {
    const body = drag.body;
    wake(body);

    const offset = rotate(drag.anchor, Math.cos(body.angle), Math.sin(body.angle));
    const pinVx = body.vx - body.spin * offset.y;
    const pinVy = body.vy + body.spin * offset.x;

    // Damp swing about the pin while preserving the pin's linear velocity.
    body.spin /= 1 + dt * (SWING_DAMPING + SWING_DRAG * Math.abs(body.spin));
    body.vx = pinVx + body.spin * offset.y;
    body.vy = pinVy - body.spin * offset.x;

    let errX = body.x + offset.x - target.x;
    let errY = body.y + offset.y - target.y;
    const gap = Math.hypot(errX, errY);
    const maxReach = MAX_SUBSTEP_TRAVEL * body.shape.radius;
    if (gap > maxReach) {
      errX *= maxReach / gap;
      errY *= maxReach / gap;
    }

    const { invMass, invInertia } = body.shape;
    const k11 = invMass + invInertia * offset.y * offset.y;
    const k12 = -invInertia * offset.x * offset.y;
    const k22 = invMass + invInertia * offset.x * offset.x;
    const det = k11 * k22 - k12 * k12 || 1;
    const dvx = -pinVx - errX / dt;
    const dvy = -pinVy - errY / dt;
    const impulseX = (k22 * dvx - k12 * dvy) / det;
    const impulseY = (-k12 * dvx + k11 * dvy) / det;

    body.vx += impulseX * invMass;
    body.vy += impulseY * invMass;
    body.spin += invInertia * (offset.x * impulseY - offset.y * impulseX);
  }

  private stepSubstep(dt: number, dragTarget: Point | null) {
    for (const body of this.bodies) {
      if (body.asleep) continue;
      body.vy += GRAVITY * dt;
      body.spin *= SPIN_KEPT_PER_S ** dt;
    }

    if (this.drag && dragTarget) this.applyPinConstraint(this.drag, dt, dragTarget);

    const contacts: Contact[] = [];
    for (const body of this.bodies) {
      if (body.asleep) continue;
      collectWallContacts(body, this.width, this.height, dt, contacts);
      collectObstacleContacts(body, this.obstacles, dt, contacts);
    }

    const canWake = (mover: Body) =>
      this.drag?.body === mover || maxPointSpeed(mover) > SLEEP_LINEAR_SPEED * 2;
    for (let i = 0; i < this.bodies.length; i++) {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const a = this.bodies[i];
        const b = this.bodies[j];
        if (a.asleep && b.asleep) continue;
        collectPairContacts(a, b, dt, contacts, canWake, wake);
      }
    }

    for (let iter = 0; iter < SOLVER_ITERATIONS; iter++) {
      for (const contact of contacts) solveContact(contact);
    }

    for (const body of this.bodies) {
      if (body.asleep) continue;
      const speed = Math.hypot(body.vx, body.vy);
      // The held letter tracks the cursor at any speed.
      if (speed > MAX_SPEED && this.drag?.body !== body) {
        const scale = MAX_SPEED / speed;
        body.vx *= scale;
        body.vy *= scale;
      }
      body.x += body.vx * dt;
      body.y += body.vy * dt;
      body.angle += body.spin * dt;

      if (
        this.drag?.body !== body &&
        speed < SLEEP_LINEAR_SPEED &&
        Math.abs(body.spin) < SLEEP_ANGULAR_SPEED
      ) {
        body.stillTime += dt;
        if (body.stillTime > SLEEP_DELAY_S) {
          body.asleep = true;
          body.vx = 0;
          body.vy = 0;
          body.spin = 0;
        }
      } else {
        body.stillTime = 0;
      }
    }
  }
}
