import { cappedDpr, sizeCanvas } from "../canvas";
import type { Pt, Rect } from "../geometry";
import { bindPointer } from "./pointer";
import { renderBodies, renderHomingBodies } from "./render";
import type { Cutout, HomingSnapshot, Physics, PhysicsOptions } from "./types";
import { PhysicsWorld } from "./world";

export { bodyStepFor } from "./shape";
export type { Cutout, Physics, PhysicsOptions, ReadonlyBody } from "./types";

const MAX_FRAME_DT_S = 1 / 30;

export function createPhysics({ ctx, colors, requestFrame, signal }: PhysicsOptions): Physics {
  const world = new PhysicsWorld();
  let dpr = 1;
  let running = false;
  let lastTimestamp = 0;
  let homingSnapshot: HomingSnapshot | null = null;

  function kick() {
    if (running || homingSnapshot) return;
    running = true;
    lastTimestamp = performance.now();
    requestFrame();
  }

  const pointer = bindPointer(world, {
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
    add(cutout: Cutout, origin: Pt, step: number) {
      if (world.add(cutout, origin, step)) kick();
    },
    beginHoming() {
      world.cancelDrag();
      pointer.clearCursor();
      running = false;
      homingSnapshot = world.bodies.length ? world.snapshotPoses() : null;
    },
    renderHoming(progress: number, homeFlight: number, origin: Pt) {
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
      pointer.clearCursor();
      ctx.clearRect(0, 0, world.width, world.height);
    },
    setObstacles(rects: Rect[]) {
      if (world.setObstacles(rects)) kick();
    },
  };
}
