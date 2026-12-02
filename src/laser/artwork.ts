import type { Font } from "opentype.js";
import type { LaserData } from "./sheet";

export type DesignPoint = [number, number];

export interface ScoreSpec {
  readonly strokes: readonly (readonly DesignPoint[])[];
  /** Design-unit height mapped to `capHeight` of the font's cap height. */
  readonly refHeight: number;
  readonly capHeight?: number;
  readonly tilt?: number;
  readonly gap?: number;
  /** Feed-rate multiplier relative to the default score speed. */
  readonly speed?: number;
}

const FONT_SIZE = 1000;
const SCORE_DEFAULTS = { capHeight: 0.46, tilt: 0, gap: 0.16 };

const round = (n: number) => Math.round(n * 10) / 10;

export function buildArtwork(font: Font, text: string, score?: ScoreSpec): LaserData {
  const capBox = font.getPath("H", 0, 0, FONT_SIZE).getBoundingBox();
  const capTop = !capBox.isEmpty() ? capBox.y1 : -(font.ascender / font.unitsPerEm) * FONT_SIZE;
  const height = Math.max(1, -capTop);

  const paths = font.getPaths(text, 0, 0, FONT_SIZE, { kerning: true });
  let minX = Infinity;
  let maxX = -Infinity;
  for (const path of paths) {
    const box = path.getBoundingBox();
    if (box.isEmpty()) continue;
    minX = Math.min(minX, box.x1);
    maxX = Math.max(maxX, box.x2);
  }
  const hasGlyphs = minX < Infinity;
  const textWidth = hasGlyphs ? maxX - minX : 0;
  const shiftX = (v: number) => round(v - minX);
  const shiftY = (v: number) => round(v - capTop);

  const glyphs: string[][] = [];
  for (const path of paths) {
    const contours: string[] = [];
    let d = "";
    for (const cmd of path.commands) {
      if (cmd.type === "M") {
        if (d) contours.push(d + "Z");
        d = `M${shiftX(cmd.x)} ${shiftY(cmd.y)}`;
      } else if (cmd.type === "L") {
        d += `L${shiftX(cmd.x)} ${shiftY(cmd.y)}`;
      } else if (cmd.type === "Q") {
        d += `Q${shiftX(cmd.x1)} ${shiftY(cmd.y1)} ${shiftX(cmd.x)} ${shiftY(cmd.y)}`;
      } else if (cmd.type === "C") {
        d += `C${shiftX(cmd.x1)} ${shiftY(cmd.y1)} ${shiftX(cmd.x2)} ${shiftY(cmd.y2)} ${shiftX(cmd.x)} ${shiftY(cmd.y)}`;
      }
    }
    if (d) contours.push(d + "Z");
    if (contours.length) glyphs.push(contours);
  }

  const nonEmptyStrokes = score?.strokes.filter((s) => s.length > 0) ?? [];
  if (!score || !nonEmptyStrokes.length) {
    return { w: round(Math.max(1, textWidth)), h: round(height), glyphs, scores: [] };
  }

  const scale = ((score.capHeight ?? SCORE_DEFAULTS.capHeight) * height) / score.refHeight;
  const tilt = score.tilt ?? SCORE_DEFAULTS.tilt;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);

  let scoreMinX = Infinity;
  let scoreMaxX = -Infinity;
  const rotated = nonEmptyStrokes.map((stroke) =>
    stroke.map(([px, py]): DesignPoint => {
      const rx = (px * cos - py * sin) * scale;
      const ry = (px * sin + py * cos) * scale;
      if (rx < scoreMinX) scoreMinX = rx;
      if (rx > scoreMaxX) scoreMaxX = rx;
      return [rx, ry];
    }),
  );

  const gap = hasGlyphs ? (score.gap ?? SCORE_DEFAULTS.gap) * height : 0;
  const offsetX = textWidth + gap - scoreMinX;
  const scores = rotated.map((stroke) =>
    stroke.flatMap(([px, py]) => [round(px + offsetX), round(py + height)]),
  );
  const totalWidth = Math.max(1, textWidth, scoreMaxX + offsetX);
  const scoreSpeed = score.speed !== undefined && score.speed !== 1 ? score.speed : undefined;
  return {
    w: round(totalWidth),
    h: round(height),
    glyphs,
    scores,
    ...(scoreSpeed !== undefined ? { scoreSpeed } : {}),
  };
}
