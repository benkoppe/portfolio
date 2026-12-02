import { context2d } from "./canvas";
import type { LaserData } from "./data";
import { createFx } from "./fx";
import { clamp, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import { CARRIAGE_H, machineFootprint } from "./machine";
import { createPhysics, HOME_FLIGHT } from "./physics";
import { layoutSheet, type Piece, type Sheet } from "./sheet";
import { planToolpath, sweep, type BeamKind, type Toolpath } from "./toolpath";

const RESET_S = 0.9;
const FX_BLEED_PX = 160;
const DPR_CAP = 2;
const REPLAY_GAP_PX = 10;

interface CuttingPhase {
  name: "cutting";
  startedAt: number;
  lastT: number;
}

interface HomingPhase {
  name: "homing";
  startedAt: number;
  from: Pt;
}

type Phase = CuttingPhase | HomingPhase | { name: "parked" };

interface Job {
  width: number;
  height: number;
  sheet: Sheet;
  path: Toolpath;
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

/** Starts the cut, and returns a function that removes everything it added to the page. */
export function initLaser(root: HTMLElement): (() => void) | undefined {
  const json = root.querySelector<HTMLScriptElement>("[data-laser-json]");
  const slot = root.querySelector<HTMLElement>("[data-laser-slot]");
  if (!json || !slot) return;
  const data: LaserData = JSON.parse(json.textContent ?? "");

  const lifetime = new AbortController();
  const { signal } = lifetime;
  const canvases: HTMLCanvasElement[] = [];
  const canvas = (className: string) => {
    const el = document.createElement("canvas");
    el.className = className;
    el.setAttribute("aria-hidden", "true");
    canvases.push(el);
    return el;
  };
  const layer = (name: string) => {
    const el = canvas(`laser-layer laser-${name}`);
    root.prepend(el);
    return context2d(el);
  };
  const fxCtx = layer("fx");
  const kerf = layer("kerf");
  const scorch = layer("scorch");
  const under = layer("under");
  const fx = createFx(fxCtx);
  const replayButton = root.querySelector<HTMLButtonElement>("[data-laser-replay]");

  // One animation frame drives both the cut and the physics, physics first.
  let frameId = 0;
  let physicsDue = false;
  const requestFrame = () => {
    if (!frameId) frameId = requestAnimationFrame(tick);
  };

  const style = getComputedStyle(root);
  const underColor = style.getPropertyValue("--under").trim() || "#1f1c19";
  const physicsCanvas = canvas("laser-physics");
  document.body.append(physicsCanvas);
  const physics = createPhysics({
    ctx: context2d(physicsCanvas),
    colors: { fill: style.getPropertyValue("--wood").trim() || "#f0e5d1", edge: "rgba(52,30,14,0.85)" },
    requestFrame: () => {
      physicsDue = true;
      requestFrame();
    },
    signal,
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

  function tick(now: number) {
    frameId = 0;
    if (physicsDue) {
      physicsDue = false;
      physics.frame(now);
    }
    if (phase.name === "cutting") cutFrame(phase, now);
    else if (phase.name === "homing") homeFrame(phase, now);
  }

  function burn(track: Pt[], kind: BeamKind) {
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

  /** Cutting and homing animate, so entering either asks for a frame. */
  function setPhase(next: Phase) {
    phase = next;
    syncObstacles();
    if (next.name !== "parked") requestFrame();
  }

  function play() {
    job = layout();
    clearSheet();
    if (reduced) return renderFinished();
    fx.idle(job.path.start);
    setPhase({ name: "cutting", startedAt: performance.now(), lastT: 0 });
  }

  function cutFrame(cutting: CuttingPhase, now: number) {
    const { path, sheet } = job;
    const t = (now - cutting.startedAt) / 1000 / slow;
    const last = cutting.lastT;
    cutting.lastT = t;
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
      physics.add(piece, viewportOrigin(), sheet.bodyStep);
    }
    fx.frame(path, t, Math.max(0, t - last));
    if (t < path.duration) requestFrame();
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
    setPhase({ name: "homing", startedAt: performance.now(), from: fx.head });
    physics.home(RESET_S * slow * 1000, viewportOrigin);
  }

  function homeFrame(homing: HomingPhase, now: number) {
    const a = clamp((now - homing.startedAt) / 1000 / slow / RESET_S, 0, 1);
    root.style.setProperty("--laser-heal", String(1 - smoothstep(HOME_FLIGHT, 1, a)));
    fx.idle(lerp(homing.from, job.path.start, easeInOut(a)));
    if (a < 1) requestFrame();
    else {
      physics.clear();
      play();
    }
  }

  let lastWidth = root.getBoundingClientRect().width;
  const resizeObserver = new ResizeObserver(() => {
    const w = root.getBoundingClientRect().width;
    if (Math.abs(w - lastWidth) < 1) return;
    lastWidth = w;
    job = layout();
    renderFinished();
  });
  resizeObserver.observe(root);
  // The machine scrolls with the page, but the letters are fixed to the viewport.
  addEventListener("scroll", syncObstacles, { passive: true, signal });
  replayButton?.addEventListener("click", replay, { signal });

  play();

  return () => {
    lifetime.abort();
    resizeObserver.disconnect();
    cancelAnimationFrame(frameId);
    for (const el of canvases) el.remove();
  };
}
