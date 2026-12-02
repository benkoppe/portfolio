// Proves a change leaves the laser animation pixel-identical.
//   pnpm pin:record   before the change, saves every canvas at fixed points in a scripted session
//   pnpm pin          after the change, replays the session and diffs every layer pixel by pixel
// The page runs on a virtual clock with a seeded Math.random, so the same code draws the same
// frames. Baselines depend on the browser build, so record and compare on the same machine.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const mode = process.argv[2];
if (mode !== "record" && mode !== "compare") {
  console.error("usage: node scripts/pin.mjs record|compare");
  process.exit(2);
}
const BASELINE = ".pin/baseline.json";
const SITE_PORT = 4329;
const DEBUG_PORT = 9229 + Math.floor(Math.random() * 500);
const SITE = `http://127.0.0.1:${SITE_PORT}/`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retry(attempt) {
  for (let i = 0; i < 100; i++) {
    try {
      return await attempt();
    } catch {
      await sleep(150);
    }
  }
  throw new Error("timed out");
}

function findBrowser() {
  if (process.env.PIN_BROWSER) return process.env.PIN_BROWSER;
  const names = ["chromium", "google-chrome-stable", "google-chrome", "brave", "brave-browser"];
  const dirs = (process.env.PATH ?? "").split(delimiter);
  const found = names.find((name) => dirs.some((dir) => existsSync(join(dir, name))));
  if (!found) throw new Error("No Chromium-family browser on PATH. Set PIN_BROWSER.");
  return found;
}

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

class Page {
  #ws;
  #nextId = 0;
  #pending = new Map();
  errors = [];

  static async connect(port) {
    const page = new Page();
    await retry(async () => {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      page.#ws = ws;
    });
    page.#ws.onmessage = (message) => page.#receive(JSON.parse(message.data));
    await page.send("Page.enable");
    await page.send("Runtime.enable");
    return page;
  }

  #receive(msg) {
    if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params.exceptionDetails;
      this.errors.push(details.exception?.description ?? details.text);
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      this.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
    }
    const resolve = this.#pending.get(msg.id);
    if (resolve) {
      this.#pending.delete(msg.id);
      resolve(msg);
    }
  }

  send(method, params = {}) {
    const id = ++this.#nextId;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.#ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const { result } = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }
}

async function session(page) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: VIRTUAL_CLOCK });
  await page.send("Page.navigate", { url: SITE });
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

const profile = mkdtempSync(join(tmpdir(), "pin-"));
const server = spawn(
  "node_modules/.bin/astro",
  ["preview", "--host", "127.0.0.1", "--port", String(SITE_PORT)],
  {
    stdio: "ignore",
  },
);
const browser = spawn(
  findBrowser(),
  [
    "--headless=new",
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--hide-scrollbars",
    "about:blank",
  ],
  { stdio: "ignore" },
);

let exitCode = 1;
try {
  await retry(async () => {
    if (!(await fetch(SITE)).ok) throw new Error("not serving");
  });
  const page = await Page.connect(DEBUG_PORT);
  const current = await session(page);
  if (page.errors.length) console.error(`page errors:\n  ${page.errors.join("\n  ")}`);
  const frameCount = Object.keys(current.frames).length;

  if (mode === "record") {
    mkdirSync(".pin", { recursive: true });
    writeFileSync(BASELINE, JSON.stringify(current));
    console.log(`Recorded ${frameCount} frames to ${BASELINE}.`);
    exitCode = page.errors.length ? 1 : 0;
  } else {
    if (!existsSync(BASELINE)) throw new Error(`No baseline. Run pnpm pin:record before the change.`);
    const report = await compare(page, JSON.parse(readFileSync(BASELINE, "utf8")), current);
    for (const line of report) console.log(line);
    const ok = !report.length && !page.errors.length;
    console.log(ok ? `Equivalent. All ${frameCount} frames match the baseline.` : "Not equivalent.");
    exitCode = ok ? 0 : 1;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
} finally {
  browser.kill();
  server.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
process.exit(exitCode);
