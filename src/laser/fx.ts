/**
 * The beam layer: the glowing trail, sparks, smoke and hot spot of a running cut, with the
 * machine painted on top. Owns its canvas and the particles; the machine's position on
 * screen is whatever this layer last painted.
 */
import { clamp, type Pt } from "./geometry";
import { paintMachine } from "./machine";
import { poseAt, sweep, type Toolpath } from "./toolpath";

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  born: number;
  life: number;
}
interface Smoke extends Spark {
  r: number;
}

const TRAIL = 0.16; // seconds of glowing trail behind the beam

/** 1 = white-hot, 0 = cooled. */
function heat(h: number, alpha: number) {
  return `rgba(255,${Math.round(90 + 160 * h)},${Math.round(20 + 200 * Math.pow(h, 2.2))},${alpha})`;
}

export function createFx(ctx: CanvasRenderingContext2D) {
  let width = 0,
    height = 0;
  let sparks: Spark[] = [];
  let smoke: Smoke[] = [];
  let head: Pt = { x: 0, y: 0 };

  function machine(at: Pt, beam: boolean, pierce: number) {
    head = at;
    paintMachine(ctx, at, beam, pierce, width);
  }

  return {
    get head() {
      return head;
    },
    resize(w: number, h: number) {
      width = w;
      height = h;
    },
    /** The machine alone with the beam off: waiting, travelling home, or parked. */
    idle(at: Pt) {
      ctx.clearRect(0, 0, width, height);
      machine(at, false, 0);
    },
    reset() {
      sparks = [];
      smoke = [];
    },
    /**
     * One frame of the job at time `t`. Draw order matters beyond layering: sparks, smoke,
     * the hot spot and the bloom draw from Math.random in this order.
     */
    frame(path: Toolpath, t: number, dt: number) {
      ctx.clearRect(0, 0, width, height);
      const { at, beam, pierce } = poseAt(path, t);

      // The trail: the last TRAIL seconds of every stroke, cooling from white-hot.
      for (const m of path.moves) {
        if (m.kind !== "cut" && m.kind !== "score") continue;
        if (t < m.t0 || t - TRAIL > m.t0 + m.dur) continue;
        const track = sweep(m.stroke, Math.max(0, t - m.t0 - TRAIL), Math.min(t - m.t0, m.dur));
        ctx.save();
        ctx.lineCap = "round";
        ctx.shadowColor = "rgba(255,120,30,0.9)";
        ctx.shadowBlur = 8;
        for (let i = 1; i < track.pts.length; i++) {
          const h = 1 - clamp((t - (m.t0 + track.times[i])) / TRAIL, 0, 1);
          ctx.strokeStyle = heat(h, h * 0.95);
          ctx.lineWidth = 0.8 + 1.6 * h;
          ctx.beginPath();
          ctx.moveTo(track.pts[i - 1].x, track.pts[i - 1].y);
          ctx.lineTo(track.pts[i].x, track.pts[i].y);
          ctx.stroke();
        }
        ctx.restore();
      }

      if (beam) {
        const rate = pierce > 0 ? 260 : 140;
        const n = Math.random() < (rate * dt) % 1 ? Math.ceil(rate * dt) : Math.floor(rate * dt);
        for (let i = 0; i < n; i++) {
          const ang = Math.random() * Math.PI * 2;
          const sp = 40 + Math.random() * 160;
          sparks.push({
            x: at.x,
            y: at.y,
            vx: Math.cos(ang) * sp,
            vy: Math.sin(ang) * sp,
            born: t,
            life: 0.06 + Math.random() * 0.16,
          });
        }
        if (Math.random() < 30 * dt) {
          smoke.push({
            x: at.x,
            y: at.y,
            vx: 30 + Math.random() * 25,
            vy: -10 - Math.random() * 30,
            born: t,
            life: 0.5 + Math.random() * 0.5,
            r: 2 + Math.random() * 3,
          });
        }
      }
      const alive = (q: Spark) => t - q.born < q.life;
      sparks = sparks.filter(alive);
      smoke = smoke.filter(alive);
      for (const q of [...sparks, ...smoke]) {
        q.x += q.vx * dt;
        q.y += q.vy * dt;
      }

      // Smoke, pushed away by the air assist.
      for (const q of smoke) {
        const a = (t - q.born) / q.life;
        const r = q.r + a * 14;
        const g = ctx.createRadialGradient(q.x, q.y, 0, q.x, q.y, r);
        g.addColorStop(0, `rgba(70,62,55,${0.07 * (1 - a)})`);
        g.addColorStop(1, "rgba(70,62,55,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.save();
      ctx.lineCap = "round";
      for (const q of sparks) {
        const a = (t - q.born) / q.life;
        ctx.strokeStyle = heat(1 - a, 1 - a);
        ctx.lineWidth = 1.1 * (1 - a) + 0.3;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y);
        ctx.lineTo(q.x - q.vx * 0.018, q.y - q.vy * 0.018);
        ctx.stroke();
      }
      ctx.restore();

      if (beam) {
        const R = (28 + 16 * pierce) * (0.9 + Math.random() * 0.2);
        const g = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, R);
        g.addColorStop(0, "rgba(255,255,245,1)");
        g.addColorStop(0.12, "rgba(255,236,190,0.95)");
        g.addColorStop(0.35, "rgba(255,150,50,0.45)");
        g.addColorStop(1, "rgba(255,110,20,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(at.x, at.y, R, 0, Math.PI * 2);
        ctx.fill();
      }

      machine(at, beam, pierce);
    },
  };
}
