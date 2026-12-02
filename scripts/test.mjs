// End-to-end smoke check (cut, drag/throw, replay, mid-cut replay) + physics invariants
// (no lodged letters, cursor tracking, post-shake swing damping, fling/drop release).
//   pnpm test [trials] [seed]
import { retry, withSite } from "./lib/browser.mjs";

const trials = Number(process.argv[2] ?? 24);
const seed = Number(process.argv[3] ?? 1);

const VIRTUAL_CLOCK = `(() => {
  let now = 0;
  let nextId = 1;
  const queue = new Map();
  performance.now = () => now;
  window.requestAnimationFrame = (cb) => { const id = nextId++; queue.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => queue.delete(id);
  window.__advance = (ms) => {
    const end = now + ms;
    while (now < end - 1e-9) {
      now = Math.min(end, now + 1000 / 60);
      const due = [...queue.values()];
      queue.clear();
      for (const cb of due) cb(now);
    }
  };
})();`;

async function smokeTest(page, site) {
  const { result } = await page.send("Page.addScriptToEvaluateOnNewDocument", { source: VIRTUAL_CLOCK });
  await page.send("Page.navigate", { url: site });
  await retry(async () => {
    if (!(await page.eval(`document.querySelectorAll("canvas").length >= 5`))) throw new Error("not ready");
  });

  const advance = (ms) => page.eval(`__advance(${ms})`);
  const pointer = (type, x, y) =>
    page.eval(
      `dispatchEvent(new PointerEvent("${type}", { clientX: ${x}, clientY: ${y}, pointerId: 7, button: 0, buttons: ${type === "pointerup" ? 0 : 1}, pointerType: "mouse", bubbles: true, cancelable: true }))`,
    );

  const underRightEdge = () =>
    page.eval(`(() => {
      const c = document.querySelector(".laser-under");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let x = c.width - 1; x >= 0; x -= 2)
        for (let y = 0; y < c.height; y += 2)
          if (d[(y * c.width + x) * 4 + 3] > 200) return x;
      return 0;
    })()`);

  // Full cut + settle.
  await advance(12000);
  const initialEdge = await underRightEdge();
  const replayShown = await page.eval(
    `document.querySelector("[data-laser-replay]")?.classList.contains("is-shown")`,
  );
  if (!replayShown) throw new Error("Replay button did not appear after cut");

  // Grab and fling a fallen letter.
  const grab = await page.eval(`(() => {
    const c = document.querySelector(".laser-physics");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let x = c.width - 1; x > 0; x -= 2)
      for (let y = c.height - 1; y > c.height * 0.5; y -= 2)
        if (d[(y * c.width + x) * 4 + 3] === 255) return [x, y - 3];
    return null;
  })()`);
  if (!grab) throw new Error("No fallen letter found on physics canvas");

  const [gx, gy] = grab;
  await pointer("pointerdown", gx, gy);
  for (let i = 1; i <= 15; i++) {
    await pointer("pointermove", gx - i * 12, gy - i * 22);
    await advance(1000 / 60);
  }
  await pointer("pointerup", gx - 180, gy - 330);
  await advance(1500);

  // Replay #1 (parked), then interrupt mid-cut with spam clicks: should stay on primary artwork.
  await page.eval(`document.querySelector("[data-laser-replay]").click()`);
  await advance(1500);
  const stillShown = await page.eval(
    `document.querySelector("[data-laser-replay]")?.classList.contains("is-shown")`,
  );
  if (!stillShown) throw new Error("Replay button disappeared during replay");
  await page.eval(`document.querySelector("[data-laser-replay]").click()`);
  await advance(12000);
  const afterSpamEdge = await underRightEdge();
  if (Math.abs(afterSpamEdge - initialEdge) > 10) {
    throw new Error(`Mid-cut spam advanced easter egg (${afterSpamEdge} vs ${initialEdge})`);
  }

  // Replay #2 (parked): should cut the easter egg ("Hi :)").
  await page.eval(`document.querySelector("[data-laser-replay]").click()`);
  await advance(12000);
  const eggEdge = await underRightEdge();
  if (eggEdge >= initialEdge - 40) {
    throw new Error(`Easter egg did not trigger on 2nd parked replay (${eggEdge} vs ${initialEdge})`);
  }

  // Replay #3 (parked): should return to primary artwork.
  await page.eval(`document.querySelector("[data-laser-replay]").click()`);
  await advance(12000);
  const resetEdge = await underRightEdge();
  if (Math.abs(resetEdge - initialEdge) > 10) {
    throw new Error(`Did not return to primary artwork after easter egg (${resetEdge} vs ${initialEdge})`);
  }

  await page.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: result.identifier });
}

/** Runs in the page. Exercises collision trials plus drag, swing, and fling invariants. */
async function physicsSuite({ trials, seed }) {
  const html = await (await fetch("/")).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const data = JSON.parse(doc.querySelector("[data-laser-json]")?.textContent ?? "");
  const { layoutSheet } = await import("/src/laser/sheet.ts");
  const { bodyStepFor, Physics } = await import("/src/laser/physics/index.ts");

  let state = seed | 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const random = (lo, hi) => lo + Math.random() * (hi - lo);

  let now = 0;
  performance.now = () => now;
  const FRAME_MS = 1000 / 60;
  const width = innerWidth;
  const height = innerHeight;
  const slotWidth = 340;
  const slot = new DOMRect(470, 120, slotWidth, (slotWidth * data.h) / data.w);
  const sheet = layoutSheet(data, new DOMRect(0, 0, width, 400), slot);
  const bodyStep = bodyStepFor(slot.height);
  const hit = document.createElement("canvas").getContext("2d");

  const bodyMatrix = (body) => new DOMMatrix().translate(body.x, body.y).rotate((body.angle * 180) / Math.PI);

  const findLocalPoint = (body, furthest) => {
    let found = null;
    for (let r = 0; r < 90 && (furthest || !found); r++) {
      for (let a = 0; a < 48 && (furthest || !found); a++) {
        const p = new DOMPoint(r * Math.cos((a / 48) * Math.PI * 2), r * Math.sin((a / 48) * Math.PI * 2));
        if (hit.isPointInPath(body.shape.path, p.x, p.y, "evenodd")) found = p;
      }
    }
    return found;
  };

  function createHarness(pointerId) {
    const ctx = document.createElement("canvas").getContext("2d");
    const lifetime = new AbortController();
    let due = false;
    const physics = new Physics({
      ctx,
      colors: { fill: "#000", edge: "#000" },
      requestFrame: () => {
        due = true;
      },
      signal: lifetime.signal,
    });
    const frame = () => {
      now += FRAME_MS;
      if (due) {
        due = false;
        physics.frame(now);
      }
    };
    const advance = (ms) => {
      const end = now + ms;
      while (now < end) frame();
    };
    const pointer = (type, x, y) =>
      dispatchEvent(
        new PointerEvent(type, {
          clientX: x,
          clientY: y,
          pointerId,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          pointerType: "mouse",
          bubbles: true,
          cancelable: true,
        }),
      );
    return { physics, frame, advance, pointer, dispose: () => lifetime.abort() };
  }

  // 1. Collision lodging trials across every pair and interaction kind.
  const letters = [...doc.title.replace(/\s/g, "")];
  const labels = sheet.pieces.map((_, i) =>
    letters.length === sheet.pieces.length ? `"${letters[i]}"` : `piece ${i}`,
  );
  const KINDS = ["drop", "throw", "sweep", "press"];
  const EDGE_PX = 3;
  const pairs = [];
  for (let a = 0; a < sheet.pieces.length; a++) {
    for (let b = 0; b < sheet.pieces.length; b++) if (a !== b) pairs.push([a, b]);
  }

  const makeLayer = () => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.getContext("2d");
  };

  const collisions = [];
  for (let trial = 0; trial < trials; trial++) {
    const [moverIndex, targetIndex] = pairs[trial % pairs.length];
    const kind = KINDS[Math.floor(trial / pairs.length) % KINDS.length];
    const { physics, frame, advance, pointer, dispose } = createHarness(3);

    const bodies = sheet.pieces.map((piece) => {
      physics.add(piece, { x: 0, y: 0 }, bodyStep);
      const body = physics.bodies[physics.bodies.length - 1];
      frame();
      return body;
    });
    advance(3000);

    const mover = bodies[moverIndex];
    const target = bodies[targetIndex];
    // Back the target against the left wall on half of throws to test high-speed pinching.
    if (kind === "throw" && trial % 2 === 0) {
      target.x = 70;
      target.y = height - 70;
      target.asleep = false;
      advance(1000);
    }
    const grab = bodyMatrix(mover).transformPoint(findLocalPoint(mover, false));
    const offsetX = kind === "drop" || kind === "press" ? random(-40, 40) : random(140, 340);
    const above = { x: Math.min(width - 100, target.x + offsetX), y: random(100, 320) };

    pointer("pointerdown", grab.x, grab.y);
    for (let i = 1; i <= 30; i++) {
      pointer("pointermove", grab.x + ((above.x - grab.x) * i) / 30, grab.y + ((above.y - grab.y) * i) / 30);
      frame();
    }
    advance(400);

    let speed = 0;
    let release = above;
    const toward = (to, frames) => {
      const from = release;
      for (let i = 1; i <= frames; i++) {
        release = { x: from.x + ((to.x - from.x) * i) / frames, y: from.y + ((to.y - from.y) * i) / frames };
        pointer("pointermove", release.x, release.y);
        frame();
      }
    };
    if (kind === "sweep") {
      speed = random(40, 240);
      const far = { x: 2 * target.x - above.x, y: 2 * target.y - above.y };
      toward(far, Math.max(2, Math.ceil(Math.hypot(far.x - above.x, far.y - above.y) / speed)));
    } else if (kind === "press") {
      toward({ x: target.x, y: target.y }, 20);
      advance(1000);
    } else if (kind === "throw") {
      speed = random(80, 260);
      const dx = target.x - above.x;
      const dy = target.y - above.y;
      const len = Math.hypot(dx, dy);
      release = { ...above };
      const steps = Math.max(2, Math.floor(len / speed));
      for (let i = 0; i < steps; i++) {
        release = { x: release.x + (dx / len) * speed, y: release.y + (dy / len) * speed };
        pointer("pointermove", release.x, release.y);
        frame();
      }
    }
    pointer("pointerup", release.x, release.y);
    advance(4000);

    // Measure outer-outline overlap (shaved by EDGE_PX) to catch both wood-in-wood and counter-hole traps.
    const g = makeLayer();
    g.globalCompositeOperation = "lighter";
    for (const [body, idx] of [
      [mover, moverIndex],
      [target, targetIndex],
    ]) {
      const own = makeLayer();
      const outline = new Path2D();
      outline.addPath(sheet.pieces[idx].outline.path, new DOMMatrix().translate(-body.home.x, -body.home.y));
      own.setTransform(bodyMatrix(body));
      own.fillStyle = "rgb(100,0,0)";
      own.fill(outline);
      own.globalCompositeOperation = "destination-out";
      own.lineWidth = 2 * EDGE_PX;
      own.stroke(outline);
      g.drawImage(own.canvas, 0, 0);
    }
    const pixels = g.getImageData(0, 0, width, height).data;
    let overlap = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150) overlap++;

    collisions.push({
      trial,
      kind,
      mover: labels[moverIndex],
      target: labels[targetIndex],
      speed: Math.round(speed),
      overlap,
    });
    dispose();
  }

  // 2. Cursor tracking, post-shake swing damping, and fling/drop release velocity.
  const { physics, frame, pointer, dispose } = createHarness(5);
  physics.add(sheet.pieces[0], { x: 0, y: 0 }, bodyStep);
  const body = physics.bodies[0];
  for (let i = 0; i < 240; i++) frame();

  const local = findLocalPoint(body, true);
  const start = bodyMatrix(body).transformPoint(local);
  pointer("pointerdown", start.x, start.y);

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

  const trails = [];
  let angle = 0;
  for (const speed of [300, 1000, 2000, 4000, 7000]) {
    let worst = 0;
    for (let i = 0; i < 60; i++) {
      angle += speed / 60 / radius;
      const x = centre.x + radius * Math.cos(angle);
      const y = centre.y + radius * Math.sin(angle);
      pointer("pointermove", x, y);
      frame();
      if (i >= 10) {
        const p = bodyMatrix(body).transformPoint(local);
        worst = Math.max(worst, Math.hypot(p.x - x, p.y - y));
      }
    }
    trails.push({ speed, worst });
  }

  // Shake hard then hold still: swing should die down.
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
  pointer("pointerup", rest.x, rest.y);

  // 1800 px/s swipe + 33ms button-lift pause should fling; 167ms pause should drop cleanly.
  const measureReleaseSpeedX = (pauseFrames) => {
    for (let i = 0; i < 180; i++) frame();
    const grabAt = bodyMatrix(body).transformPoint(local);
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
      x += 30;
      pointer("pointermove", x, origin.y);
      frame();
    }
    for (let i = 0; i < pauseFrames; i++) frame();
    const beforePin = bodyMatrix(body).transformPoint(local);
    pointer("pointerup", x, origin.y);
    frame();
    const afterPin = bodyMatrix(body).transformPoint(local);
    return (afterPin.x - beforePin.x) * 60;
  };
  const flingSpeedX = measureReleaseSpeedX(2);
  const dropSpeedX = measureReleaseSpeedX(10);

  dispose();
  return { collisions, trails, turnsAfterShake: turned / (2 * Math.PI), flingSpeedX, dropSpeedX };
}

const STUCK_PX = 40;
const MAX_TRAIL_PX = 1;
const MAX_TURNS_AFTER_SHAKE = 1;
const MIN_FLING_SPEED = 1400;
const MAX_DROP_SPEED = 50;

const exitCode = await withSite(async (page, site) => {
  await smokeTest(page, site);
  console.log("Smoke test passed (cut, drag/fling, replay, mid-cut replay).");

  await page.send("Page.navigate", { url: `${site}__test` });
  const { collisions, trails, turnsAfterShake, flingSpeedX, dropSpeedX } = await page.call(physicsSuite, {
    trials,
    seed,
  });

  const stuck = collisions.filter((r) => r.overlap > STUCK_PX);
  for (const r of stuck) {
    console.log(
      `trial ${r.trial}: ${r.kind} of ${r.mover} onto ${r.target}` +
        `${r.speed ? ` at ${r.speed} px/frame` : ""} ended ${r.overlap} px² inside it`,
    );
  }
  const worst = collisions.reduce((a, b) => (b.overlap > a.overlap ? b : a));
  console.log(`${stuck.length} of ${collisions.length} trials stuck. Largest overlap ${worst.overlap} px².`);

  const worstTrail = Math.max(...trails.map((t) => t.worst));
  console.log(
    `Cursor tracking worst lag: ${worstTrail.toFixed(1)} px (300–7000 px/s). ` +
      `Post-shake turns: ${turnsAfterShake.toFixed(2)}. ` +
      `Fling/drop speed: ${Math.round(flingSpeedX)} / ${Math.round(dropSpeedX)} px/s.`,
  );

  const failed =
    stuck.length > 0 ||
    worstTrail > MAX_TRAIL_PX ||
    turnsAfterShake > MAX_TURNS_AFTER_SHAKE ||
    flingSpeedX < MIN_FLING_SPEED ||
    Math.abs(dropSpeedX) > MAX_DROP_SPEED ||
    page.errors.length > 0;

  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  return failed ? 1 : 0;
});
process.exit(exitCode);
