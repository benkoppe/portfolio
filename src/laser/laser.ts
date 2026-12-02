import { cappedDpr, context2d, setShadow, sizeCanvas, strokePolyline } from "./canvas";
import { CutEffects } from "./fx";
import { clamp, easeInOut, lerp, smoothstep, type Point } from "./geometry";
import { CARRIAGE_H, machineFootprint, MachineRenderer, parkPosition } from "./machine";
import { bodyStepFor, Physics } from "./physics/index";
import { layoutSheet, type LaserData, type Piece, type Sheet } from "./sheet";
import { planToolpath, type BurnKind, type GlowPoint, type HeadPose, type Toolpath } from "./toolpath";

export interface LaserController {
  cut(data: LaserData): void;
  replay(): void;
  destroy(): void;
}

type Phase =
  | { name: "parked" }
  | { name: "cutting"; startedAt: number | null; lastT: number }
  | { name: "homing"; startedAt: number | null; from: Point; next: Job };

interface Job {
  sheet: Sheet;
  park: Point;
  bodyStep: number;
  path: Toolpath;
}

class SheetLayers {
  private readonly canvases: HTMLCanvasElement[] = [];
  private readonly under: CanvasRenderingContext2D;
  private readonly scorch: CanvasRenderingContext2D;
  private readonly kerf: CanvasRenderingContext2D;
  private readonly fx: CanvasRenderingContext2D;
  private readonly effects = new CutEffects();
  private readonly machine = new MachineRenderer();
  private readonly fxBleed = 160;

  private width = 0;
  private height = 0;
  private dpr = 1;

  constructor(
    private readonly root: HTMLElement,
    private readonly underColor: string,
  ) {
    // Prepending in reverse paints back-to-front: under -> scorch -> kerf -> fx.
    this.fx = this.addLayer("fx");
    this.kerf = this.addLayer("kerf");
    this.scorch = this.addLayer("scorch");
    this.under = this.addLayer("under");
  }

  resize(width: number, height: number, dpr: number) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    for (const ctx of [this.under, this.scorch, this.kerf]) sizeCanvas(ctx, width, height, dpr);
    sizeCanvas(this.fx, width, height + this.fxBleed, dpr);
    this.fx.canvas.style.height = `${height + this.fxBleed}px`;
  }

  clear() {
    for (const ctx of [this.under, this.scorch, this.kerf]) ctx.clearRect(0, 0, this.width, this.height);
    this.root.style.removeProperty("--laser-heal");
    this.effects.reset();
  }

  resetEffects() {
    this.effects.reset();
  }

  burn(track: readonly Point[], kind: BurnKind) {
    if (track.length < 2) return;
    strokePolyline(this.scorch, track, kind === "cut" ? 7 : 4.5, "#5a3418");
    strokePolyline(this.kerf, track, kind === "cut" ? 1.1 : 1.7, this.underColor);
  }

  punchHole(piece: Piece) {
    for (const ctx of [this.scorch, this.kerf]) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-out";
      ctx.fill(piece.path, "evenodd");
      ctx.restore();
    }
    this.under.save();
    this.under.clip(piece.path, "evenodd");
    this.under.fillStyle = this.underColor;
    this.under.fillRect(0, 0, this.width, this.height);
    setShadow(this.under, this.dpr, "rgba(0,0,0,0.55)", 7, 1.5, 3);

    const ring = new Path2D();
    ring.rect(-this.width, -this.height, this.width * 3, this.height * 3);
    ring.addPath(piece.path);
    this.under.fillStyle = "#000";
    this.under.fill(ring, "evenodd");
    this.under.restore();
  }

  paintIdle(pose: HeadPose) {
    this.fx.clearRect(0, 0, this.width, this.height + this.fxBleed);
    this.machine.paint(this.fx, pose, this.width, this.dpr);
  }

  paintActive(pose: HeadPose, trails: readonly (readonly GlowPoint[])[], time: number, dt: number) {
    this.fx.clearRect(0, 0, this.width, this.height + this.fxBleed);
    this.effects.render(this.fx, this.dpr, pose, trails, time, dt);
    this.machine.paint(this.fx, pose, this.width, this.dpr);
  }

  remove() {
    for (const el of this.canvases) el.remove();
  }

  private addLayer(name: string): CanvasRenderingContext2D {
    const canvas = document.createElement("canvas");
    canvas.className = `laser-layer laser-${name}`;
    canvas.setAttribute("aria-hidden", "true");
    this.canvases.push(canvas);
    this.root.prepend(canvas);
    return context2d(canvas);
  }
}

class LaserAnimation {
  private readonly lifetime = new AbortController();
  private readonly layers: SheetLayers;
  private readonly physicsCanvas: HTMLCanvasElement;
  private readonly physics: Physics;
  private readonly replayButton: HTMLButtonElement | null;
  private readonly resizeObserver: ResizeObserver;
  private readonly slow: number;
  private readonly reducedMotion: boolean;

  private readonly primary: LaserData;
  private data: LaserData;
  private job: Job;
  private phase: Phase = { name: "parked" };
  private headPose: HeadPose;
  private frameId = 0;
  private physicsDue = false;
  private lastWidth: number;
  private parkedReplays = 0;

  constructor(
    private readonly root: HTMLElement,
    private readonly slot: HTMLElement,
    data: LaserData,
    private readonly easterEgg: LaserData | null = null,
  ) {
    this.primary = data;
    this.data = data;
    const style = getComputedStyle(root);
    const underColor = style.getPropertyValue("--under").trim() || "#1f1c19";
    const woodColor = style.getPropertyValue("--wood").trim() || "#f0e5d1";

    this.layers = new SheetLayers(root, underColor);
    this.replayButton = root.querySelector<HTMLButtonElement>("[data-laser-replay]");

    this.physicsCanvas = document.createElement("canvas");
    this.physicsCanvas.className = "laser-physics";
    this.physicsCanvas.setAttribute("aria-hidden", "true");
    document.body.append(this.physicsCanvas);

    const { signal } = this.lifetime;
    this.physics = new Physics({
      ctx: context2d(this.physicsCanvas),
      colors: { fill: woodColor, edge: "rgba(52,30,14,0.85)" },
      requestFrame: () => {
        this.physicsDue = true;
        this.requestFrame();
      },
      signal,
    });

    this.slow = Number(new URLSearchParams(window.location.search).get("slow")) || 1;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.resizeLayers();
    this.job = this.computeJob();
    this.headPose = { at: this.job.park, firing: false };
    this.lastWidth = root.getBoundingClientRect().width;

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(root);
    window.addEventListener("scroll", () => this.syncObstacles(), { passive: true, signal });
    this.replayButton?.addEventListener("click", () => this.replay(), { signal });

    this.startJob(this.job);
  }

  cut(nextData: LaserData) {
    if (this.phase.name === "homing") return;
    this.data = nextData;
    const next = this.computeJob(nextData);
    if (this.reducedMotion) {
      this.physics.clear();
      this.startJob(next);
      return;
    }
    this.layers.resetEffects();
    this.physics.beginHoming();
    this.setPhase({ name: "homing", startedAt: null, from: this.headPose.at, next });
  }

  replay() {
    if (this.phase.name === "homing") return;
    if (this.phase.name === "parked" && this.easterEgg) {
      this.parkedReplays = (this.parkedReplays + 1) % 3;
      this.cut(this.parkedReplays === 2 ? this.easterEgg : this.primary);
      return;
    }
    this.cut(this.data);
  }

  destroy() {
    this.physics.clear();
    this.lifetime.abort();
    this.resizeObserver.disconnect();
    cancelAnimationFrame(this.frameId);
    this.layers.remove();
    this.physicsCanvas.remove();
  }

  private resizeLayers() {
    const header = this.root.getBoundingClientRect();
    this.layers.resize(header.width, header.height, cappedDpr());
  }

  private computeJob(data = this.data): Job {
    const header = this.root.getBoundingClientRect();
    const slotRect = this.slot.getBoundingClientRect();
    const col = this.slot.parentElement;
    const colRight = col
      ? col.getBoundingClientRect().right - parseFloat(getComputedStyle(col).paddingRight)
      : header.right;
    const maxWidth = Math.max(slotRect.width, colRight - slotRect.left);

    const sheet = layoutSheet(data, header, slotRect, maxWidth);
    const park = parkPosition(header, slotRect, sheet.width);
    return {
      sheet,
      park,
      bodyStep: bodyStepFor(slotRect.height),
      path: planToolpath(sheet, park),
    };
  }

  private viewportOrigin(): Point {
    const header = this.root.getBoundingClientRect();
    return { x: header.left, y: header.top };
  }

  private syncObstacles() {
    if (this.phase.name !== "parked") {
      this.physics.setObstacles([]);
      return;
    }
    const header = this.root.getBoundingClientRect();
    this.physics.setObstacles(
      machineFootprint(
        { x: this.headPose.at.x + header.left, y: this.headPose.at.y + header.top },
        header.right,
      ),
    );
  }

  private setPhase(next: Phase) {
    this.phase = next;
    this.syncObstacles();
    if (next.name !== "parked") this.requestFrame();
  }

  private requestFrame() {
    if (!this.frameId) this.frameId = requestAnimationFrame((now) => this.tick(now));
  }

  private paintIdle(at: Point) {
    this.headPose = { at, firing: false };
    this.layers.paintIdle(this.headPose);
  }

  private startJob(job: Job) {
    this.job = job;
    this.layers.clear();
    if (this.reducedMotion) {
      this.renderFinished();
      return;
    }
    this.paintIdle(job.path.start);
    this.setPhase({ name: "cutting", startedAt: null, lastT: 0 });
  }

  private park() {
    this.layers.resetEffects();
    this.paintIdle(this.job.park);
    this.setPhase({ name: "parked" });
    if (this.replayButton) {
      this.replayButton.style.left = `${this.job.park.x}px`;
      this.replayButton.style.top = `${this.job.park.y + CARRIAGE_H / 2 + 10}px`;
      this.replayButton.classList.add("is-shown");
    }
  }

  private renderFinished() {
    this.layers.clear();
    for (const glyph of this.job.sheet.glyphs) {
      for (const hole of glyph.holes) this.layers.burn([...hole.points, hole.points[0]], "cut");
      for (const piece of glyph.pieces) {
        this.layers.burn([...piece.outline.points, piece.outline.points[0]], "cut");
      }
    }
    for (const score of this.job.sheet.scores) this.layers.burn(score, "score");
    for (const piece of this.job.sheet.pieces) this.layers.punchHole(piece);
    this.park();
  }

  private tick(now: number) {
    this.frameId = 0;
    if (this.physicsDue) {
      this.physicsDue = false;
      this.physics.frame(now);
    }
    if (this.phase.name === "cutting") this.cutFrame(now);
    else if (this.phase.name === "homing") this.homeFrame(now);
  }

  private cutFrame(now: number) {
    if (this.phase.name !== "cutting") return;
    this.phase.startedAt ??= now;
    const t = Math.max(0, (now - this.phase.startedAt) / 1000 / this.slow);
    const prevT = this.phase.lastT;
    this.phase.lastT = t;

    const step = this.job.path.step(prevT, t, 0.16);
    for (const stroke of step.burned) this.layers.burn(stroke.points, stroke.kind);
    for (const piece of step.freed) {
      this.layers.punchHole(piece);
      this.physics.add(piece, this.viewportOrigin(), this.job.bodyStep);
    }

    this.headPose = step.pose;
    this.layers.paintActive(step.pose, step.trails, t, Math.max(0, t - prevT));
    if (t < this.job.path.duration) this.requestFrame();
    else this.park();
  }

  private homeFrame(now: number) {
    if (this.phase.name !== "homing") return;
    this.phase.startedAt ??= now;
    const resetDuration = 0.9;
    const homeFlight = 0.8;
    const progress = clamp((now - this.phase.startedAt) / 1000 / this.slow / resetDuration, 0, 1);

    this.root.style.setProperty("--laser-heal", String(1 - smoothstep(homeFlight, 1, progress)));
    this.paintIdle(lerp(this.phase.from, this.phase.next.path.start, easeInOut(progress)));

    if (progress < 1) {
      this.physics.renderHoming(progress, homeFlight, this.viewportOrigin());
      this.requestFrame();
    } else {
      const { next } = this.phase;
      this.physics.clear();
      this.startJob(next);
    }
  }

  private onResize() {
    const width = this.root.getBoundingClientRect().width;
    if (Math.abs(width - this.lastWidth) < 1) return;
    this.lastWidth = width;
    this.resizeLayers();
    this.physics.clear();
    this.job = this.computeJob();
    this.renderFinished();
  }
}

export function initLaser(root: HTMLElement): LaserController | undefined {
  const json = root.querySelector<HTMLScriptElement>("[data-laser-json]");
  const slot = root.querySelector<HTMLElement>("[data-laser-slot]");
  if (!json || !slot) return;
  const eggJson = root.querySelector<HTMLScriptElement>("[data-laser-easter-egg]");
  const easterEgg: LaserData | null = eggJson?.textContent ? JSON.parse(eggJson.textContent) : null;
  const animation = new LaserAnimation(root, slot, JSON.parse(json.textContent ?? ""), easterEgg);
  return {
    cut: (data) => animation.cut(data),
    replay: () => animation.replay(),
    destroy: () => animation.destroy(),
  };
}
