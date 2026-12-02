/** Build time only: reads the font from disk. Browser code depends on ./data, never on this. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import opentype from "opentype.js";
import type { LaserData } from "./data";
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
  for (const p of paths) {
    const b = p.getBoundingBox();
    if (b.isEmpty()) continue;
    minX = Math.min(minX, b.x1);
    minY = Math.min(minY, b.y1);
    maxX = Math.max(maxX, b.x2);
    maxY = Math.max(maxY, b.y2);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const x = (v: number) => round(v - minX);
  const y = (v: number) => round(v - minY);

  const glyphs: string[][] = [];
  for (const p of paths) {
    const contours: string[] = [];
    let d = "";
    for (const c of p.commands) {
      if (c.type === "M") {
        if (d) contours.push(d + "Z");
        d = `M${x(c.x)} ${y(c.y)}`;
      } else if (c.type === "L") d += `L${x(c.x)} ${y(c.y)}`;
      else if (c.type === "Q") d += `Q${x(c.x1)} ${y(c.y1)} ${x(c.x)} ${y(c.y)}`;
      else if (c.type === "C") d += `C${x(c.x1)} ${y(c.y1)} ${x(c.x2)} ${y(c.y2)} ${x(c.x)} ${y(c.y)}`;
    }
    if (d) contours.push(d + "Z");
    if (contours.length) glyphs.push(contours);
  }

  if (!signature.length) return { w: round(width), h: round(height), glyphs, sig: [] };

  const k = (SIGNATURE.capHeight * height) / SIGNATURE_CAP;
  const cos = Math.cos(SIGNATURE.tilt);
  const sin = Math.sin(SIGNATURE.tilt);
  const pts = signature.map(([px, py]) => [(px * cos - py * sin) * k, (px * sin + py * cos) * k]);
  const dx = width + SIGNATURE.gap * height - Math.min(...pts.map((p) => p[0]));
  const sig = pts.flatMap(([px, py]) => [round(px + dx), round(py + height)]);
  const totalWidth = Math.max(width, ...pts.map((p) => p[0] + dx));
  return { w: round(totalWidth), h: round(height), glyphs, sig };
}
