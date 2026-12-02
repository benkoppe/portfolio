import { setShadow } from "./canvas";
import { clamp } from "./geometry";
import type { ActiveTrail, Pose } from "./toolpath";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
}

interface SmokePuff extends Particle {
  radius: number;
}

export const TRAIL_GLOW_S = 0.16;

const SPARK_RATE_PIERCE = 260;
const SPARK_RATE_CUT = 140;
const SPARK_SPEED_MIN = 40;
const SPARK_SPEED_RANGE = 160;
const SPARK_LIFE_MIN = 0.06;
const SPARK_LIFE_RANGE = 0.16;
const SPARK_STREAK_S = 0.018;

const SMOKE_RATE = 30;
const SMOKE_LIFE_MIN = 0.5;
const SMOKE_LIFE_RANGE = 0.5;
const SMOKE_GROWTH_PX = 14;

/** Maps heat in `[0, 1]` (1 = white-hot, 0 = cooled) to an RGBA glow color. */
function heatColor(heat: number, alpha: number): string {
  const green = Math.round(90 + 160 * heat);
  const blue = Math.round(20 + 200 * Math.pow(heat, 2.2));
  return `rgba(255,${green},${blue},${alpha})`;
}

export interface CutFx {
  reset(): void;
  render(
    ctx: CanvasRenderingContext2D,
    dpr: number,
    pose: Pose,
    trails: readonly ActiveTrail[],
    time: number,
    dt: number,
  ): void;
}

export function createCutFx(): CutFx {
  let sparks: Particle[] = [];
  let smoke: SmokePuff[] = [];

  function emitParticles(pose: Pose, time: number, dt: number) {
    if (!pose.firing) return;
    const { at, pierce } = pose;
    const expectedSparks = (pierce > 0 ? SPARK_RATE_PIERCE : SPARK_RATE_CUT) * dt;
    const sparkCount =
      Math.random() < expectedSparks % 1 ? Math.ceil(expectedSparks) : Math.floor(expectedSparks);
    for (let i = 0; i < sparkCount; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = SPARK_SPEED_MIN + Math.random() * SPARK_SPEED_RANGE;
      sparks.push({
        x: at.x,
        y: at.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        born: time,
        life: SPARK_LIFE_MIN + Math.random() * SPARK_LIFE_RANGE,
      });
    }
    if (Math.random() < SMOKE_RATE * dt) {
      smoke.push({
        x: at.x,
        y: at.y,
        vx: 30 + Math.random() * 25,
        vy: -10 - Math.random() * 30,
        born: time,
        life: SMOKE_LIFE_MIN + Math.random() * SMOKE_LIFE_RANGE,
        radius: 2 + Math.random() * 3,
      });
    }
  }

  function advanceParticles(time: number, dt: number) {
    sparks = sparks.filter((p) => time - p.born < p.life);
    smoke = smoke.filter((p) => time - p.born < p.life);
    for (const p of sparks) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    for (const p of smoke) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  function paintTrails(
    ctx: CanvasRenderingContext2D,
    dpr: number,
    trails: readonly ActiveTrail[],
    time: number,
  ) {
    for (const { stroke, moveStartTime } of trails) {
      ctx.save();
      ctx.lineCap = "round";
      setShadow(ctx, dpr, "rgba(255,120,30,0.9)", 8);
      for (let i = 1; i < stroke.pts.length; i++) {
        const heat = 1 - clamp((time - (moveStartTime + stroke.times[i])) / TRAIL_GLOW_S, 0, 1);
        ctx.strokeStyle = heatColor(heat, heat * 0.95);
        ctx.lineWidth = 0.8 + 1.6 * heat;
        ctx.beginPath();
        ctx.moveTo(stroke.pts[i - 1].x, stroke.pts[i - 1].y);
        ctx.lineTo(stroke.pts[i].x, stroke.pts[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function paintSmoke(ctx: CanvasRenderingContext2D, time: number) {
    for (const puff of smoke) {
      const age = (time - puff.born) / puff.life;
      const radius = puff.radius + age * SMOKE_GROWTH_PX;
      const gradient = ctx.createRadialGradient(puff.x, puff.y, 0, puff.x, puff.y, radius);
      gradient.addColorStop(0, `rgba(70,62,55,${0.07 * (1 - age)})`);
      gradient.addColorStop(1, "rgba(70,62,55,0)");
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(puff.x, puff.y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function paintSparks(ctx: CanvasRenderingContext2D, time: number) {
    ctx.save();
    ctx.lineCap = "round";
    for (const spark of sparks) {
      const age = (time - spark.born) / spark.life;
      const coolness = 1 - age;
      ctx.strokeStyle = heatColor(coolness, coolness);
      ctx.lineWidth = 1.1 * coolness + 0.3;
      ctx.beginPath();
      ctx.moveTo(spark.x, spark.y);
      ctx.lineTo(spark.x - spark.vx * SPARK_STREAK_S, spark.y - spark.vy * SPARK_STREAK_S);
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintFlare(ctx: CanvasRenderingContext2D, pose: Pose) {
    if (!pose.firing) return;
    const { at, pierce } = pose;
    const radius = (28 + 16 * pierce) * (0.9 + Math.random() * 0.2);
    const gradient = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, radius);
    gradient.addColorStop(0, "rgba(255,255,245,1)");
    gradient.addColorStop(0.12, "rgba(255,236,190,0.95)");
    gradient.addColorStop(0.35, "rgba(255,150,50,0.45)");
    gradient.addColorStop(1, "rgba(255,110,20,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(at.x, at.y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  return {
    reset() {
      sparks = [];
      smoke = [];
    },
    render(ctx, dpr, pose, trails, time, dt) {
      paintTrails(ctx, dpr, trails, time);
      emitParticles(pose, time, dt);
      advanceParticles(time, dt);
      paintSmoke(ctx, time);
      paintSparks(ctx, time);
      paintFlare(ctx, pose);
    },
  };
}
