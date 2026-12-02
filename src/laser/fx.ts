import { fillCircle, setShadow } from "./canvas";
import type { GlowPoint, HeadPose } from "./toolpath";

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

function heatColor(heat: number, alpha: number): string {
  const green = Math.round(90 + 160 * heat);
  const blue = Math.round(20 + 200 * Math.pow(heat, 2.2));
  return `rgba(255,${green},${blue},${alpha})`;
}

export class CutEffects {
  private sparks: Particle[] = [];
  private smoke: SmokePuff[] = [];

  reset() {
    this.sparks = [];
    this.smoke = [];
  }

  render(
    ctx: CanvasRenderingContext2D,
    dpr: number,
    pose: HeadPose,
    trails: readonly (readonly GlowPoint[])[],
    time: number,
    dt: number,
  ) {
    this.paintTrails(ctx, dpr, trails);
    this.emit(pose, time, dt);
    this.advance(time, dt);
    this.paintSmoke(ctx, time);
    this.paintSparks(ctx, time);
    this.paintFlare(ctx, pose);
  }

  private emit(pose: HeadPose, time: number, dt: number) {
    if (!pose.firing) return;
    const { at, pierce } = pose;
    const expected = (pierce > 0 ? 260 : 140) * dt;
    const count = Math.random() < expected % 1 ? Math.ceil(expected) : Math.floor(expected);

    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 40 + Math.random() * 160;
      this.sparks.push({
        x: at.x,
        y: at.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        born: time,
        life: 0.06 + Math.random() * 0.16,
      });
    }

    if (Math.random() < 30 * dt) {
      this.smoke.push({
        x: at.x,
        y: at.y,
        vx: 30 + Math.random() * 25,
        vy: -10 - Math.random() * 30,
        born: time,
        life: 0.5 + Math.random() * 0.5,
        radius: 2 + Math.random() * 3,
      });
    }
  }

  private advance(time: number, dt: number) {
    this.sparks = this.sparks.filter((p) => time - p.born < p.life);
    this.smoke = this.smoke.filter((p) => time - p.born < p.life);
    for (const p of this.sparks) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    for (const p of this.smoke) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
  }

  private paintTrails(ctx: CanvasRenderingContext2D, dpr: number, trails: readonly (readonly GlowPoint[])[]) {
    for (const points of trails) {
      ctx.save();
      ctx.lineCap = "round";
      setShadow(ctx, dpr, "rgba(255,120,30,0.9)", 8);
      for (let i = 1; i < points.length; i++) {
        const { heat } = points[i];
        ctx.strokeStyle = heatColor(heat, heat * 0.95);
        ctx.lineWidth = 0.8 + 1.6 * heat;
        ctx.beginPath();
        ctx.moveTo(points[i - 1].x, points[i - 1].y);
        ctx.lineTo(points[i].x, points[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  private paintSmoke(ctx: CanvasRenderingContext2D, time: number) {
    for (const puff of this.smoke) {
      const age = (time - puff.born) / puff.life;
      const radius = puff.radius + age * 14;
      const grad = ctx.createRadialGradient(puff.x, puff.y, 0, puff.x, puff.y, radius);
      grad.addColorStop(0, `rgba(70,62,55,${0.07 * (1 - age)})`);
      grad.addColorStop(1, "rgba(70,62,55,0)");
      ctx.fillStyle = grad;
      fillCircle(ctx, puff.x, puff.y, radius);
    }
  }

  private paintSparks(ctx: CanvasRenderingContext2D, time: number) {
    ctx.save();
    ctx.lineCap = "round";
    for (const spark of this.sparks) {
      const heat = 1 - (time - spark.born) / spark.life;
      ctx.strokeStyle = heatColor(heat, heat);
      ctx.lineWidth = 1.1 * heat + 0.3;
      ctx.beginPath();
      ctx.moveTo(spark.x, spark.y);
      ctx.lineTo(spark.x - spark.vx * 0.018, spark.y - spark.vy * 0.018);
      ctx.stroke();
    }
    ctx.restore();
  }

  private paintFlare(ctx: CanvasRenderingContext2D, pose: HeadPose) {
    if (!pose.firing) return;
    const { at, pierce } = pose;
    const radius = (28 + 16 * pierce) * (0.9 + Math.random() * 0.2);
    const grad = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, radius);
    grad.addColorStop(0, "rgba(255,255,245,1)");
    grad.addColorStop(0.12, "rgba(255,236,190,0.95)");
    grad.addColorStop(0.35, "rgba(255,150,50,0.45)");
    grad.addColorStop(1, "rgba(255,110,20,0)");
    ctx.fillStyle = grad;
    fillCircle(ctx, at.x, at.y, radius);
  }
}
