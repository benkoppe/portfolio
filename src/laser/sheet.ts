import { boundsOf, dist, pointInPolygon, type Point, type Rect } from "./geometry";

/** Build-time or runtime artwork in font units (cap top at 0, baseline at `h`). */
export interface LaserData {
  w: number;
  h: number;
  glyphs: string[][];
  /** Scored polylines, each a flat `[x0, y0, x1, y1, ...]`. */
  scores: number[][];
  scoreSpeed?: number;
}

/** A closed contour, sampled evenly in header px. The first point is not repeated at the end. */
export interface Outline {
  points: Point[];
  path: Path2D;
}

export interface Piece {
  outline: Outline;
  /** The outer contour and its direct counters, filled even-odd. */
  path: Path2D;
  bbox: Rect;
}

export interface Glyph {
  holes: Outline[];
  pieces: Piece[];
}

/** Cuttable artwork laid out in header-local CSS px. */
export interface Sheet {
  width: number;
  glyphs: Glyph[];
  pieces: Piece[];
  scores: Point[][];
  scoreSpeed: number;
}

const SAMPLE_SPACING_PX = 1.5;

/** Lays out the font contours and scored strokes in header-local CSS px. */
export function layoutSheet(data: LaserData, header: DOMRect, slot: DOMRect, maxWidth = slot.width): Sheet {
  const scale = Math.min(slot.height / data.h, maxWidth / data.w);
  const originX = slot.left - header.left;
  const originY = slot.top - header.top + (slot.height - data.h * scale) / 2;
  const matrix = new DOMMatrix([scale, 0, 0, scale, originX, originY]);
  const fontStep = SAMPLE_SPACING_PX / scale;

  const glyphs = withSvgPathSampler((samplePath) =>
    data.glyphs.map((glyphContours): Glyph => {
      const own = glyphContours.map((d) => {
        samplePath.setAttribute("d", d);
        const totalLength = samplePath.getTotalLength();
        const sampleCount = Math.max(8, Math.ceil(totalLength / fontStep));
        const points: Point[] = [];
        for (let i = 0; i < sampleCount; i++) {
          const p = samplePath.getPointAtLength((i / sampleCount) * totalLength);
          points.push({ x: p.x * scale + originX, y: p.y * scale + originY });
        }
        const path = new Path2D();
        path.addPath(new Path2D(d), matrix);
        return { outline: { points, path }, depth: 0 };
      });

      // Within a glyph, odd nesting depth is a counter (hole) and even nesting depth is a letter body.
      for (const contour of own) {
        for (const other of own) {
          if (other !== contour && pointInPolygon(contour.outline.points[0], other.outline.points)) {
            contour.depth++;
          }
        }
      }

      const holes = own.filter((c) => c.depth % 2 === 1).map((c) => c.outline);
      const pieces = own
        .filter((c) => c.depth % 2 === 0)
        .map((body): Piece => {
          const path = new Path2D();
          path.addPath(body.outline.path);
          for (const candidate of own) {
            if (
              candidate.depth === body.depth + 1 &&
              pointInPolygon(candidate.outline.points[0], body.outline.points)
            ) {
              path.addPath(candidate.outline.path);
            }
          }
          return { outline: body.outline, path, bbox: boundsOf(body.outline.points) };
        });

      return { holes, pieces };
    }),
  );

  const scores: Point[][] = [];
  for (const stroke of data.scores) {
    const raw: Point[] = [];
    for (let i = 0; i + 1 < stroke.length; i += 2) {
      raw.push({ x: stroke[i] * scale + originX, y: stroke[i + 1] * scale + originY });
    }
    if (raw.length > 1) scores.push(resamplePolyline(raw, SAMPLE_SPACING_PX));
  }

  return {
    width: data.w * scale,
    glyphs,
    pieces: glyphs.flatMap((g) => g.pieces),
    scores,
    scoreSpeed: data.scoreSpeed ?? 1,
  };
}

function resamplePolyline(raw: readonly Point[], spacing: number): Point[] {
  const out: Point[] = [raw[0]];
  let carry = 0;
  for (let i = 1; i < raw.length; i++) {
    const start = raw[i - 1];
    const end = raw[i];
    const segmentLength = dist(start, end);
    let distance = spacing - carry;
    while (distance <= segmentLength) {
      const t = distance / segmentLength;
      out.push({ x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t });
      distance += spacing;
    }
    carry = segmentLength - (distance - spacing);
  }
  out.push(raw[raw.length - 1]);
  return out;
}

/** Temporarily mounts a hidden SVG path to use the browser's native Bezier arc-length sampler. */
function withSvgPathSampler<T>(use: (path: SVGPathElement) => T): T {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  svg.appendChild(path);
  document.body.appendChild(svg);
  try {
    return use(path);
  } finally {
    svg.remove();
  }
}
