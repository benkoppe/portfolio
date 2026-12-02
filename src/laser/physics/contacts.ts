import { clamp, type Point, type Rect } from "../geometry";
import { spatialKey } from "./shape";
import type { Body } from "./world";

interface ContactBody {
  readonly body: Body;
  /** Vector from the body's center of mass to the contact point. */
  readonly offset: Point;
  readonly invMass: number;
  readonly invInertia: number;
}

export interface Contact {
  readonly a: ContactBody;
  /** `null` when colliding with static geometry (viewport walls or obstacles). */
  readonly b: ContactBody | null;
  /** Unit normal pointing from `b` toward `a`. */
  readonly normal: Point;
  readonly normalMass: number;
  readonly tangentMass: number;
  readonly bias: number;
  normalImpulse: number;
  tangentImpulse: number;
}

const SLOP = 0.4;
const BAUMGARTE_BETA = 0.22;
const MAX_BIAS = 400;
const RESTITUTION = 0.18;
const RESTITUTION_THRESHOLD = -80;
const FRICTION = 0.55;

const FACE_NORMALS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

function makeContactBody(body: Body, contactX: number, contactY: number): ContactBody {
  return {
    body,
    offset: { x: contactX - body.x, y: contactY - body.y },
    invMass: body.asleep ? 0 : body.shape.invMass,
    invInertia: body.asleep ? 0 : body.shape.invInertia,
  };
}

function pushContact(
  out: Contact[],
  a: Body,
  b: Body | null,
  nx: number,
  ny: number,
  contactX: number,
  contactY: number,
  penetration: number,
  dt: number,
) {
  const sideA = makeContactBody(a, contactX, contactY);
  const sideB = b ? makeContactBody(b, contactX, contactY) : null;

  const rCrossNA = sideA.offset.x * ny - sideA.offset.y * nx;
  const rCrossNB = sideB ? sideB.offset.x * ny - sideB.offset.y * nx : 0;
  const effNormalInvMass =
    sideA.invMass +
    (sideB?.invMass ?? 0) +
    sideA.invInertia * rCrossNA * rCrossNA +
    (sideB ? sideB.invInertia * rCrossNB * rCrossNB : 0);
  if (effNormalInvMass <= 0) return;

  const tx = -ny;
  const ty = nx;
  const rCrossTA = sideA.offset.x * ty - sideA.offset.y * tx;
  const rCrossTB = sideB ? sideB.offset.x * ty - sideB.offset.y * tx : 0;
  const effTangentInvMass =
    sideA.invMass +
    (sideB?.invMass ?? 0) +
    sideA.invInertia * rCrossTA * rCrossTA +
    (sideB ? sideB.invInertia * rCrossTB * rCrossTB : 0);

  const vax = sideA.body.vx - sideA.body.spin * sideA.offset.y;
  const vay = sideA.body.vy + sideA.body.spin * sideA.offset.x;
  const vbx = sideB ? sideB.body.vx - sideB.body.spin * sideB.offset.y : 0;
  const vby = sideB ? sideB.body.vy + sideB.body.spin * sideB.offset.x : 0;
  const normalVel = (vax - vbx) * nx + (vay - vby) * ny;

  const baumgarte = Math.min(MAX_BIAS, (Math.max(0, penetration - SLOP) * BAUMGARTE_BETA) / dt);
  const bounce = normalVel < RESTITUTION_THRESHOLD ? -RESTITUTION * normalVel : 0;

  out.push({
    a: sideA,
    b: sideB,
    normal: { x: nx, y: ny },
    normalMass: 1 / effNormalInvMass,
    tangentMass: effTangentInvMass > 0 ? 1 / effTangentInvMass : 0,
    bias: baumgarte + bounce,
    normalImpulse: 0,
    tangentImpulse: 0,
  });
}

export function nearRect(body: Body, rect: Rect): boolean {
  const { bound } = body.shape;
  return (
    body.x + bound > rect.left &&
    body.x - bound < rect.right &&
    body.y + bound > rect.top &&
    body.y - bound < rect.bottom
  );
}

export function collectWallContacts(body: Body, width: number, height: number, dt: number, out: Contact[]) {
  const { bound, radius, circles } = body.shape;
  if (body.y + bound < height && body.x - bound > 0 && body.x + bound < width) return;

  const cos = Math.cos(body.angle);
  const sin = Math.sin(body.angle);
  for (const circle of circles) {
    const wx = body.x + cos * circle.x - sin * circle.y;
    const wy = body.y + sin * circle.x + cos * circle.y;
    if (wy + radius > height) pushContact(out, body, null, 0, -1, wx, wy + radius, wy + radius - height, dt);
    if (wx - radius < 0) pushContact(out, body, null, 1, 0, wx - radius, wy, radius - wx, dt);
    if (wx + radius > width) pushContact(out, body, null, -1, 0, wx + radius, wy, wx + radius - width, dt);
  }
}

export function collectObstacleContacts(body: Body, obstacles: readonly Rect[], dt: number, out: Contact[]) {
  const nearby = obstacles.filter((rect) => nearRect(body, rect));
  if (!nearby.length) {
    body.ghost = false;
    return;
  }

  const cos = Math.cos(body.angle);
  const sin = Math.sin(body.angle);
  const { radius, circles } = body.shape;
  const radiusSq = radius * radius;
  let touching = false;

  for (const circle of circles) {
    const wx = body.x + cos * circle.x - sin * circle.y;
    const wy = body.y + sin * circle.x + cos * circle.y;
    for (const rect of nearby) {
      if (
        wx + radius <= rect.left ||
        wx - radius >= rect.right ||
        wy + radius <= rect.top ||
        wy - radius >= rect.bottom
      ) {
        continue;
      }
      const closestX = clamp(wx, rect.left, rect.right);
      const closestY = clamp(wy, rect.top, rect.bottom);
      const dx = wx - closestX;
      const dy = wy - closestY;
      const distSq = dx * dx + dy * dy;

      let nx: number;
      let ny: number;
      let penetration: number;
      if (distSq > 1e-9) {
        if (distSq >= radiusSq) continue;
        const d = Math.sqrt(distSq);
        nx = dx / d;
        ny = dy / d;
        penetration = radius - d;
      } else {
        const distances = [wx - rect.left, rect.right - wx, wy - rect.top, rect.bottom - wy];
        let minFace = 0;
        for (let i = 1; i < 4; i++) {
          if (distances[i] < distances[minFace]) minFace = i;
        }
        [nx, ny] = FACE_NORMALS[minFace];
        penetration = distances[minFace] + radius;
      }
      touching = true;
      if (!body.ghost) pushContact(out, body, null, nx, ny, closestX, closestY, penetration, dt);
    }
  }
  if (!touching) body.ghost = false;
}

export function collectPairContacts(
  first: Body,
  second: Body,
  dt: number,
  out: Contact[],
  canWake: (mover: Body) => boolean,
  wake: (body: Body) => void,
) {
  if (Math.hypot(first.x - second.x, first.y - second.y) > first.shape.bound + second.shape.bound) return;

  // Iterate circles of the smaller shape against the larger shape's spatial hash.
  const [a, b] = first.shape.circles.length > second.shape.circles.length ? [second, first] : [first, second];

  const cosA = Math.cos(a.angle);
  const sinA = Math.sin(a.angle);
  const cosB = Math.cos(b.angle);
  const sinB = Math.sin(b.angle);
  const combinedRadius = a.shape.radius + b.shape.radius;
  const combinedRadiusSq = combinedRadius * combinedRadius;

  for (const circleA of a.shape.circles) {
    const worldX = a.x + cosA * circleA.x - sinA * circleA.y;
    const worldY = a.y + sinA * circleA.x + cosA * circleA.y;
    const relX = worldX - b.x;
    const relY = worldY - b.y;
    const localX = cosB * relX + sinB * relY;
    const localY = -sinB * relX + cosB * relY;
    const cellX = Math.floor(localX / b.shape.cell);
    const cellY = Math.floor(localY / b.shape.cell);

    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const bucket = b.shape.hash.get(spatialKey(cellX + ox, cellY + oy));
        if (!bucket) continue;
        for (const index of bucket) {
          const circleB = b.shape.circles[index];
          const sepX = localX - circleB.x;
          const sepY = localY - circleB.y;
          const distSq = sepX * sepX + sepY * sepY;
          if (distSq >= combinedRadiusSq || distSq < 1e-6) continue;

          if (a.asleep && !b.asleep && canWake(b)) wake(a);
          if (b.asleep && !a.asleep && canWake(a)) wake(b);

          const d = Math.sqrt(distSq);
          const nx = (cosB * sepX - sinB * sepY) / d;
          const ny = (sinB * sepX + cosB * sepY) / d;
          const penetration = combinedRadius - d;
          const contactOffset = a.shape.radius - penetration / 2;
          pushContact(
            out,
            a,
            b,
            nx,
            ny,
            worldX - nx * contactOffset,
            worldY - ny * contactOffset,
            penetration,
            dt,
          );
        }
      }
    }
  }
}

/** Applies one Gauss-Seidel sequential-impulse iteration (normal + Coulomb friction) without allocating. */
export function solveContact(contact: Contact) {
  const { a, b, normal } = contact;
  const bodyA = a.body;
  const bodyB = b?.body ?? null;
  const nx = normal.x;
  const ny = normal.y;

  // Normal impulse.
  let relVx = bodyA.vx - bodyA.spin * a.offset.y - (b ? b.body.vx - b.body.spin * b.offset.y : 0);
  let relVy = bodyA.vy + bodyA.spin * a.offset.x - (b ? b.body.vy + b.body.spin * b.offset.x : 0);
  const normalVel = relVx * nx + relVy * ny;
  const prevNormal = contact.normalImpulse;
  contact.normalImpulse = Math.max(0, prevNormal - (normalVel - contact.bias) * contact.normalMass);
  const deltaNormal = contact.normalImpulse - prevNormal;

  const pnx = deltaNormal * nx;
  const pny = deltaNormal * ny;
  bodyA.vx += pnx * a.invMass;
  bodyA.vy += pny * a.invMass;
  bodyA.spin += a.invInertia * (a.offset.x * pny - a.offset.y * pnx);
  if (b && bodyB) {
    bodyB.vx -= pnx * b.invMass;
    bodyB.vy -= pny * b.invMass;
    bodyB.spin -= b.invInertia * (b.offset.x * pny - b.offset.y * pnx);
  }

  // Friction (tangent) impulse.
  relVx = bodyA.vx - bodyA.spin * a.offset.y - (b ? b.body.vx - b.body.spin * b.offset.y : 0);
  relVy = bodyA.vy + bodyA.spin * a.offset.x - (b ? b.body.vy + b.body.spin * b.offset.x : 0);
  const tx = -ny;
  const ty = nx;
  const tangentVel = relVx * tx + relVy * ty;
  const maxFriction = FRICTION * contact.normalImpulse;
  const prevTangent = contact.tangentImpulse;
  contact.tangentImpulse = clamp(prevTangent - tangentVel * contact.tangentMass, -maxFriction, maxFriction);
  const deltaTangent = contact.tangentImpulse - prevTangent;

  const ptx = deltaTangent * tx;
  const pty = deltaTangent * ty;
  bodyA.vx += ptx * a.invMass;
  bodyA.vy += pty * a.invMass;
  bodyA.spin += a.invInertia * (a.offset.x * pty - a.offset.y * ptx);
  if (b && bodyB) {
    bodyB.vx -= ptx * b.invMass;
    bodyB.vy -= pty * b.invMass;
    bodyB.spin -= b.invInertia * (b.offset.x * pty - b.offset.y * ptx);
  }
}
