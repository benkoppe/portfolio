import type { Pt, Rect } from "../geometry";

/** A piece of the sheet, relative to the origin it is added with. */
export interface Cutout {
  path: Path2D;
  bbox: Rect;
}

/** Immutable collision and mass geometry for a body, centered on its center of mass. */
export interface Shape {
  readonly path: Path2D;
  readonly radius: number;
  readonly circles: readonly Pt[];
  readonly hash: ReadonlyMap<number, readonly number[]>;
  readonly cell: number;
  readonly bound: number;
  readonly invMass: number;
  readonly invInertia: number;
}

export interface BodyPose {
  x: number;
  y: number;
  angle: number;
}

export interface Body extends BodyPose {
  readonly shape: Shape;
  /** Center of mass relative to the origin passed to `add()`. */
  readonly home: Pt;
  vx: number;
  vy: number;
  spin: number;
  asleep: boolean;
  stillTime: number;
  /** Passes through obstacles until clear of them, since pieces spawn under the head. */
  ghost: boolean;
}

export type ReadonlyBody = Readonly<Pick<Body, "shape" | "home" | "x" | "y" | "angle" | "asleep">>;

/** One body's contribution to a contact. Static geometry (walls/obstacles) has no body or give. */
export interface ContactSide {
  readonly body: Body | null;
  /** Vector from the body's center of mass to the contact point. */
  readonly offset: Pt;
  readonly invMass: number;
  readonly invInertia: number;
}

export interface BodySide extends ContactSide {
  readonly body: Body;
}

export interface Contact {
  readonly a: BodySide;
  readonly b: ContactSide;
  /** Unit normal pointing from `b` toward `a`. */
  readonly normal: Pt;
  readonly normalMass: number;
  readonly tangentMass: number;
  readonly bias: number;
  normalImpulse: number;
  tangentImpulse: number;
}

export interface MotionSample {
  /** World position of the grabbed pin point on the body (free of pendulum wobble). */
  pinX: number;
  pinY: number;
  angle: number;
  t: number;
}

export interface DragState {
  readonly body: Body;
  /** Grabbed point in the body's local frame. */
  readonly anchor: Pt;
  readonly pointerId: number;
  /** Cursor position at the start of the current frame. */
  from: Pt;
  target: Pt;
  /** Time since drag began and recent body poses used to compute release velocity. */
  elapsed: number;
  trail: MotionSample[];
}

export type HomingSnapshot = ReadonlyMap<Body, BodyPose>;

export interface PhysicsColors {
  fill: string;
  edge: string;
}

export interface PhysicsOptions {
  /** A viewport-sized canvas the caller has placed on the page. */
  ctx: CanvasRenderingContext2D;
  colors: PhysicsColors;
  /** Asks the caller to invoke `frame` on the next animation frame. */
  requestFrame: () => void;
  /** Removes every listener and cursor class added by the simulation when aborted. */
  signal: AbortSignal;
}

export interface Physics {
  readonly bodies: readonly ReadonlyBody[];
  /** Steps and draws one animation frame. Only call after `requestFrame`. */
  frame(now: number): void;
  add(cutout: Cutout, origin: Pt, step: number): void;
  /** Freezes simulation and captures current poses before flying pieces back to their holes. */
  beginHoming(): void;
  /** Draws pieces flying home at normalized `progress` in `[0, 1]`. */
  renderHoming(progress: number, homeFlight: number, origin: Pt): void;
  clear(): void;
  setObstacles(rects: Rect[]): void;
}
