/**
 * Build time only (reads the font from disk): turns the name and signature into the artwork
 * the browser cuts. Browser code imports `LaserData` as a type, so none of this ships.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import opentype from "opentype.js";
import { SIGNATURE_CAP } from "./signature";

/** The serialized artwork, in font units (1000 = 1em) with the name's ink box at the origin. */
export interface LaserData {
  /** Layout box covering the name and the signature, so they scale together. */
  w: number;
  h: number;
  /** One entry per glyph: its closed contours as SVG path data. */
  glyphs: string[][];
  /** The signature: one continuous open stroke, flat [x0, y0, x1, y1, ...]. */
  sig: number[];
}

/** The signature sits right of the name on its baseline, tilted up like a hand signing the work. */
const SIG_CAP = 0.46; // cap height, as a fraction of the name's height
const SIG_TILT = (-8 * Math.PI) / 180; // rising to the right
const SIG_GAP = 0.16; // gap after the name, as a fraction of its height

const round = (n: number) => Math.round(n * 10) / 10;

export function cutArtwork(name: string, fontPath: string, signature?: [number, number][]): LaserData {
  const buf = readFileSync(resolve(process.cwd(), fontPath));
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const paths = font.getPaths(name, 0, 0, 1000, { kerning: true });

  // The layout box hugs the ink.
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const p of paths) {
    const b = p.getBoundingBox();
    if (b.isEmpty()) continue;
    minX = Math.min(minX, b.x1);
    minY = Math.min(minY, b.y1);
    maxX = Math.max(maxX, b.x2);
    maxY = Math.max(maxY, b.y2);
  }
  const W = maxX - minX,
    H = maxY - minY;
  const x = (v: number) => round(v - minX),
    y = (v: number) => round(v - minY);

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

  let sig: number[] = [];
  let totalW = W;
  if (signature?.length) {
    const k = (SIG_CAP * H) / SIGNATURE_CAP;
    const cos = Math.cos(SIG_TILT),
      sin = Math.sin(SIG_TILT);
    const pts = signature.map(([px, py]) => [(px * cos - py * sin) * k, (px * sin + py * cos) * k]);
    const dx = W + SIG_GAP * H - Math.min(...pts.map((p) => p[0])), // starts just after the name
      dy = H; // its baseline origin sits on the name's baseline
    sig = pts.flatMap(([px, py]) => [round(px + dx), round(py + dy)]);
    totalW = Math.max(W, ...pts.map((p) => p[0] + dx));
  }

  return { w: round(totalW), h: round(H), glyphs, sig };
}
