import { clamp, type Point, type Rect } from "../geometry";
import { spatialKey } from "./shape";
import type { Body, BodyPose } from "./world";

interface ContactBody {
  readonly body: Body;
  readonly offset: Point;
  readonly invMass: number;
  readonly invInertia: number;
}

export interface Contact {
  readonly a: ContactBody;
  readonly b: ContactBody | null;
  readonly normal: Point;
  readonly normalMass: number;
  readonly tangentMass: number;
  readonly bounceBias: number;
  readonly positionBias: number;
  normalImpulse: number;
  tangentImpulse: number;
  pseudoImpulse: number;
}

const SOLVER = {
  slop: 0.3,
  positionBeta: 0.45,
  restitution: 0.24,
  bounceSpeed: 80,
  friction: 0.55,
};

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

function relativeVelocity(a: ContactBody, b: ContactBody | null, dx: number, dy: number): number {
  const relVx = a.body.vx - a.body.spin * a.offset.y - (b ? b.body.vx - b.body.spin * b.offset.y : 0);
  const relVy = a.body.vy + a.body.spin * a.offset.x - (b ? b.body.vy + b.body.spin * b.offset.x : 0);
  return relVx * dx + relVy * dy;
}

function relativeShift(
  a: ContactBody,
  b: ContactBody | null,
  sa: BodyPose,
  sb: BodyPose | null,
  dx: number,
  dy: number,
): number {
  const relX = sa.x - sa.angle * a.offset.y - (b && sb ? sb.x - sb.angle * b.offset.y : 0);
  const relY = sa.y + sa.angle * a.offset.x - (b && sb ? sb.y + sb.angle * b.offset.x : 0);
  return relX * dx + relY * dy;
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
) {
  const sideA = makeContactBody(a, contactX, contactY);
  const sideB = b ? makeContactBody(b, contactX, contactY) : null;

  const rCrossNA = sideA.offset.x * ny - sideA.offset.y * nx;
  const rCrossNB = sideB ? sideB.offset.x * ny - sideB.offset.y * nx : 0;
  const effNormal =
    sideA.invMass +
    (sideB?.invMass ?? 0) +
    sideA.invInertia * rCrossNA * rCrossNA +
    (sideB ? sideB.invInertia * rCrossNB * rCrossNB : 0);
  if (effNormal <= 0) return;

  const tx = -ny;
  const ty = nx;
  const rCrossTA = sideA.offset.x * ty - sideA.offset.y * tx;
  const rCrossTB = sideB ? sideB.offset.x * ty - sideB.offset.y * tx : 0;
  const effTangent =
    sideA.invMass +
    (sideB?.invMass ?? 0) +
    sideA.invInertia * rCrossTA * rCrossTA +
    (sideB ? sideB.invInertia * rCrossTB * rCrossTB : 0);

  const normalVel = relativeVelocity(sideA, sideB, nx, ny);
  const positionBias = Math.max(0, penetration - SOLVER.slop) * SOLVER.positionBeta;
  const bounceBias = normalVel < -SOLVER.bounceSpeed ? -SOLVER.restitution * normalVel : 0;

  out.push({
    a: sideA,
    b: sideB,
    normal: { x: nx, y: ny },
    normalMass: 1 / effNormal,
    tangentMass: effTangent > 0 ? 1 / effTangent : 0,
    bounceBias,
    positionBias,
    normalImpulse: 0,
    tangentImpulse: 0,
    pseudoImpulse: 0,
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

export function collectWallContacts(body: Body, width: number, height: number, out: Contact[]) {
  const { bound, radius, circles } = body.shape;
  if (body.y + bound < height && body.x - bound > 0 && body.x + bound < width) return;

  const cos = Math.cos(body.angle);
  const sin = Math.sin(body.angle);
  for (const circle of circles) {
    const wx = body.x + cos * circle.x - sin * circle.y;
    const wy = body.y + sin * circle.x + cos * circle.y;
    if (wy + radius > height) pushContact(out, body, null, 0, -1, wx, wy + radius, wy + radius - height);
    if (wx - radius < 0) pushContact(out, body, null, 1, 0, wx - radius, wy, radius - wx);
    if (wx + radius > width) pushContact(out, body, null, -1, 0, wx + radius, wy, wx + radius - width);
  }
}

export function collectObstacleContacts(body: Body, obstacles: readonly Rect[], out: Contact[]) {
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
      if (!body.ghost) pushContact(out, body, null, nx, ny, closestX, closestY, penetration);
    }
  }
  if (!touching) body.ghost = false;
}

export function collectPairContacts(
  first: Body,
  second: Body,
  out: Contact[],
  canWake: (mover: Body) => boolean,
  wake: (body: Body) => void,
) {
  if (Math.hypot(first.x - second.x, first.y - second.y) > first.shape.bound + second.shape.bound) return;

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
          if (distSq >= combinedRadiusSq) continue;

          if (a.asleep && !b.asleep && canWake(b)) wake(a);
          if (b.asleep && !a.asleep && canWake(a)) wake(b);

          let nx: number;
          let ny: number;
          let d: number;
          if (distSq > 1e-6) {
            d = Math.sqrt(distSq);
            nx = (cosB * sepX - sinB * sepY) / d;
            ny = (sinB * sepX + cosB * sepY) / d;
          } else {
            const centerDist = Math.hypot(a.x - b.x, a.y - b.y);
            d = 0;
            if (centerDist > 1e-6) {
              nx = (a.x - b.x) / centerDist;
              ny = (a.y - b.y) / centerDist;
            } else {
              nx = 0;
              ny = -1;
            }
          }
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
          );
        }
      }
    }
  }
}

function applyVelocityImpulse(a: ContactBody, b: ContactBody | null, px: number, py: number) {
  a.body.vx += px * a.invMass;
  a.body.vy += py * a.invMass;
  a.body.spin += a.invInertia * (a.offset.x * py - a.offset.y * px);
  if (b) {
    b.body.vx -= px * b.invMass;
    b.body.vy -= py * b.invMass;
    b.body.spin -= b.invInertia * (b.offset.x * py - b.offset.y * px);
  }
}

function applyShiftImpulse(
  a: ContactBody,
  b: ContactBody | null,
  sa: BodyPose,
  sb: BodyPose | null,
  px: number,
  py: number,
) {
  sa.x += px * a.invMass;
  sa.y += py * a.invMass;
  sa.angle += a.invInertia * (a.offset.x * py - a.offset.y * px);
  if (b && sb) {
    sb.x -= px * b.invMass;
    sb.y -= py * b.invMass;
    sb.angle -= b.invInertia * (b.offset.x * py - b.offset.y * px);
  }
}

export function solveContacts(contacts: readonly Contact[], iterations: number) {
  if (!contacts.length) return;

  const shifts = new Map<Body, BodyPose>();
  const shiftOf = (body: Body): BodyPose => {
    let shift = shifts.get(body);
    if (!shift) {
      shift = { x: 0, y: 0, angle: 0 };
      shifts.set(body, shift);
    }
    return shift;
  };
  const shiftPairs = contacts.map((contact) => ({
    a: shiftOf(contact.a.body),
    b: contact.b ? shiftOf(contact.b.body) : null,
  }));

  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < contacts.length; i++) {
      const contact = contacts[i];
      const { a, b, normal } = contact;
      const nx = normal.x;
      const ny = normal.y;
      const shift = shiftPairs[i];

      const shiftNormal = relativeShift(a, b, shift.a, shift.b, nx, ny);
      const prevPseudo = contact.pseudoImpulse;
      contact.pseudoImpulse = Math.max(
        0,
        prevPseudo - (shiftNormal - contact.positionBias) * contact.normalMass,
      );
      const deltaPseudo = contact.pseudoImpulse - prevPseudo;
      applyShiftImpulse(a, b, shift.a, shift.b, deltaPseudo * nx, deltaPseudo * ny);

      const normalVel = relativeVelocity(a, b, nx, ny);
      const prevNormal = contact.normalImpulse;
      contact.normalImpulse = Math.max(0, prevNormal - (normalVel - contact.bounceBias) * contact.normalMass);
      const deltaNormal = contact.normalImpulse - prevNormal;
      applyVelocityImpulse(a, b, deltaNormal * nx, deltaNormal * ny);

      const tx = -ny;
      const ty = nx;
      const tangentVel = relativeVelocity(a, b, tx, ty);
      const maxFriction = SOLVER.friction * contact.normalImpulse;
      const prevTangent = contact.tangentImpulse;
      contact.tangentImpulse = clamp(
        prevTangent - tangentVel * contact.tangentMass,
        -maxFriction,
        maxFriction,
      );
      const deltaTangent = contact.tangentImpulse - prevTangent;
      applyVelocityImpulse(a, b, deltaTangent * tx, deltaTangent * ty);
    }
  }

  for (const [body, shift] of shifts) {
    body.x += shift.x;
    body.y += shift.y;
    body.angle += shift.angle;
  }
}
