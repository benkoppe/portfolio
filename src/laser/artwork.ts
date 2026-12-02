/** Build time only: reads the font from disk. Browser code depends on ./data, never on this. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import opentype from "opentype.js";
import type { LaserData } from "./sheet";
import { SIGNATURE_CAP, type DesignPoint } from "./signature";

const SIGNATURE = {
  capHeight: 0.46,
  tilt: (-8 * Math.PI) / 180,
  gap: 0.16,
};

const round = (n: number) => Math.round(n * 10) / 10;

export function cutArtwork(name: string, fontPath: string, signature: DesignPoint[] = []): LaserData {
  const buf = readFileSync(resolve(process.cwd(), fontPath));
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const paths = font.getPaths(name, 0, 0, 1000, { kerning: true });

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    const box = path.getBoundingBox();
    if (box.isEmpty()) continue;
    minX = Math.min(minX, box.x1);
    minY = Math.min(minY, box.y1);
    maxX = Math.max(maxX, box.x2);
    maxY = Math.max(maxY, box.y2);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const shiftX = (v: number) => round(v - minX);
  const shiftY = (v: number) => round(v - minY);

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

  if (!signature.length) {
    return { w: round(width), h: round(height), glyphs, sig: [] };
  }

  const scale = (SIGNATURE.capHeight * height) / SIGNATURE_CAP;
  const cos = Math.cos(SIGNATURE.tilt);
  const sin = Math.sin(SIGNATURE.tilt);
  const rotated: [number, number][] = [];
  let sigMinX = Infinity;
  let sigMaxX = -Infinity;
  for (const [px, py] of signature) {
    const rx = (px * cos - py * sin) * scale;
    const ry = (px * sin + py * cos) * scale;
    rotated.push([rx, ry]);
    if (rx < sigMinX) sigMinX = rx;
    if (rx > sigMaxX) sigMaxX = rx;
  }

  const offsetX = width + SIGNATURE.gap * height - sigMinX;
  const sig = rotated.flatMap(([px, py]) => [round(px + offsetX), round(py + height)]);
  const totalWidth = Math.max(width, sigMaxX + offsetX);
  return { w: round(totalWidth), h: round(height), glyphs, sig };
}
