// Proves a change leaves the laser animation pixel-identical.
//   pnpm pin:record   before the change, saves every canvas at fixed points in a scripted session
//   pnpm pin          after the change, replays the session and diffs every layer pixel by pixel
// The page runs on a virtual clock with a seeded Math.random, so the same code draws the same
// frames. Baselines depend on the browser build, so record and compare on the same machine.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { retry, withSite } from "./lib/browser.mjs";

const mode = process.argv[2];
if (mode !== "record" && mode !== "compare") {
  console.error("usage: node scripts/pin.mjs record|compare");
  process.exit(2);
}
const BASELINE = ".pin/baseline.json";

const VIRTUAL_CLOCK = `(() => {
  let now = 0;
  let nextId = 1;
  const queue = new Map();
  performance.now = () => now;
  window.requestAnimationFrame = (cb) => { const id = nextId++; queue.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => queue.delete(id);
  let seed = 0x2f6b9a1d;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  window.__advance = (ms) => {
    const end = now + ms;
    while (now < end - 1e-9) {
      now = Math.min(end, now + 1000 / 60);
      const due = [...queue.values()];
      queue.clear();
      for (const cb of due) cb(now);
    }
  };
  addEventListener("DOMContentLoaded", () => {
    const style = document.createElement("style");
    style.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }";
    document.head.append(style);
  });
})();`;

const DIFF = `async (a, b) => {
  const load = (src) => new Promise((resolve) => { const img = new Image(); img.onload = () => resolve(img); img.src = src; });
  const [A, B] = await Promise.all([load(a), load(b)]);
  if (A.width !== B.width || A.height !== B.height) return { differ: -1, max: 255 };
  const canvas = document.createElement("canvas");
  canvas.width = A.width;
  canvas.height = A.height;
  const g = canvas.getContext("2d");
  g.drawImage(A, 0, 0);
  const da = g.getImageData(0, 0, A.width, A.height).data;
  g.clearRect(0, 0, A.width, A.height);
  g.drawImage(B, 0, 0);
  const db = g.getImageData(0, 0, A.width, A.height).data;
  let differ = 0;
  let max = 0;
  for (let i = 0; i < da.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 4; k++) d = Math.max(d, Math.abs(da[i + k] - db[i + k]));
    if (d > 2) differ++;
    max = Math.max(max, d);
  }
  return { differ, max };
}`;

async function session(page, site) {
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: VIRTUAL_CLOCK });
  await page.send("Page.navigate", { url: site });
  await retry(async () => {
    if (!(await page.eval(`document.querySelectorAll("canvas").length >= 5`))) throw new Error("not ready");
  });

  const frames = {};
  const screenshots = new Set(["cut@3500", "cut@9500", "settled", "thrown", "replay@750", "replay@1200"]);
  const advance = (ms) => page.eval(`__advance(${ms})`);
  const capture = async (name) => {
    frames[name] = await page.eval(
      `Object.fromEntries([...document.querySelectorAll("canvas")].filter((c) => c.width > 0).map((c) => [c.className.replace(/\\s+/g, "."), c.toDataURL()]))`,
    );
    if (screenshots.has(name)) {
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      frames[name].screen = `data:image/png;base64,${shot.result.data}`;
    }
  };
  const pointer = (type, x, y) =>
    page.eval(
      `dispatchEvent(new PointerEvent("${type}", { clientX: ${x}, clientY: ${y}, pointerId: 7, button: 0, buttons: ${type === "pointerup" ? 0 : 1}, pointerType: "mouse", bubbles: true, cancelable: true }))`,
    );

  const json = await page.eval(`document.querySelector("[data-laser-json]").textContent`);
  let t = 0;
  for (const mark of [200, 1000, 2000, 3500, 5000, 6500, 8000, 9500]) {
    await advance(mark - t);
    t = mark;
    await capture(`cut@${mark}`);
  }
  await advance(4000);
  await capture("settled");

  const grab = await page.eval(`(() => {
    const c = document.querySelector(".laser-physics");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    for (let x = c.width - 1; x > 0; x -= 2)
      for (let y = c.height - 1; y > c.height * 0.5; y -= 2) if (d[(y * c.width + x) * 4 + 3] === 255) return [x, y - 3];
    return null;
  })()`);
  if (!grab) throw new Error("No fallen letter to drag");
  const [gx, gy] = grab;
  await pointer("pointerdown", gx, gy);
  for (let i = 1; i <= 20; i++) {
    await pointer("pointermove", gx - i * 12, gy - i * 22);
    await advance(1000 / 60);
  }
  await capture("dragging");
  await pointer("pointerup", gx - 240, gy - 440);
  await advance(3000);
  await capture("thrown");

  await page.eval(`document.querySelector("[data-laser-replay]").click()`);
  for (const [step, mark] of [
    [300, 300],
    [450, 750],
    [450, 1200],
    [1800, 3000],
  ]) {
    await advance(step);
    await capture(`replay@${mark}`);
  }
  return { json, frames };
}

async function compare(page, base, current) {
  await page.send("Page.navigate", { url: "about:blank" });
  const report = [];
  if (base.json !== current.json) report.push("build JSON differs");
  for (const [name, layers] of Object.entries(base.frames)) {
    for (const [layer, url] of Object.entries(layers)) {
      const now = current.frames[name]?.[layer];
      if (!now) {
        report.push(`${name} ${layer}: missing`);
        continue;
      }
      const { differ, max } = await page.eval(`(${DIFF})(${JSON.stringify(url)}, ${JSON.stringify(now)})`);
      if (differ)
        report.push(`${name} ${layer}: ${differ < 0 ? "size changed" : `${differ} px differ (max ${max})`}`);
    }
  }
  return report;
}

const exitCode = await withSite("preview", async (page, site) => {
  const current = await session(page, site);
  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  const frameCount = Object.keys(current.frames).length;

  if (mode === "record") {
    mkdirSync(".pin", { recursive: true });
    writeFileSync(BASELINE, JSON.stringify(current));
    console.log(`Recorded ${frameCount} frames to ${BASELINE}.`);
    return page.errors.length ? 1 : 0;
  }
  if (!existsSync(BASELINE)) throw new Error("No baseline. Run pnpm pin:record before the change.");
  const report = await compare(page, JSON.parse(readFileSync(BASELINE, "utf8")), current);
  for (const line of report) console.log(line);
  const ok = !report.length && !page.errors.length;
  console.log(ok ? `Equivalent. All ${frameCount} frames match the baseline.` : "Not equivalent.");
  return ok ? 0 : 1;
});
process.exit(exitCode);
