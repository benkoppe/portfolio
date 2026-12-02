import { cappedDpr, context2d, setShadow, sizeCanvas } from "./canvas";
import type { LaserData } from "./data";
import { createCutFx, TRAIL_GLOW_S } from "./fx";
import { clamp, easeInOut, lerp, smoothstep, type Pt } from "./geometry";
import { CARRIAGE_H, machineFootprint, paintMachine, parkPosition } from "./machine";
import { bodyStepFor, createPhysics } from "./physics/index";
import { layoutSheet, type Piece, type Sheet } from "./sheet";
import {
  activeTrails,
  planToolpath,
  poseAt,
  sweep,
  type BeamKind,
  type Pose,
  type Toolpath,
} from "./toolpath";

const RESET_S = 0.9;
/** Share of the homing reset spent flying letters home; the rest fades shadows and charred edges. */
const HOME_FLIGHT = 0.8;
const FX_BLEED_PX = 160;
const REPLAY_GAP_PX = 10;

const SCORCH_COLOR = "#5a3418";
const SCORCH_WIDTH: Record<BeamKind, number> = { cut: 7, score: 4.5 };
const KERF_WIDTH: Record<BeamKind, number> = { cut: 1.1, score: 1.7 };

interface CuttingPhase {
  name: "cutting";
  startedAt: number | null;
  lastT: number;
}

interface HomingPhase {
  name: "homing";
  startedAt: number | null;
  from: Pt;
}

type Phase = CuttingPhase | HomingPhase | { name: "parked" };

interface Job {
  width: number;
  height: number;
  dpr: number;
  sheet: Sheet;
  park: Pt;
  bodyStep: number;
  path: Toolpath;
}

function strokePolyline(ctx: CanvasRenderingContext2D, track: readonly Pt[], width: number, color: string) {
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

  const createCanvas = (className: string) => {
    const el = document.createElement("canvas");
    el.className = className;
    el.setAttribute("aria-hidden", "true");
    canvases.push(el);
    return el;
  };
  const createLayer = (name: string) => {
    const el = createCanvas(`laser-layer laser-${name}`);
    root.prepend(el);
    return context2d(el);
  };

  // Prepending in reverse paints back-to-front: under -> scorch -> kerf -> fx.
  const fxCtx = createLayer("fx");
  const kerfCtx = createLayer("kerf");
  const scorchCtx = createLayer("scorch");
  const underCtx = createLayer("under");
  const cutFx = createCutFx();
  const replayButton = root.querySelector<HTMLButtonElement>("[data-laser-replay]");

  // One animation frame drives both physics and the cut/homing timeline, physics first.
  let frameId = 0;
  let physicsDue = false;
  const requestFrame = () => {
    if (!frameId) frameId = requestAnimationFrame(tick);
  };

  const style = getComputedStyle(root);
  const underColor = style.getPropertyValue("--under").trim() || "#1f1c19";
  const woodColor = style.getPropertyValue("--wood").trim() || "#f0e5d1";

  const physicsCanvas = createCanvas("laser-physics");
  document.body.append(physicsCanvas);
  const physics = createPhysics({
    ctx: context2d(physicsCanvas),
    colors: { fill: woodColor, edge: "rgba(52,30,14,0.85)" },
    requestFrame: () => {
      physicsDue = true;
      requestFrame();
    },
    signal,
  });

  const slow = Number(new URLSearchParams(location.search).get("slow")) || 1;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function computeJob(): Job {
    const header = root.getBoundingClientRect();
    const slotRect = slot!.getBoundingClientRect();
    const width = header.width;
    const height = header.height;
    const dpr = cappedDpr();

    for (const ctx of [underCtx, scorchCtx, kerfCtx]) sizeCanvas(ctx, width, height, dpr);
    sizeCanvas(fxCtx, width, height + FX_BLEED_PX, dpr);
    fxCtx.canvas.style.height = `${height + FX_BLEED_PX}px`;

    const sheet = layoutSheet(data, header, slotRect);
    const park = parkPosition(header, slotRect);
    return {
      width,
      height,
      dpr,
      sheet,
      park,
      bodyStep: bodyStepFor(slotRect.height),
      path: planToolpath(sheet, park),
    };
  }

  let job = computeJob();
  let phase: Phase = { name: "parked" };
  let headPose: Pose = { at: job.park, firing: false };

  function paintIdleHead(at: Pt) {
    headPose = { at, firing: false };
    fxCtx.clearRect(0, 0, job.width, job.height + FX_BLEED_PX);
    paintMachine(fxCtx, headPose, job.width, job.dpr);
  }

  function paintActiveOverlay(pose: Pose, time: number, dt: number) {
    headPose = pose;
    fxCtx.clearRect(0, 0, job.width, job.height + FX_BLEED_PX);
    const trails = activeTrails(job.path, time, TRAIL_GLOW_S);
    cutFx.render(fxCtx, job.dpr, pose, trails, time, dt);
    paintMachine(fxCtx, pose, job.width, job.dpr);
  }

  function burnTrack(track: readonly Pt[], kind: BeamKind) {
    if (track.length < 2) return;
    strokePolyline(scorchCtx, track, SCORCH_WIDTH[kind], SCORCH_COLOR);
    strokePolyline(kerfCtx, track, KERF_WIDTH[kind], underColor);
  }

  function punchHole(piece: Piece) {
    const { width, height, dpr } = job;
    for (const ctx of [scorchCtx, kerfCtx]) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill(piece.path, "evenodd");
      ctx.restore();
    }
    underCtx.save();
    underCtx.clip(piece.path, "evenodd");
    underCtx.fillStyle = underColor;
    underCtx.fillRect(0, 0, width, height);
    setShadow(underCtx, dpr, "rgba(0,0,0,0.55)", 7, 1.5, 3);
    // Filling a ring around the hole casts its shadow inward, clipped to the hole.
    const ring = new Path2D();
    ring.rect(-width, -height, width * 3, height * 3);
    ring.addPath(piece.path);
    underCtx.fillStyle = "#000";
    underCtx.fill(ring, "evenodd");
    underCtx.restore();
  }

  function clearSheet() {
    for (const ctx of [underCtx, scorchCtx, kerfCtx]) ctx.clearRect(0, 0, job.width, job.height);
    root.style.removeProperty("--laser-heal");
    cutFx.reset();
  }

  const viewportOrigin = (): Pt => {
    const header = root.getBoundingClientRect();
    return { x: header.left, y: header.top };
  };

  // Only the parked machine is solid; while working it moves above the sheet.
  function syncObstacles() {
    if (phase.name !== "parked") {
      physics.setObstacles([]);
      return;
    }
    const header = root.getBoundingClientRect();
    physics.setObstacles(
      machineFootprint({ x: headPose.at.x + header.left, y: headPose.at.y + header.top }, header.right),
    );
  }

  function setPhase(next: Phase) {
    phase = next;
    syncObstacles();
    if (next.name !== "parked") requestFrame();
  }

  function park() {
    cutFx.reset();
    paintIdleHead(job.park);
    setPhase({ name: "parked" });
    if (replayButton) {
      replayButton.style.left = `${job.park.x}px`;
      replayButton.style.top = `${job.park.y + CARRIAGE_H / 2 + REPLAY_GAP_PX}px`;
      replayButton.classList.add("is-shown");
    }
  }

  function renderFinished() {
    clearSheet();
    for (const outline of job.sheet.outlines) burnTrack([...outline.pts, outline.pts[0]], "cut");
    burnTrack(job.sheet.signature, "score");
    job.sheet.pieces.forEach(punchHole);
    park();
  }

  function play() {
    job = computeJob();
    clearSheet();
    replayButton?.classList.remove("is-shown");
    if (reducedMotion) {
      renderFinished();
      return;
    }
    paintIdleHead(job.path.start);
    setPhase({ name: "cutting", startedAt: null, lastT: 0 });
  }

  function replay() {
    if (phase.name !== "parked") return;
    if (reducedMotion) {
      play();
      return;
    }
    replayButton?.classList.remove("is-shown");
    physics.beginHoming();
    setPhase({ name: "homing", startedAt: null, from: headPose.at });
  }

  function cutFrame(cutting: CuttingPhase, now: number) {
    cutting.startedAt ??= now;
    const { path, bodyStep } = job;
    const t = Math.max(0, (now - cutting.startedAt) / 1000 / slow);
    const prevT = cutting.lastT;
    cutting.lastT = t;

    const freed: Piece[] = [];
    for (const move of path.moves) {
      if (move.kind !== "cut" && move.kind !== "score") continue;
      const from = clamp(prevT - move.t0, 0, move.dur);
      const to = clamp(t - move.t0, 0, move.dur);
      if (to > from) burnTrack(sweep(move.stroke, from, to).pts, move.kind);
      if (move.kind === "cut" && move.frees && prevT < move.t0 + move.dur && move.t0 + move.dur <= t) {
        freed.push(move.frees);
      }
    }

    for (const piece of freed) {
      punchHole(piece);
      physics.add(piece, viewportOrigin(), bodyStep);
    }

    paintActiveOverlay(poseAt(path, t), t, Math.max(0, t - prevT));
    if (t < path.duration) requestFrame();
    else park();
  }

  function homeFrame(homing: HomingPhase, now: number) {
    homing.startedAt ??= now;
    const progress = clamp((now - homing.startedAt) / 1000 / slow / RESET_S, 0, 1);
    root.style.setProperty("--laser-heal", String(1 - smoothstep(HOME_FLIGHT, 1, progress)));
    paintIdleHead(lerp(homing.from, job.path.start, easeInOut(progress)));

    if (progress < 1) {
      physics.renderHoming(progress, HOME_FLIGHT, viewportOrigin());
      requestFrame();
    } else {
      physics.clear();
      play();
    }
  }

  function tick(now: number) {
    frameId = 0;
    if (physicsDue) {
      physicsDue = false;
      physics.frame(now);
    }
    if (phase.name === "cutting") cutFrame(phase, now);
    else if (phase.name === "homing") homeFrame(phase, now);
  }

  let lastWidth = root.getBoundingClientRect().width;
  const resizeObserver = new ResizeObserver(() => {
    const width = root.getBoundingClientRect().width;
    if (Math.abs(width - lastWidth) < 1) return;
    lastWidth = width;
    physics.clear();
    job = computeJob();
    renderFinished();
  });
  resizeObserver.observe(root);

  // The machine scrolls with the page, while fallen letters live in viewport coordinates.
  addEventListener("scroll", syncObstacles, { passive: true, signal });
  replayButton?.addEventListener("click", replay, { signal });

  play();

  return () => {
    physics.clear();
    lifetime.abort();
    resizeObserver.disconnect();
    cancelAnimationFrame(frameId);
    for (const el of canvases) el.remove();
  };
}
