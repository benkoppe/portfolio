import { spawn } from "node:child_process";
import { dev, preview } from "astro";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function retry(attempt) {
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

/** A Chrome DevTools Protocol connection to one tab. */
export class Page {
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

  /** Runs `fn` in the page with JSON-serialisable `args` and returns its result. */
  call(fn, ...args) {
    return this.eval(`(${fn})(...${JSON.stringify(args)})`);
  }
}

/**
 * Serves the site in-process (built output for "preview", source for "dev") and opens a headless
 * browser on a 1280x800 viewport. Runs `use(page, siteUrl)`, then shuts both down.
 */
export async function withSite(mode, use) {
  const port = 4329 + Math.floor(Math.random() * 50);
  const debugPort = 9229 + Math.floor(Math.random() * 500);
  const site = `http://127.0.0.1:${port}/`;
  const profile = mkdtempSync(join(tmpdir(), "laser-"));
  const config = { root: process.cwd(), server: { host: "127.0.0.1", port }, logLevel: "silent" };
  const server = await (mode === "dev" ? dev(config) : preview(config));
  const browser = spawn(
    findBrowser(),
    [
      "--headless=new",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--hide-scrollbars",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  try {
    const page = await Page.connect(debugPort);
    await page.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    return await use(page, site);
  } finally {
    browser.kill();
    await server.stop();
    await sleep(300);
    rmSync(profile, { recursive: true, force: true });
  }
}
