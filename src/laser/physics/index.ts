import { cappedDpr, clearShadow, setShadow, sizeCanvas } from "../canvas";
import { clamp, shortestAngleDelta, type Point, type Rect } from "../geometry";
import type { Cutout } from "./shape";
import { PhysicsWorld, type Body, type BodyPose } from "./world";

export { bodyStepFor, type Cutout } from "./shape";
export type { Body } from "./world";

export interface PhysicsOptions {
  ctx: CanvasRenderingContext2D;
  colors: { fill: string; edge: string };
  requestFrame: () => void;
  signal: AbortSignal;
}

export class Physics {
  private readonly world = new PhysicsWorld();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly colors: { fill: string; edge: string };
  private readonly requestFrame: () => void;

  private dpr = 1;
  private running = false;
  private lastTimestamp = 0;
  private homingSnapshot: ReadonlyMap<Body, BodyPose> | null = null;

  constructor({ ctx, colors, requestFrame, signal }: PhysicsOptions) {
    this.ctx = ctx;
    this.colors = colors;
    this.requestFrame = requestFrame;

    this.bindPointer(signal);
    window.addEventListener("resize", () => this.resize(), { signal });
    this.resize();
  }

  get bodies(): readonly Body[] {
    return this.world.bodies;
  }

  frame(now: number) {
    if (this.homingSnapshot) {
      this.running = false;
      return;
    }
    const dt = Math.max(0, Math.min(1 / 30, (now - this.lastTimestamp) / 1000));
    this.lastTimestamp = now;
    this.world.stepFrame(dt);
    this.paintBodies();
    if (this.world.isActive()) this.requestFrame();
    else this.running = false;
  }

  add(cutout: Cutout, origin: Point, step: number) {
    if (this.world.add(cutout, origin, step)) this.kick();
  }

  beginHoming() {
    this.world.cancelDrag();
    this.clearCursor();
    this.running = false;
    this.homingSnapshot = this.world.bodies.length ? this.world.snapshotPoses() : null;
  }

  renderHoming(progress: number, homeFlight: number, origin: Point) {
    if (!this.homingSnapshot) return;
    this.ctx.clearRect(0, 0, this.world.width, this.world.height);

    const clamped = clamp(progress, 0, 1);
    const flightEase = Math.pow(clamp(clamped / homeFlight, 0, 1), 2.4);
    const edgeAlpha = clamped < homeFlight ? 1 : (1 - clamped) / (1 - homeFlight);

    for (const body of this.world.bodies) {
      const start = this.homingSnapshot.get(body) ?? body;
      const x = start.x + (origin.x + body.home.x - start.x) * flightEase;
      const y = start.y + (origin.y + body.home.y - start.y) * flightEase;
      const angle = start.angle + shortestAngleDelta(start.angle, 0) * flightEase;
      this.paintPiece(body.shape.path, x, y, angle, 0, edgeAlpha, edgeAlpha);
    }
  }

  clear() {
    this.world.clear();
    this.homingSnapshot = null;
    this.running = false;
    this.clearCursor();
    this.ctx.clearRect(0, 0, this.world.width, this.world.height);
  }

  setObstacles(rects: Rect[]) {
    if (this.world.setObstacles(rects)) this.kick();
  }

  private kick() {
    if (this.running || this.homingSnapshot) return;
    this.running = true;
    this.lastTimestamp = performance.now();
    this.requestFrame();
  }

  private resize() {
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    this.dpr = cappedDpr();
    sizeCanvas(this.ctx, width, height, this.dpr);
    this.world.resize(width, height);
    if (!this.homingSnapshot) {
      this.paintBodies();
      this.kick();
    }
  }

  private clearCursor() {
    document.documentElement.classList.remove("laser-dragging", "laser-grabbable");
  }

  private bindPointer(signal: AbortSignal) {
    const rootClasses = document.documentElement.classList;
    const isInteractive = () => this.homingSnapshot === null;

    window.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0 || !isInteractive()) return;
        const hit = this.world.pick(event.clientX, event.clientY);
        if (!hit) return;
        event.preventDefault();
        this.world.startDrag(hit.body, hit.anchor, event.pointerId, { x: event.clientX, y: event.clientY });
        rootClasses.add("laser-dragging");
        this.kick();
      },
      { passive: false, signal },
    );

    window.addEventListener(
      "pointermove",
      (event) => {
        if (this.world.moveDrag(event.pointerId, { x: event.clientX, y: event.clientY })) return;
        const grabbable =
          event.pointerType === "mouse" &&
          this.world.bodies.length > 0 &&
          isInteractive() &&
          this.world.pick(event.clientX, event.clientY) !== null;
        rootClasses.toggle("laser-grabbable", grabbable);
      },
      { signal },
    );

    const release = (event: PointerEvent) => {
      if (!this.world.endDrag(event.pointerId)) return;
      rootClasses.remove("laser-dragging");
      this.kick();
    };
    window.addEventListener("pointerup", release, { signal });
    window.addEventListener("pointercancel", release, { signal });

    window.addEventListener(
      "touchstart",
      (event) => {
        const touch = event.touches[0];
        if (touch && isInteractive() && this.world.pick(touch.clientX, touch.clientY)) {
          event.preventDefault();
        }
      },
      { passive: false, signal },
    );

    signal.addEventListener("abort", () => this.clearCursor(), { once: true });
  }

  private paintBodies() {
    this.ctx.clearRect(0, 0, this.world.width, this.world.height);
    const dragged = this.world.drag?.body ?? null;
    for (const body of this.world.bodies) {
      this.paintPiece(body.shape.path, body.x, body.y, body.angle, 1, dragged === body ? 1 : 0, 1);
    }
  }

  private paintPiece(
    path: Path2D,
    x: number,
    y: number,
    angle: number,
    restingShadow: number,
    lift: number,
    edgeAlpha: number,
  ) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);

    const shadowWeight = restingShadow * (1 - lift);
    const shadowAlpha = 0.22 * shadowWeight + 0.26 * lift;
    const blend = (resting: number, lifted: number) => resting * shadowWeight + lifted * lift;
    setShadow(
      ctx,
      this.dpr,
      `rgba(40,30,20,${shadowAlpha.toFixed(3)})`,
      blend(6, 18),
      blend(2.5, 9),
      blend(4, 14),
    );

    ctx.fillStyle = this.colors.fill;
    ctx.fill(path, "evenodd");
    clearShadow(ctx);

    if (edgeAlpha > 0) {
      ctx.globalAlpha = edgeAlpha;
      ctx.lineWidth = 1.4;
      ctx.strokeStyle = this.colors.edge;
      ctx.stroke(path);
    }
    ctx.restore();
  }
}
