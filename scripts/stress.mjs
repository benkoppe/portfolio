// Drops, throws, sweeps and presses every letter into every other letter with the real physics
// module, and fails if any pair ends up lodged inside each other. Also fails if a dragged letter
// doesn't stay under the cursor.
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
  const { createPhysics } = await import("/src/laser/physics.ts");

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

  const results = [];
  for (let trial = 0; trial < trials; trial++) {
    const [moverIndex, targetIndex] = pairs[trial % pairs.length];
    const kind = KINDS[Math.floor(trial / pairs.length) % KINDS.length];

    // Records each body's last drawn transform, keyed by its path.
    const poses = new Map();
    const real = document.createElement("canvas").getContext("2d");
    const ctx = new Proxy(real, {
      get(target, prop) {
        if (prop === "fill")
          return (path, rule) => {
            poses.set(path, target.getTransform());
            target.fill(path, rule);
          };
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      },
    });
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

    const paths = sheet.pieces.map((piece) => {
      const before = new Set(poses.keys());
      physics.add(piece, { x: 0, y: 0 }, sheet.bodyStep);
      advance(FRAME_MS);
      return [...poses.keys()].find((p) => !before.has(p));
    });
    advance(3000);
    const mover = paths[moverIndex];
    const target = paths[targetIndex];

    const inside = (path, x, y) => {
      const p = poses.get(path).inverse().transformPoint(new DOMPoint(x, y));
      return hit.isPointInPath(path, p.x, p.y, "evenodd");
    };
    const centre = poses.get(mover);
    let grab = null;
    for (let r = 0; r < 80 && !grab; r++)
      for (let a = 0; a < 24 && !grab; a++) {
        const x = centre.e + r * Math.cos((a / 24) * Math.PI * 2);
        const y = centre.f + r * Math.sin((a / 24) * Math.PI * 2);
        if (inside(mover, x, y)) grab = { x, y };
      }
    const aim = poses.get(target);
    const above = { x: aim.e + random(-40, 40), y: random(100, 320) };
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
      const far = { x: 2 * aim.e - above.x, y: 2 * aim.f - above.y };
      toward(far, Math.ceil(Math.hypot(far.x - above.x, far.y - above.y) / speed));
    } else if (kind === "press") {
      // Press it into the target's middle for a second and let go there.
      toward({ x: aim.e, y: aim.f }, 20);
      advance(1000);
    } else if (kind === "throw") {
      speed = random(40, 80);
      const dx = aim.e - above.x;
      const dy = aim.f - above.y;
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
    for (const path of [mover, target]) {
      const own = layer();
      own.setTransform(poses.get(path));
      own.fillStyle = "rgb(100,0,0)";
      own.fill(path, "evenodd");
      own.globalCompositeOperation = "destination-out";
      own.lineWidth = 2 * EDGE_PX;
      own.stroke(path);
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
  const { createPhysics } = await import("/src/laser/physics.ts");
  let now = 0;
  performance.now = () => now;
  const sheet = layoutSheet(
    data,
    new DOMRect(0, 0, innerWidth, 400),
    new DOMRect(470, 120, 340, (340 * data.h) / data.w),
  );
  let pose = null;
  let bodyPath = null;
  const real = document.createElement("canvas").getContext("2d");
  const ctx = new Proxy(real, {
    get(target, prop) {
      if (prop === "fill")
        return (path, rule) => {
          pose = target.getTransform();
          bodyPath = path;
          target.fill(path, rule);
        };
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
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
  physics.add(piece, { x: 0, y: 0 }, sheet.bodyStep);
  for (let i = 0; i < 240; i++) frame();
  const hit = document.createElement("canvas").getContext("2d");
  // Grab the point furthest from the centre, where it has the most leverage to swing.
  let local = null;
  for (let r = 0; r < 90; r++)
    for (let a = 0; a < 48; a++) {
      const p = new DOMPoint(r * Math.cos((a / 48) * Math.PI * 2), r * Math.sin((a / 48) * Math.PI * 2));
      if (hit.isPointInPath(bodyPath, p.x, p.y, "evenodd")) local = p;
    }
  const start = pose.transformPoint(local);
  pointer("pointerdown", start.x, start.y);
  const trail = (x, y) => {
    const p = pose.transformPoint(local);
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
  let heading = Math.atan2(pose.b, pose.a);
  let turned = 0;
  for (let i = 0; i < 60; i++) {
    frame();
    const next = Math.atan2(pose.b, pose.a);
    turned += Math.abs(((next - heading + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);
    heading = next;
  }
  pointer("pointerup", 0, 0);
  lifetime.abort();
  return { trails: results, turnsAfterShake: turned / (2 * Math.PI) };
}

// Resting letters overlap by under 3 px at their edges, which the measure ignores. Lodged letters
// overlap by hundreds of px² beyond that.
const STUCK_PX = 40;
const MAX_TRAIL_PX = 1;
const MAX_TURNS_AFTER_SHAKE = 1;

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

  const { trails, turnsAfterShake } = await page.call(tracking);
  const lagging = trails.filter((t) => t.worst > MAX_TRAIL_PX);
  for (const t of trails)
    console.log(
      `Dragging at ${t.speed} px/s, the letter trails the cursor by up to ${t.worst.toFixed(1)} px.`,
    );
  console.log(
    `After a hard shake, a held letter turns ${turnsAfterShake.toFixed(2)} times in the next second.`,
  );
  const spinning = turnsAfterShake > MAX_TURNS_AFTER_SHAKE;

  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  return stuck.length || lagging.length || spinning || page.errors.length ? 1 : 0;
});
process.exit(exitCode);
