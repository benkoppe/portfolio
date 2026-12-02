// Drops, throws, sweeps and presses every letter into every other letter with the real physics
// module, and fails if any pair ends up lodged inside each other. Also fails if a dragged letter
// doesn't stay under the cursor or keeps spinning after a hard shake.
//   pnpm stress [trials] [seed]
import { withSite } from "./lib/browser.mjs";

const trials = Number(process.argv[2] ?? 96);
const seed = Number(process.argv[3] ?? 1);

/** Runs in the page. Returns one result per trial. */
async function run({ trials, seed }) {
  const html = await (await fetch("/")).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const data = JSON.parse(doc.querySelector("[data-laser-json]")?.textContent ?? "");
  const { layoutSheet } = await import("/src/laser/sheet.ts");
  const { bodyStepFor, createPhysics } = await import("/src/laser/physics/index.ts");

  let now = 0;
  performance.now = () => now;
  let state = seed | 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const random = (lo, hi) => lo + Math.random() * (hi - lo);

  const width = innerWidth;
  const height = innerHeight;
  const slotWidth = 340;
  const slot = new DOMRect(470, 120, slotWidth, (slotWidth * data.h) / data.w);
  const sheet = layoutSheet(data, new DOMRect(0, 0, width, 400), slot);
  const bodyStep = bodyStepFor(slot.height);
  const hit = document.createElement("canvas").getContext("2d");
  const FRAME_MS = 1000 / 60;

  const letters = [...doc.title.replace(/\s/g, "")];
  const labels = sheet.pieces.map((_, i) =>
    letters.length === sheet.pieces.length ? `"${letters[i]}"` : `piece ${i}`,
  );
  const KINDS = ["drop", "throw", "sweep", "press"];
  const EDGE_PX = 3;
  const pairs = [];
  for (let a = 0; a < sheet.pieces.length; a++)
    for (let b = 0; b < sheet.pieces.length; b++) if (a !== b) pairs.push([a, b]);

  const bodyMatrix = (body) => new DOMMatrix().translate(body.x, body.y).rotate((body.angle * 180) / Math.PI);

  const results = [];
  for (let trial = 0; trial < trials; trial++) {
    const [moverIndex, targetIndex] = pairs[trial % pairs.length];
    const kind = KINDS[Math.floor(trial / pairs.length) % KINDS.length];

    const ctx = document.createElement("canvas").getContext("2d");
    let due = false;
    const lifetime = new AbortController();
    const physics = createPhysics({
      ctx,
      colors: { fill: "#000", edge: "#000" },
      requestFrame: () => {
        due = true;
      },
      signal: lifetime.signal,
    });
    const advance = (ms) => {
      const end = now + ms;
      while (now < end) {
        now += FRAME_MS;
        if (due) {
          due = false;
          physics.frame(now);
        }
      }
    };
    const pointer = (type, x, y) =>
      dispatchEvent(
        new PointerEvent(type, {
          clientX: x,
          clientY: y,
          pointerId: 3,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          pointerType: "mouse",
          bubbles: true,
          cancelable: true,
        }),
      );

    const bodies = sheet.pieces.map((piece) => {
      physics.add(piece, { x: 0, y: 0 }, bodyStep);
      const body = physics.bodies[physics.bodies.length - 1];
      advance(FRAME_MS);
      return body;
    });
    advance(3000);
    const mover = bodies[moverIndex];
    const target = bodies[targetIndex];

    const inside = (body, x, y) => {
      const p = bodyMatrix(body).inverse().transformPoint(new DOMPoint(x, y));
      return hit.isPointInPath(body.shape.path, p.x, p.y, "evenodd");
    };
    let grab = null;
    for (let r = 0; r < 80 && !grab; r++)
      for (let a = 0; a < 24 && !grab; a++) {
        const x = mover.x + r * Math.cos((a / 24) * Math.PI * 2);
        const y = mover.y + r * Math.sin((a / 24) * Math.PI * 2);
        if (inside(mover, x, y)) grab = { x, y };
      }
    const above = { x: target.x + random(-40, 40), y: random(100, 320) };
    pointer("pointerdown", grab.x, grab.y);
    for (let i = 1; i <= 30; i++) {
      pointer("pointermove", grab.x + ((above.x - grab.x) * i) / 30, grab.y + ((above.y - grab.y) * i) / 30);
      advance(FRAME_MS);
    }
    advance(400);
    let speed = 0;
    let release = above;
    const toward = (to, frames) => {
      const from = release;
      for (let i = 1; i <= frames; i++) {
        release = { x: from.x + ((to.x - from.x) * i) / frames, y: from.y + ((to.y - from.y) * i) / frames };
        pointer("pointermove", release.x, release.y);
        advance(FRAME_MS);
      }
    };
    if (kind === "sweep") {
      // Drag it fast straight through the target and let go on the far side.
      speed = random(40, 150);
      const far = { x: 2 * target.x - above.x, y: 2 * target.y - above.y };
      toward(far, Math.ceil(Math.hypot(far.x - above.x, far.y - above.y) / speed));
    } else if (kind === "press") {
      // Press it into the target's middle for a second and let go there.
      toward({ x: target.x, y: target.y }, 20);
      advance(1000);
    } else if (kind === "throw") {
      speed = random(40, 80);
      const dx = target.x - above.x;
      const dy = target.y - above.y;
      const len = Math.hypot(dx, dy);
      release = { ...above };
      for (let i = 0; i < 4; i++) {
        release = { x: release.x + (dx / len) * speed, y: release.y + (dy / len) * speed };
        pointer("pointermove", release.x, release.y);
        advance(FRAME_MS);
      }
    }
    pointer("pointerup", release.x, release.y);
    advance(4000);

    // Deep overlap: pixels both letters cover once each is shaved by EDGE_PX, so resting contact
    // along an edge doesn't count.
    const layer = () => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return canvas.getContext("2d");
    };
    const g = layer();
    g.globalCompositeOperation = "lighter";
    for (const body of [mover, target]) {
      const own = layer();
      own.setTransform(bodyMatrix(body));
      own.fillStyle = "rgb(100,0,0)";
      own.fill(body.shape.path, "evenodd");
      own.globalCompositeOperation = "destination-out";
      own.lineWidth = 2 * EDGE_PX;
      own.stroke(body.shape.path);
      g.drawImage(own.canvas, 0, 0);
    }
    const pixels = g.getImageData(0, 0, width, height).data;
    let overlap = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150) overlap++;

    results.push({
      trial,
      kind,
      mover: labels[moverIndex],
      target: labels[targetIndex],
      speed: Math.round(speed),
      overlap,
    });
    lifetime.abort();
  }
  return results;
}

/** Runs in the page. Drags a letter in a circle at rising speeds and reports how far it trails. */
async function tracking() {
  const html = await (await fetch("/")).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const data = JSON.parse(doc.querySelector("[data-laser-json]")?.textContent ?? "");
  const { layoutSheet } = await import("/src/laser/sheet.ts");
  const { bodyStepFor, createPhysics } = await import("/src/laser/physics/index.ts");
  let now = 0;
  performance.now = () => now;
  const slot = new DOMRect(470, 120, 340, (340 * data.h) / data.w);
  const sheet = layoutSheet(data, new DOMRect(0, 0, innerWidth, 400), slot);
  const ctx = document.createElement("canvas").getContext("2d");
  let due = false;
  const lifetime = new AbortController();
  const physics = createPhysics({
    ctx,
    colors: { fill: "#000", edge: "#000" },
    requestFrame: () => {
      due = true;
    },
    signal: lifetime.signal,
  });
  const frame = () => {
    now += 1000 / 60;
    if (due) {
      due = false;
      physics.frame(now);
    }
  };
  const pointer = (type, x, y) =>
    dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        pointerId: 5,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        pointerType: "mouse",
        bubbles: true,
        cancelable: true,
      }),
    );

  const piece = sheet.pieces[0];
  physics.add(piece, { x: 0, y: 0 }, bodyStepFor(slot.height));
  const body = physics.bodies[0];
  for (let i = 0; i < 240; i++) frame();

  const bodyMatrix = () => new DOMMatrix().translate(body.x, body.y).rotate((body.angle * 180) / Math.PI);
  const hit = document.createElement("canvas").getContext("2d");
  // Grab the point furthest from the centre, where it has the most leverage to swing.
  let local = null;
  for (let r = 0; r < 90; r++)
    for (let a = 0; a < 48; a++) {
      const p = new DOMPoint(r * Math.cos((a / 48) * Math.PI * 2), r * Math.sin((a / 48) * Math.PI * 2));
      if (hit.isPointInPath(body.shape.path, p.x, p.y, "evenodd")) local = p;
    }
  const start = bodyMatrix().transformPoint(local);
  pointer("pointerdown", start.x, start.y);
  const trail = (x, y) => {
    const p = bodyMatrix().transformPoint(local);
    return Math.hypot(p.x - x, p.y - y);
  };
  const centre = { x: 640, y: 330 };
  const radius = 180;
  for (let i = 1; i <= 40; i++) {
    pointer(
      "pointermove",
      start.x + ((centre.x + radius - start.x) * i) / 40,
      start.y + ((centre.y - start.y) * i) / 40,
    );
    frame();
  }
  const results = [];
  let angle = 0;
  for (const speed of [300, 1000, 2000, 4000, 7000]) {
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      angle += speed / 60 / radius;
      const x = centre.x + radius * Math.cos(angle);
      const y = centre.y + radius * Math.sin(angle);
      pointer("pointermove", x, y);
      frame();
      if (i >= 10) worst = Math.max(worst, trail(x, y));
    }
    results.push({ speed, worst });
  }
  // Shake it hard, then hold still: the swing should die down.
  const rest = { x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) };
  for (let i = 0; i < 90; i++) {
    pointer("pointermove", rest.x + 120 * Math.sin((i / 60) * 3 * 2 * Math.PI), rest.y);
    frame();
  }
  pointer("pointermove", rest.x, rest.y);
  let heading = body.angle;
  let turned = 0;
  for (let i = 0; i < 60; i++) {
    frame();
    const next = body.angle;
    turned += Math.abs(((next - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    heading = next;
  }
  pointer("pointerup", 0, 0);

  // Fling check: a 1800 px/s swipe followed by 2 silent frames (33ms button-lift pause) should
  // still launch fast, while holding still for 167ms after a swipe should drop cleanly.
  const measureReleaseSpeedX = (pauseFrames) => {
    for (let i = 0; i < 180; i++) frame();
    const grabAt = bodyMatrix().transformPoint(local);
    pointer("pointerdown", grabAt.x, grabAt.y);
    const origin = { x: 350, y: 380 };
    for (let i = 1; i <= 20; i++) {
      pointer(
        "pointermove",
        grabAt.x + ((origin.x - grabAt.x) * i) / 20,
        grabAt.y + ((origin.y - grabAt.y) * i) / 20,
      );
      frame();
    }
    for (let i = 0; i < 10; i++) frame();
    let x = origin.x;
    for (let i = 0; i < 6; i++) {
      x += 30; // 1800 px/s at 60 Hz
      pointer("pointermove", x, origin.y);
      frame();
    }
    for (let i = 0; i < pauseFrames; i++) frame();
    const beforePin = bodyMatrix().transformPoint(local);
    pointer("pointerup", x, origin.y);
    frame();
    const afterPin = bodyMatrix().transformPoint(local);
    return (afterPin.x - beforePin.x) * 60;
  };
  const flingSpeedX = measureReleaseSpeedX(2);
  const dropSpeedX = measureReleaseSpeedX(10);

  lifetime.abort();
  return { trails: results, turnsAfterShake: turned / (2 * Math.PI), flingSpeedX, dropSpeedX };
}

// Resting letters overlap by under 3 px at their edges, which the measure ignores. Lodged letters
// overlap by hundreds of px² beyond that.
const STUCK_PX = 40;
const MAX_TRAIL_PX = 1;
const MAX_TURNS_AFTER_SHAKE = 1;
const MIN_FLING_SPEED = 1400;
const MAX_DROP_SPEED = 50;

const exitCode = await withSite("dev", async (page, site) => {
  await page.send("Page.navigate", { url: `${site}__stress` });
  const results = await page.call(run, { trials, seed });
  const stuck = results.filter((r) => r.overlap > STUCK_PX);
  for (const r of stuck)
    console.log(
      `trial ${r.trial}: ${r.kind} of ${r.mover} onto ${r.target}` +
        `${r.speed ? ` at ${r.speed} px/frame` : ""} ended ${r.overlap} px² inside it`,
    );
  const worst = results.reduce((a, b) => (b.overlap > a.overlap ? b : a));
  console.log(
    `${stuck.length} of ${results.length} trials stuck. Largest overlap ${worst.overlap} px², ` +
      `trial ${worst.trial}: ${worst.kind} of ${worst.mover} onto ${worst.target}.`,
  );

  const { trails, turnsAfterShake, flingSpeedX, dropSpeedX } = await page.call(tracking);
  const lagging = trails.filter((t) => t.worst > MAX_TRAIL_PX);
  for (const t of trails)
    console.log(
      `Dragging at ${t.speed} px/s, the letter trails the cursor by up to ${t.worst.toFixed(1)} px.`,
    );
  console.log(
    `After a hard shake, a held letter turns ${turnsAfterShake.toFixed(2)} times in the next second.`,
  );
  console.log(
    `After a 1800 px/s swipe + 33ms release pause, fling speed is ${Math.round(flingSpeedX)} px/s; ` +
      `after a 167ms pause, drop speed is ${Math.round(dropSpeedX)} px/s.`,
  );
  const spinning = turnsAfterShake > MAX_TURNS_AFTER_SHAKE;
  const badFling = flingSpeedX < MIN_FLING_SPEED || Math.abs(dropSpeedX) > MAX_DROP_SPEED;

  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  return stuck.length || lagging.length || spinning || badFling || page.errors.length ? 1 : 0;
});
process.exit(exitCode);
