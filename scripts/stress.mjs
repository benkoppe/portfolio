// Drops and throws every letter at every other letter with the real physics module, and fails if
// any pair ends up lodged inside each other.
//   pnpm stress [trials] [seed]
import { withSite } from "./lib/browser.mjs";

const trials = Number(process.argv[2] ?? 60);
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
  const pairs = [];
  for (let a = 0; a < sheet.pieces.length; a++)
    for (let b = 0; b < sheet.pieces.length; b++) if (a !== b) pairs.push([a, b]);

  const results = [];
  for (let trial = 0; trial < trials; trial++) {
    const [moverIndex, targetIndex] = pairs[trial % pairs.length];
    const kind = Math.floor(trial / pairs.length) % 2 ? "throw" : "drop";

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
    if (kind === "throw") {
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

    // Overlap area: pixels both letters cover fully.
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d");
    g.globalCompositeOperation = "lighter";
    g.fillStyle = "rgb(100,0,0)";
    for (const path of [mover, target]) {
      g.setTransform(poses.get(path));
      g.fill(path, "evenodd");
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

// Letters at rest may overlap their outlines by a few px; lodged ones overlap by hundreds.
const STUCK_PX = 120;

const exitCode = await withSite("dev", async (page, site) => {
  await page.send("Page.navigate", { url: `${site}__stress` });
  const results = await page.call(run, { trials, seed });
  const stuck = results.filter((r) => r.overlap > STUCK_PX);
  for (const r of stuck)
    console.log(
      `trial ${r.trial}: ${r.kind} of ${r.mover} onto ${r.target}` +
        `${r.speed ? ` at ${r.speed} px/frame` : ""} ended ${r.overlap} px² inside it`,
    );
  const worst = Math.max(...results.map((r) => r.overlap));
  console.log(`${stuck.length} of ${results.length} trials stuck. Largest overlap ${worst} px².`);
  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  return stuck.length || page.errors.length ? 1 : 0;
});
process.exit(exitCode);
