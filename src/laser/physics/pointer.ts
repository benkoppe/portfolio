import type { PhysicsWorld } from "./world";

const draggingInstances = new Set<symbol>();
const grabbableInstances = new Set<symbol>();

function syncRootCursorClasses() {
  const root = document.documentElement.classList;
  root.toggle("laser-dragging", draggingInstances.size > 0);
  root.toggle("laser-grabbable", grabbableInstances.size > 0);
}

export interface PointerBindingOptions {
  isInteractive: () => boolean;
  onActivity: () => void;
  signal: AbortSignal;
}

export interface PointerBinding {
  clearCursor(): void;
}

/** Binds viewport pointer/touch dragging to `world` and manages global grab cursor classes safely. */
export function bindPointer(
  world: PhysicsWorld,
  { isInteractive, onActivity, signal }: PointerBindingOptions,
): PointerBinding {
  const token = Symbol("laser-pointer");

  const setDragging = (active: boolean) => {
    if (active) draggingInstances.add(token);
    else draggingInstances.delete(token);
    syncRootCursorClasses();
  };

  const setGrabbable = (active: boolean) => {
    if (active) grabbableInstances.add(token);
    else grabbableInstances.delete(token);
    syncRootCursorClasses();
  };

  const clearCursor = () => {
    draggingInstances.delete(token);
    grabbableInstances.delete(token);
    syncRootCursorClasses();
  };

  addEventListener(
    "pointerdown",
    (event) => {
      if (event.button !== 0 || !isInteractive()) return;
      const hit = world.pick(event.clientX, event.clientY);
      if (!hit) return;
      event.preventDefault();
      world.startDrag(hit.body, hit.anchor, event.pointerId, { x: event.clientX, y: event.clientY });
      setDragging(true);
      onActivity();
    },
    { passive: false, signal },
  );

  addEventListener(
    "pointermove",
    (event) => {
      if (world.moveDrag(event.pointerId, { x: event.clientX, y: event.clientY })) return;
      if (event.pointerType === "mouse" && world.bodies.length && isInteractive()) {
        setGrabbable(world.pick(event.clientX, event.clientY) !== null);
      } else {
        setGrabbable(false);
      }
    },
    { signal },
  );

  const release = (event: PointerEvent) => {
    if (!world.endDrag(event.pointerId)) return;
    setDragging(false);
    onActivity();
  };
  addEventListener("pointerup", release, { signal });
  addEventListener("pointercancel", release, { signal });

  addEventListener(
    "touchstart",
    (event) => {
      const touch = event.touches[0];
      if (touch && isInteractive() && world.pick(touch.clientX, touch.clientY)) {
        event.preventDefault();
      }
    },
    { passive: false, signal },
  );

  signal.addEventListener("abort", clearCursor, { once: true });

  return { clearCursor };
}
