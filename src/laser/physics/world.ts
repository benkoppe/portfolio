import { context2d } from "../canvas";
import { clamp, lerp, rotate, toLocal, type Point, type Rect } from "../geometry";
import {
  collectObstacleContacts,
  collectPairContacts,
  collectWallContacts,
  nearRect,
  solveContacts,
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
  readonly home: Point;
  vx: number;
  vy: number;
  spin: number;
  asleep: boolean;
  stillTime: number;
  ghost: boolean;
}

interface MotionSample {
  pinX: number;
  pinY: number;
  angle: number;
  t: number;
}

interface DragState {
  readonly body: Body;
  readonly anchor: Point;
  readonly pointerId: number;
  from: Point;
  target: Point;
  elapsed: number;
  trail: MotionSample[];
}

const SIM = {
  gravity: 2100,
  maxSpeed: 2800,
  maxSpin: 30,
  minSubsteps: 3,
  maxSubsteps: 128,
  maxSubstepTravel: 0.5,
  iterations: 16,
  spinKeptPerS: 0.998 ** 180,
  swingDamping: 3.5,
  swingDrag: 2,
  sleepSpeed: 14,
  sleepSpin: 0.12,
  sleepDelay: 0.6,
};

const THROW = {
  history: 0.12,
  grace: 0.05,
  window: 0.045,
  idleSpeed: 120,
};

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
      this.wake(body);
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
    if (!this.obstacles.length && rects.length) {
      for (const body of this.bodies) body.ghost = true;
    }
    this.obstacles = rects;
    let wokeAny = false;
    for (const body of this.bodies) {
      if (body.asleep && rects.some((rect) => nearRect(body, rect))) {
        this.wake(body);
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
      const boundPad = body.shape.bound + 8;
      if (dx * dx + dy * dy > boundPad * boundPad) continue;

      const local = toLocal(body, Math.cos(body.angle), Math.sin(body.angle), point);
      if (this.hitCtx.isPointInPath(body.shape.path, local.x, local.y, "evenodd")) {
        return { body, anchor: local };
      }
      const circlePadSq = (body.shape.radius + 6) ** 2;
      for (const circle of body.shape.circles) {
        const cx = local.x - circle.x;
        const cy = local.y - circle.y;
        if (cx * cx + cy * cy < circlePadSq) return { body, anchor: local };
      }
    }
    return null;
  }

  startDrag(body: Body, anchor: Point, pointerId: number, at: Point) {
    const pin = this.pinWorld(body, anchor);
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

    const release = this.releaseVelocity(trail);
    if (release && Math.hypot(release.pinVx, release.pinVy) >= THROW.idleSpeed) {
      const offset = rotate(anchor, Math.cos(body.angle), Math.sin(body.angle));
      body.vx = release.pinVx + release.spin * offset.y;
      body.vy = release.pinVy - release.spin * offset.x;
      body.spin = release.spin;
      this.clampVelocity(body);
    }

    this.wake(body);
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
      const pin = this.pinWorld(body, anchor);
      trail.push({ pinX: pin.x, pinY: pin.y, angle: body.angle, t: elapsed });
      const cutoff = elapsed - THROW.history;
      while (trail.length > 2 && trail[1].t < cutoff) trail.shift();
    }
  }

  private wake(body: Body) {
    body.asleep = false;
    body.stillTime = 0;
  }

  private clampVelocity(body: Body): number {
    const speed = Math.hypot(body.vx, body.vy);
    if (speed > SIM.maxSpeed) {
      const scale = SIM.maxSpeed / speed;
      body.vx *= scale;
      body.vy *= scale;
    }
    body.spin = clamp(body.spin, -SIM.maxSpin, SIM.maxSpin);
    return Math.min(speed, SIM.maxSpeed);
  }

  private maxPointSpeed(body: Body): number {
    return Math.hypot(body.vx, body.vy) + Math.abs(body.spin) * body.shape.bound;
  }

  private pinWorld(body: Body, anchor: Point): Point {
    const offset = rotate(anchor, Math.cos(body.angle), Math.sin(body.angle));
    return { x: body.x + offset.x, y: body.y + offset.y };
  }

  private releaseVelocity(
    trail: readonly MotionSample[],
  ): { pinVx: number; pinVy: number; spin: number } | null {
    if (trail.length < 2) return null;
    const latest = trail[trail.length - 1];

    let endIndex = trail.length - 1;
    while (endIndex > 0) {
      const curr = trail[endIndex];
      const prev = trail[endIndex - 1];
      if (latest.t - prev.t > THROW.grace) break;
      const segDt = curr.t - prev.t;
      if (segDt > 0 && Math.hypot(curr.pinX - prev.pinX, curr.pinY - prev.pinY) / segDt >= THROW.idleSpeed) {
        break;
      }
      endIndex--;
    }

    const end = trail[endIndex];
    let startIndex = endIndex;
    while (startIndex > 0 && trail[startIndex].t > end.t - THROW.window) {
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

  private substepsFor(dt: number): number {
    let substeps = SIM.minSubsteps;
    for (const body of this.bodies) {
      if (body.asleep) continue;
      let travel = this.maxPointSpeed(body) * dt;
      if (this.drag?.body === body) {
        travel = Math.max(
          travel,
          Math.hypot(this.drag.target.x - this.drag.from.x, this.drag.target.y - this.drag.from.y),
        );
      }
      substeps = Math.max(substeps, Math.ceil(travel / (SIM.maxSubstepTravel * body.shape.radius)));
    }
    return Math.min(substeps, SIM.maxSubsteps);
  }

  private applyPinConstraint(drag: DragState, dt: number, target: Point) {
    const body = drag.body;
    this.wake(body);

    const offset = rotate(drag.anchor, Math.cos(body.angle), Math.sin(body.angle));
    const pinVx = body.vx - body.spin * offset.y;
    const pinVy = body.vy + body.spin * offset.x;

    body.spin /= 1 + dt * (SIM.swingDamping + SIM.swingDrag * Math.abs(body.spin));
    body.vx = pinVx + body.spin * offset.y;
    body.vy = pinVy - body.spin * offset.x;

    let errX = body.x + offset.x - target.x;
    let errY = body.y + offset.y - target.y;
    const gap = Math.hypot(errX, errY);
    const maxReach = SIM.maxSubstepTravel * body.shape.radius;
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
      body.vy += SIM.gravity * dt;
      body.spin *= SIM.spinKeptPerS ** dt;
    }

    if (this.drag && dragTarget) this.applyPinConstraint(this.drag, dt, dragTarget);

    const contacts: Contact[] = [];
    const wakeBody = (body: Body) => this.wake(body);
    const canWake = (mover: Body) =>
      this.drag?.body === mover || this.maxPointSpeed(mover) > SIM.sleepSpeed * 2;
    for (let i = 0; i < this.bodies.length; i++) {
      for (let j = i + 1; j < this.bodies.length; j++) {
        const a = this.bodies[i];
        const b = this.bodies[j];
        if (a.asleep && b.asleep) continue;
        collectPairContacts(a, b, contacts, canWake, wakeBody);
      }
    }

    for (const body of this.bodies) {
      if (body.asleep) continue;
      collectWallContacts(body, this.width, this.height, contacts);
      collectObstacleContacts(body, this.obstacles, contacts);
    }

    solveContacts(contacts, SIM.iterations);

    for (const body of this.bodies) {
      if (body.asleep) continue;
      const isDragged = this.drag?.body === body;
      const speed = isDragged ? Math.hypot(body.vx, body.vy) : this.clampVelocity(body);
      body.x += body.vx * dt;
      body.y += body.vy * dt;
      body.angle += body.spin * dt;

      if (!isDragged && speed < SIM.sleepSpeed && Math.abs(body.spin) < SIM.sleepSpin) {
        body.stillTime += dt;
        if (body.stillTime > SIM.sleepDelay) {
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
