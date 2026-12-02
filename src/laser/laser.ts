/**
 * A top-down laser cutter that cuts the name out of the page, signs it, and parks.
 *
 * Canvas layers (bottom → top), all in header px:
 *   under   the holes: the machine bed seen through the cuts, with inner shadows
 *   scorch  the faint burn halo along every cut (blurred in CSS)
 *   kerf    the cut line itself
 *   fx      the beam's effects and the machine (fx.ts)
 * Freed letters are handed to the physics sim (physics.ts), which owns its own viewport layer.
 */
import type { LaserData } from "./artwork";
import { clamp, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import { createFx } from "./fx";
import { CARRIAGE_H, machineFootprint } from "./machine";
import { createPhysics, HOME_FLIGHT } from "./physics";
import { layoutSheet, type Piece, type Sheet } from "./sheet";
import { planToolpath, sweep, type Toolpath } from "./toolpath";

const RESET = 0.9; // replay: seconds for the letters to fly home while the head returns
const FX_BLEED = 160; // px the fx layer extends below the header, so shadows fade out
const DPR_CAP = 2;

type Phase =
  | { name: "cutting"; startedAt: number; lastT: number }
  | { name: "homing"; startedAt: number; from: Pt }
  | { name: "parked" };

export function initLaser(root: HTMLElement) {
  const json = root.querySelector<HTMLScriptElement>("[data-laser-json]");
  const slot = root.querySelector<HTMLElement>("[data-laser-slot]");
  if (!json || !slot) return;
  const data: LaserData = JSON.parse(json.textContent!);

  // Prepended top-first, so the DOM order is bottom → top.
  const layer = (name: string) => {
    const c = document.createElement("canvas");
    c.className = `laser-layer laser-${name}`;
    c.setAttribute("aria-hidden", "true");
    root.prepend(c);
    return c;
  };
  const fxCanvas = layer("fx");
  const [kerf, scorch, under] = ["kerf", "scorch", "under"].map((n) => layer(n).getContext("2d")!);
  const fx = createFx(fxCanvas.getContext("2d")!);
  const replayButton = root.querySelector<HTMLButtonElement>("[data-laser-replay]");

  const style = getComputedStyle(root);
  const underColor = style.getPropertyValue("--under").trim() || "#1f1c19";
  // Cut edges in wood come out charred.
  const physics = createPhysics({
    fill: style.getPropertyValue("--wood").trim() || "#f0e5d1",
    edge: "rgba(52,30,14,0.85)",
  });

  const slow = Number(new URLSearchParams(location.search).get("slow")) || 1;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  let W = 0,
    H = 0;
  let sheet: Sheet;
  let path: Toolpath | undefined;
  let phase: Phase = { name: "parked" };
  let raf = 0;

  function layout() {
    const header = root.getBoundingClientRect();
    W = header.width;
    H = header.height;
    const dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
    for (const ctx of [under, scorch, kerf]) {
      ctx.canvas.width = Math.round(W * dpr);
      ctx.canvas.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const fxCtx = fxCanvas.getContext("2d")!;
    fxCanvas.width = Math.round(W * dpr);
    fxCanvas.height = Math.round((H + FX_BLEED) * dpr);
    fxCanvas.style.height = `${H + FX_BLEED}px`;
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fx.resize(W, H + FX_BLEED);
    sheet = layoutSheet(data, header, slot!.getBoundingClientRect());
    path = planToolpath(sheet);
  }

  /** Burn marks along a track. The signature's line work is a slightly wider through-cut. */
  function burn(track: Pt[], kind: "cut" | "score") {
    if (track.length < 2) return;
    for (const [ctx, width, color] of [
      [scorch, kind === "score" ? 4.5 : 7, "#5a3418"],
      [kerf, kind === "score" ? 1.7 : 1.1, underColor],
    ] as const) {
      ctx.lineWidth = width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(track[0].x, track[0].y);
      for (let i = 1; i < track.length; i++) ctx.lineTo(track[i].x, track[i].y);
      ctx.stroke();
    }
  }

  /** A freed piece leaves the sheet: its marks go with it, and the hole shows the bed. */
  function punch(piece: Piece) {
    for (const ctx of [scorch, kerf]) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill(piece.path, "evenodd");
      ctx.restore();
    }
    // The bed, with an inner shadow where the edge of the sheet casts onto it.
    under.save();
    under.clip(piece.path, "evenodd");
    under.fillStyle = underColor;
    under.fillRect(0, 0, W, H);
    under.shadowColor = "rgba(0,0,0,0.55)";
    under.shadowBlur = 7;
    under.shadowOffsetX = 1.5;
    under.shadowOffsetY = 3;
    const ring = new Path2D();
    ring.rect(-W, -H, W * 3, H * 3);
    ring.addPath(piece.path);
    under.fillStyle = "#000";
    under.fill(ring, "evenodd");
    under.restore();
  }

  function clearSheet() {
    for (const ctx of [under, scorch, kerf]) ctx.clearRect(0, 0, W, H);
    root.style.removeProperty("--laser-heal");
    fx.reset();
  }

  const viewportOrigin = (): Pt => {
    const header = root.getBoundingClientRect();
    return { x: header.left, y: header.top };
  };

  /** Only the parked machine is solid: while working it moves above the sheet. */
  function syncObstacles() {
    if (phase.name !== "parked" || !path) return physics.setObstacles([]);
    const header = root.getBoundingClientRect();
    physics.setObstacles(
      machineFootprint({ x: fx.head.x + header.left, y: fx.head.y + header.top }, header.right),
    );
  }

  function setPhase(next: Phase) {
    phase = next;
    syncObstacles();
  }

  function play() {
    cancelAnimationFrame(raf);
    layout();
    clearSheet();
    if (reduced) return renderFinished();
    fx.idle(path!.start);
    setPhase({ name: "cutting", startedAt: performance.now(), lastT: 0 });
    raf = requestAnimationFrame(cutFrame);
  }

  /** Burn everything the beam covered since the last frame, then drop what that freed. */
  function cutFrame(now: number) {
    if (phase.name !== "cutting" || !path) return;
    const t = (now - phase.startedAt) / 1000 / slow;
    const last = phase.lastT;
    phase.lastT = t;
    const freed: Piece[] = [];
    for (const m of path.moves) {
      if (m.kind !== "cut" && m.kind !== "score") continue;
      const from = clamp(last - m.t0, 0, m.dur),
        to = clamp(t - m.t0, 0, m.dur);
      if (to > from) burn(sweep(m.stroke, from, to).pts, m.kind);
      if (m.kind === "cut" && m.frees && last < m.t0 + m.dur && m.t0 + m.dur <= t) freed.push(m.frees);
    }
    for (const piece of freed) {
      punch(piece);
      // The freed letter becomes a physical body, starting exactly where it was cut.
      physics.add(piece.path, piece.bbox, viewportOrigin(), sheet.bodyStep);
    }
    fx.frame(path, t, Math.max(0, t - last));
    if (t < path.duration) raf = requestAnimationFrame(cutFrame);
    else park();
  }

  function park() {
    fx.reset();
    fx.idle(sheet.park);
    setPhase({ name: "parked" });
    // The replay control appears under the parked head after the first cut, and stays.
    if (replayButton) {
      replayButton.style.left = `${sheet.park.x}px`;
      replayButton.style.top = `${sheet.park.y + CARRIAGE_H / 2 + 10}px`;
      replayButton.classList.add("is-shown");
    }
  }

  /** The finished job in one go (reduced motion, or after a resize): no letters are freed. */
  function renderFinished() {
    clearSheet();
    for (const o of sheet.outlines) burn([...o.pts, o.pts[0]], "cut");
    burn(sheet.signature, "score");
    sheet.pieces.forEach(punch);
    park();
  }

  /** Fly the letters home and the head back to its start while the sheet heals, then cut again. */
  function replay() {
    if (reduced || !path) return play();
    cancelAnimationFrame(raf);
    setPhase({ name: "homing", startedAt: performance.now(), from: fx.head });
    physics.home(RESET * slow * 1000, viewportOrigin);
    raf = requestAnimationFrame(homeFrame);
  }

  function homeFrame(now: number) {
    if (phase.name !== "homing" || !path) return;
    const a = clamp((now - phase.startedAt) / 1000 / slow / RESET, 0, 1);
    // The holes, scorch and kerf heal back into fresh wood as the letters seat (see the CSS).
    root.style.setProperty("--laser-heal", String(1 - smoothstep(HOME_FLIGHT, 1, a)));
    fx.idle(lerp(phase.from, path.start, easeInOut(a)));
    if (a < 1) raf = requestAnimationFrame(homeFrame);
    else {
      physics.clear();
      play();
    }
  }

  let lastWidth = root.getBoundingClientRect().width;
  new ResizeObserver(() => {
    const w = root.getBoundingClientRect().width;
    if (Math.abs(w - lastWidth) < 1 || !path) return;
    lastWidth = w;
    cancelAnimationFrame(raf);
    layout();
    renderFinished();
  }).observe(root);
  // The machine scrolls with the page, but the letters are fixed to the viewport.
  addEventListener("scroll", syncObstacles, { passive: true });
  replayButton?.addEventListener("click", replay);

  play();
}
