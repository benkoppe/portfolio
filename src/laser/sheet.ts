import type { LaserData } from "./data";
import { boundsOf, dist, pointInPolygon, type Pt, type Rect } from "./geometry";

/** A closed contour, sampled evenly in header px. The first point is not repeated at the end. */
export interface Outline {
  pts: Pt[];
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
  glyphs: Glyph[];
  outlines: Outline[];
  pieces: Piece[];
  signature: Pt[];
}

const SAMPLE_SPACING_PX = 1.5;

interface ClassifiedContour {
  glyphIndex: number;
  outline: Outline;
  depth: number;
}

/** Lays out the font contours and signature in header-local CSS px. */
export function layoutSheet(data: LaserData, header: DOMRect, slot: DOMRect): Sheet {
  const scale = slot.width / data.w;
  const originX = slot.left - header.left;
  const originY = slot.top - header.top;
  const matrix = new DOMMatrix([scale, 0, 0, scale, originX, originY]);
  const fontStep = SAMPLE_SPACING_PX / scale;

  const contours = withSvgPathSampler((samplePath) =>
    data.glyphs.flatMap((glyphContours, glyphIndex) =>
      glyphContours.map((d): ClassifiedContour => {
        samplePath.setAttribute("d", d);
        const totalLength = samplePath.getTotalLength();
        const sampleCount = Math.max(8, Math.ceil(totalLength / fontStep));
        const pts: Pt[] = [];
        for (let i = 0; i < sampleCount; i++) {
          const p = samplePath.getPointAtLength((i / sampleCount) * totalLength);
          pts.push({ x: p.x * scale + originX, y: p.y * scale + originY });
        }
        const path = new Path2D();
        path.addPath(new Path2D(d), matrix);
        return { glyphIndex, outline: { pts, path }, depth: 0 };
      }),
    ),
  );

  // Within a glyph, odd nesting depth is a counter (hole) and even nesting depth is a letter body.
  for (const contour of contours) {
    let depth = 0;
    for (const other of contours) {
      if (other === contour || other.glyphIndex !== contour.glyphIndex) continue;
      if (pointInPolygon(contour.outline.pts[0], other.outline.pts)) depth++;
    }
    contour.depth = depth;
  }

  const glyphs: Glyph[] = data.glyphs.map((_, glyphIndex) => {
    const own = contours.filter((c) => c.glyphIndex === glyphIndex);
    const holes = own.filter((c) => c.depth % 2 === 1).map((c) => c.outline);
    const pieces = own
      .filter((c) => c.depth % 2 === 0)
      .map((body): Piece => {
        const path = new Path2D();
        path.addPath(body.outline.path);
        for (const candidate of own) {
          if (
            candidate.depth === body.depth + 1 &&
            pointInPolygon(candidate.outline.pts[0], body.outline.pts)
          ) {
            path.addPath(candidate.outline.path);
          }
        }
        return {
          outline: body.outline,
          path,
          bbox: boundsOf(body.outline.pts),
        };
      });
    return { holes, pieces };
  });

  const rawSignature: Pt[] = [];
  for (let i = 0; i + 1 < data.sig.length; i += 2) {
    rawSignature.push({ x: data.sig[i] * scale + originX, y: data.sig[i + 1] * scale + originY });
  }

  return {
    glyphs,
    outlines: contours.map((c) => c.outline),
    pieces: glyphs.flatMap((g) => g.pieces),
    signature: rawSignature.length ? resamplePolyline(rawSignature, SAMPLE_SPACING_PX) : [],
  };
}

function resamplePolyline(raw: readonly Pt[], spacing: number): Pt[] {
  const out: Pt[] = [raw[0]];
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
