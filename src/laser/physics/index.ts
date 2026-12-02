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

type Mode =
  | { kind: "idle" }
  | { kind: "running"; lastTimestamp: number }
  | { kind: "homing"; snapshot: ReadonlyMap<Body, BodyPose> };

export class Physics {
  private readonly world = new PhysicsWorld();
  private readonly ctx: CanvasRenderingContext2D;
  private readonly colors: { fill: string; edge: string };
  private readonly requestFrame: () => void;

  private dpr = 1;
  private mode: Mode = { kind: "idle" };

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
    if (this.mode.kind !== "running") return;
    const dt = Math.max(0, Math.min(1 / 30, (now - this.mode.lastTimestamp) / 1000));
    this.mode.lastTimestamp = now;
    this.world.stepFrame(dt);
    this.paintBodies();
    if (this.world.isActive()) this.requestFrame();
    else this.mode = { kind: "idle" };
  }

  add(cutout: Cutout, origin: Point, step: number) {
    if (this.world.add(cutout, origin, step)) this.kick();
  }

  beginHoming() {
    this.world.cancelDrag();
    this.setCursor("default");
    this.mode = { kind: "homing", snapshot: this.world.snapshotPoses() };
  }

  renderHoming(progress: number, homeFlight: number, origin: Point) {
    if (this.mode.kind !== "homing" || !this.world.bodies.length) return;
    this.ctx.clearRect(0, 0, this.world.width, this.world.height);

    const clamped = clamp(progress, 0, 1);
    const flightEase = Math.pow(clamp(clamped / homeFlight, 0, 1), 2.4);
    const edgeAlpha = clamped < homeFlight ? 1 : (1 - clamped) / (1 - homeFlight);

    for (const body of this.world.bodies) {
      const start = this.mode.snapshot.get(body) ?? body;
      const x = start.x + (origin.x + body.home.x - start.x) * flightEase;
      const y = start.y + (origin.y + body.home.y - start.y) * flightEase;
      const angle = start.angle + shortestAngleDelta(start.angle, 0) * flightEase;
      this.paintPiece(body.shape.path, x, y, angle, 0, edgeAlpha, edgeAlpha);
    }
  }

  clear() {
    this.world.clear();
    this.mode = { kind: "idle" };
    this.setCursor("default");
    this.ctx.clearRect(0, 0, this.world.width, this.world.height);
  }

  setObstacles(rects: Rect[]) {
    if (this.world.setObstacles(rects)) this.kick();
  }

  private kick() {
    if (this.mode.kind !== "idle") return;
    this.mode = { kind: "running", lastTimestamp: performance.now() };
    this.requestFrame();
  }

  private resize() {
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    this.dpr = cappedDpr();
    sizeCanvas(this.ctx, width, height, this.dpr);
    this.world.resize(width, height);
    if (this.mode.kind !== "homing") {
      this.paintBodies();
      if (this.world.bodies.length) this.kick();
    }
  }

  private setCursor(cursor: "default" | "grabbable" | "dragging") {
    const classes = document.documentElement.classList;
    classes.toggle("laser-grabbable", cursor === "grabbable");
    classes.toggle("laser-dragging", cursor === "dragging");
  }

  private bindPointer(signal: AbortSignal) {
    const isInteractive = () => this.mode.kind !== "homing";

    window.addEventListener(
      "pointerdown",
      (event) => {
        if (event.button !== 0 || !isInteractive()) return;
        const hit = this.world.pick(event.clientX, event.clientY);
        if (!hit) return;
        event.preventDefault();
        this.world.startDrag(hit.body, hit.anchor, event.pointerId, { x: event.clientX, y: event.clientY });
        this.setCursor("dragging");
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
        this.setCursor(grabbable ? "grabbable" : "default");
      },
      { signal },
    );

    const release = (event: PointerEvent) => {
      if (!this.world.endDrag(event.pointerId)) return;
      const hovering =
        event.pointerType === "mouse" &&
        isInteractive() &&
        this.world.pick(event.clientX, event.clientY) !== null;
      this.setCursor(hovering ? "grabbable" : "default");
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

    signal.addEventListener("abort", () => this.setCursor("default"), { once: true });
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
