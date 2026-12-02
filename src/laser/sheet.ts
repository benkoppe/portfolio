import type { LaserData } from "./data";
import { clamp, dist, pointInPolygon, type Pt, type Rect } from "./geometry";
import { CARRIAGE_H } from "./machine";

/** A closed contour, sampled evenly. The first point is not repeated at the end. */
export interface Outline {
  pts: Pt[];
  path: Path2D;
}

export interface Piece {
  outline: Outline;
  /** The outline and its counters, filled even-odd. */
  path: Path2D;
  bbox: Rect;
}

export interface Glyph {
  holes: Outline[];
  pieces: Piece[];
}

export interface Sheet {
  glyphs: Glyph[];
  outlines: Outline[];
  pieces: Piece[];
  signature: Pt[];
  park: Pt;
  /** Collision-circle spacing for the freed letters. */
  bodyStep: number;
}

const SAMPLE_PX = 1.5;

/** In header px. */
export function layoutSheet(data: LaserData, header: DOMRect, slot: DOMRect): Sheet {
  const s = slot.width / data.w;
  const ox = slot.left - header.left;
  const oy = slot.top - header.top;
  const m = new DOMMatrix([s, 0, 0, s, ox, oy]);
  const step = SAMPLE_PX / s;

  const contours = data.glyphs.flatMap((g, glyph) =>
    g.map((d) => {
      const path = sampler();
      path.setAttribute("d", d);
      const len = path.getTotalLength();
      const n = Math.max(8, Math.ceil(len / step));
      const pts: Pt[] = [];
      for (let i = 0; i < n; i++) {
        const p = path.getPointAtLength((i / n) * len);
        pts.push({ x: p.x * s + ox, y: p.y * s + oy });
      }
      const outline: Outline = { pts, path: new Path2D() };
      outline.path.addPath(new Path2D(d), m);
      return { glyph, outline, depth: 0 };
    }),
  );
  // Within a glyph, an odd nesting depth is a counter and an even one is a letter body.
  for (const c of contours) {
    c.depth = contours.filter(
      (o) => o !== c && o.glyph === c.glyph && pointInPolygon(c.outline.pts[0], o.outline.pts),
    ).length;
  }

  const glyphs: Glyph[] = data.glyphs.map((_, g) => {
    const own = contours.filter((c) => c.glyph === g);
    return {
      holes: own.filter((c) => c.depth % 2 === 1).map((c) => c.outline),
      pieces: own
        .filter((c) => c.depth % 2 === 0)
        .map((body) => {
          const path = new Path2D();
          path.addPath(body.outline.path);
          for (const h of own) {
            if (h.depth === body.depth + 1 && pointInPolygon(h.outline.pts[0], body.outline.pts))
              path.addPath(h.outline.path);
          }
          const xs = body.outline.pts.map((p) => p.x);
          const ys = body.outline.pts.map((p) => p.y);
          const bbox = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
          return { outline: body.outline, path, bbox };
        }),
    };
  });

  // Narrow screens have no room beside the name, so the head waits above it.
  const gap = clamp(slot.height * 0.55, 44, 90);
  const right = ox + slot.width + gap;
  const park =
    right <= header.width - 40
      ? { x: right, y: oy + slot.height * 0.55 }
      : { x: header.width - 40, y: Math.max(CARRIAGE_H / 2 + 8, oy - CARRIAGE_H / 2 - 12) };

  const raw: Pt[] = [];
  for (let i = 0; i + 1 < data.sig.length; i += 2)
    raw.push({ x: data.sig[i] * s + ox, y: data.sig[i + 1] * s + oy });

  return {
    glyphs,
    outlines: contours.map((c) => c.outline),
    pieces: glyphs.flatMap((g) => g.pieces),
    signature: raw.length ? resample(raw, SAMPLE_PX) : [],
    park,
    bodyStep: clamp(slot.height / 24, 3.5, 8),
  };
}

function resample(raw: Pt[], spacing: number): Pt[] {
  const out: Pt[] = [raw[0]];
  let carry = 0;
  for (let i = 1; i < raw.length; i++) {
    const a = raw[i - 1];
    const b = raw[i];
    const len = dist(a, b);
    let d = spacing - carry;
    while (d <= len) {
      out.push({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
      d += spacing;
    }
    carry = len - (d - spacing);
  }
  out.push(raw[raw.length - 1]);
  return out;
}

let samplerPath: SVGPathElement | null = null;
function sampler() {
  if (samplerPath) return samplerPath;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
  samplerPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.appendChild(samplerPath);
  document.body.appendChild(svg);
  return samplerPath;
}
