import type { LaserData } from "./data";
import { createFx } from "./fx";
import { clamp, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import { CARRIAGE_H, machineFootprint } from "./machine";
import { createPhysics, HOME_FLIGHT } from "./physics";
import { layoutSheet, type Piece, type Sheet } from "./sheet";
import { planToolpath, sweep, type Toolpath } from "./toolpath";

const RESET_S = 0.9;
const FX_BLEED_PX = 160;
const DPR_CAP = 2;
const REPLAY_GAP_PX = 10;

type Phase =
  | { name: "cutting"; startedAt: number; lastT: number }
  | { name: "homing"; startedAt: number; from: Pt }
  | { name: "parked" };

type Kind = "cut" | "score";

interface Job {
  width: number;
  height: number;
  sheet: Sheet;
  path: Toolpath;
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  return ctx;
}

function stroke(ctx: CanvasRenderingContext2D, track: Pt[], width: number, color: string) {
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(track[0].x, track[0].y);
  for (let i = 1; i < track.length; i++) ctx.lineTo(track[i].x, track[i].y);
  ctx.stroke();
}

export function initLaser(root: HTMLElement) {
  const json = root.querySelector<HTMLScriptElement>("[data-laser-json]");
  const slot = root.querySelector<HTMLElement>("[data-laser-slot]");
  if (!json || !slot) return;
  const data: LaserData = JSON.parse(json.textContent ?? "");

  const layer = (name: string) => {
    const canvas = document.createElement("canvas");
    canvas.className = `laser-layer laser-${name}`;
    canvas.setAttribute("aria-hidden", "true");
    root.prepend(canvas);
    return context2d(canvas);
  };
  const fxCtx = layer("fx");
  const kerf = layer("kerf");
  const scorch = layer("scorch");
  const under = layer("under");
  const fx = createFx(fxCtx);
  const replayButton = root.querySelector<HTMLButtonElement>("[data-laser-replay]");

  const style = getComputedStyle(root);
  const underColor = style.getPropertyValue("--under").trim() || "#1f1c19";
  const physics = createPhysics({
    fill: style.getPropertyValue("--wood").trim() || "#f0e5d1",
    edge: "rgba(52,30,14,0.85)",
  });

  const slow = Number(new URLSearchParams(location.search).get("slow")) || 1;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const layout = (): Job => {
    const header = root.getBoundingClientRect();
    const width = header.width;
    const height = header.height;
    const dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
    for (const ctx of [under, scorch, kerf]) {
      ctx.canvas.width = Math.round(width * dpr);
      ctx.canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    fxCtx.canvas.width = Math.round(width * dpr);
    fxCtx.canvas.height = Math.round((height + FX_BLEED_PX) * dpr);
    fxCtx.canvas.style.height = `${height + FX_BLEED_PX}px`;
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fx.resize(width, height + FX_BLEED_PX);
    const sheet = layoutSheet(data, header, slot.getBoundingClientRect());
    return { width, height, sheet, path: planToolpath(sheet) };
  };

  let job = layout();
  let phase: Phase = { name: "parked" };
  let raf = 0;

  function burn(track: Pt[], kind: Kind) {
    if (track.length < 2) return;
    const score = kind === "score";
    stroke(scorch, track, score ? 4.5 : 7, "#5a3418");
    stroke(kerf, track, score ? 1.7 : 1.1, underColor);
  }

  function punch(piece: Piece) {
    const { width, height } = job;
    for (const ctx of [scorch, kerf]) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill(piece.path, "evenodd");
      ctx.restore();
    }
    under.save();
    under.clip(piece.path, "evenodd");
    under.fillStyle = underColor;
    under.fillRect(0, 0, width, height);
    under.shadowColor = "rgba(0,0,0,0.55)";
    under.shadowBlur = 7;
    under.shadowOffsetX = 1.5;
    under.shadowOffsetY = 3;
    // Filling a ring around the hole casts its shadow inward, clipped to the hole.
    const ring = new Path2D();
    ring.rect(-width, -height, width * 3, height * 3);
    ring.addPath(piece.path);
    under.fillStyle = "#000";
    under.fill(ring, "evenodd");
    under.restore();
  }

  function clearSheet() {
    for (const ctx of [under, scorch, kerf]) ctx.clearRect(0, 0, job.width, job.height);
    root.style.removeProperty("--laser-heal");
    fx.reset();
  }

  const viewportOrigin = (): Pt => {
    const header = root.getBoundingClientRect();
    return { x: header.left, y: header.top };
  };

  // Only the parked machine is solid. While working it moves above the sheet.
  function syncObstacles() {
    if (phase.name !== "parked") return physics.setObstacles([]);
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
    job = layout();
    clearSheet();
    if (reduced) return renderFinished();
    fx.idle(job.path.start);
    setPhase({ name: "cutting", startedAt: performance.now(), lastT: 0 });
    raf = requestAnimationFrame(cutFrame);
  }

  function cutFrame(now: number) {
    if (phase.name !== "cutting") return;
    const { path, sheet } = job;
    const t = (now - phase.startedAt) / 1000 / slow;
    const last = phase.lastT;
    phase.lastT = t;
    const freed: Piece[] = [];
    for (const m of path.moves) {
      if (m.kind !== "cut" && m.kind !== "score") continue;
      const from = clamp(last - m.t0, 0, m.dur);
      const to = clamp(t - m.t0, 0, m.dur);
      if (to > from) burn(sweep(m.stroke, from, to).pts, m.kind);
      if (m.kind === "cut" && m.frees && last < m.t0 + m.dur && m.t0 + m.dur <= t) freed.push(m.frees);
    }
    for (const piece of freed) {
      punch(piece);
      physics.add(piece.path, piece.bbox, viewportOrigin(), sheet.bodyStep);
    }
    fx.frame(path, t, Math.max(0, t - last));
    if (t < path.duration) raf = requestAnimationFrame(cutFrame);
    else park();
  }

  function park() {
    const { park } = job.sheet;
    fx.reset();
    fx.idle(park);
    setPhase({ name: "parked" });
    if (replayButton) {
      replayButton.style.left = `${park.x}px`;
      replayButton.style.top = `${park.y + CARRIAGE_H / 2 + REPLAY_GAP_PX}px`;
      replayButton.classList.add("is-shown");
    }
  }

  function renderFinished() {
    const { sheet } = job;
    clearSheet();
    for (const o of sheet.outlines) burn([...o.pts, o.pts[0]], "cut");
    burn(sheet.signature, "score");
    sheet.pieces.forEach(punch);
    park();
  }

  function replay() {
    if (reduced) return play();
    cancelAnimationFrame(raf);
    setPhase({ name: "homing", startedAt: performance.now(), from: fx.head });
    physics.home(RESET_S * slow * 1000, viewportOrigin);
    raf = requestAnimationFrame(homeFrame);
  }

  function homeFrame(now: number) {
    if (phase.name !== "homing") return;
    const a = clamp((now - phase.startedAt) / 1000 / slow / RESET_S, 0, 1);
    root.style.setProperty("--laser-heal", String(1 - smoothstep(HOME_FLIGHT, 1, a)));
    fx.idle(lerp(phase.from, job.path.start, easeInOut(a)));
    if (a < 1) raf = requestAnimationFrame(homeFrame);
    else {
      physics.clear();
      play();
    }
  }

  let lastWidth = root.getBoundingClientRect().width;
  new ResizeObserver(() => {
    const w = root.getBoundingClientRect().width;
    if (Math.abs(w - lastWidth) < 1) return;
    lastWidth = w;
    cancelAnimationFrame(raf);
    job = layout();
    renderFinished();
  }).observe(root);
  // The machine scrolls with the page, but the letters are fixed to the viewport.
  addEventListener("scroll", syncObstacles, { passive: true });
  replayButton?.addEventListener("click", replay);

  play();
}
