import { cappedDpr, sizeCanvas } from "../canvas";
import type { Point, Rect } from "../geometry";
import { bindPointer } from "./pointer";
import { renderBodies, renderHomingBodies } from "./render";
import type { Cutout } from "./shape";
import { PhysicsWorld, type Body, type BodyPose } from "./world";

export { bodyStepFor, type Cutout } from "./shape";
export type { Body } from "./world";

export interface PhysicsOptions {
  /** A viewport-sized canvas the caller has placed on the page. */
  ctx: CanvasRenderingContext2D;
  colors: { fill: string; edge: string };
  /** Asks the caller to invoke `frame` on the next animation frame. */
  requestFrame: () => void;
  /** Removes every listener and cursor class added by the simulation when aborted. */
  signal: AbortSignal;
}

export interface Physics {
  readonly bodies: readonly Body[];
  /** Steps and draws one animation frame. Only call after `requestFrame`. */
  frame(now: number): void;
  add(cutout: Cutout, origin: Point, step: number): void;
  /** Freezes simulation and captures current poses before flying pieces back to their holes. */
  beginHoming(): void;
  /** Draws pieces flying home at normalized `progress` in `[0, 1]`. */
  renderHoming(progress: number, homeFlight: number, origin: Point): void;
  clear(): void;
  setObstacles(rects: Rect[]): void;
}

const MAX_FRAME_DT_S = 1 / 30;

export function createPhysics({ ctx, colors, requestFrame, signal }: PhysicsOptions): Physics {
  const world = new PhysicsWorld();
  let dpr = 1;
  let running = false;
  let lastTimestamp = 0;
  let homingSnapshot: ReadonlyMap<Body, BodyPose> | null = null;

  function kick() {
    if (running || homingSnapshot) return;
    running = true;
    lastTimestamp = performance.now();
    requestFrame();
  }

  const clearCursor = bindPointer(world, {
    isInteractive: () => homingSnapshot === null,
    onActivity: kick,
    signal,
  });

  function resize() {
    const width = document.documentElement.clientWidth;
    const height = window.innerHeight;
    dpr = cappedDpr();
    sizeCanvas(ctx, width, height, dpr);
    world.resize(width, height);
    if (!homingSnapshot) {
      renderBodies(ctx, world.width, world.height, dpr, world.bodies, colors, world.drag?.body ?? null);
      kick();
    }
  }

  addEventListener("resize", resize, { signal });
  resize();

  function frame(now: number) {
    if (homingSnapshot) {
      running = false;
      return;
    }
    const dt = Math.max(0, Math.min(MAX_FRAME_DT_S, (now - lastTimestamp) / 1000));
    lastTimestamp = now;
    world.stepFrame(dt);
    renderBodies(ctx, world.width, world.height, dpr, world.bodies, colors, world.drag?.body ?? null);
    if (world.isActive()) requestFrame();
    else running = false;
  }

  return {
    get bodies() {
      return world.bodies;
    },
    frame,
    add(cutout: Cutout, origin: Point, step: number) {
      if (world.add(cutout, origin, step)) kick();
    },
    beginHoming() {
      world.cancelDrag();
      clearCursor();
      running = false;
      homingSnapshot = world.bodies.length ? world.snapshotPoses() : null;
    },
    renderHoming(progress: number, homeFlight: number, origin: Point) {
      if (!homingSnapshot) return;
      renderHomingBodies(
        ctx,
        world.width,
        world.height,
        dpr,
        world.bodies,
        homingSnapshot,
        progress,
        homeFlight,
        origin,
        colors,
      );
    },
    clear() {
      world.clear();
      homingSnapshot = null;
      running = false;
      clearCursor();
      ctx.clearRect(0, 0, world.width, world.height);
    },
    setObstacles(rects: Rect[]) {
      if (world.setObstacles(rects)) kick();
    },
  };
}
