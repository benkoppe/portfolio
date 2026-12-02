/**
 * Procedural light-wood (birch ply) texture: a seamless tile generated in the
 * browser, so no image is shipped. Grain runs horizontally.
 *
 * The tile is used both as the page background (document coordinates) and, by the
 * physics sim, to fill the cut-out letters, so a letter carries the grain from
 * exactly where it was cut.
 */

export const WOOD_W = 1024;
export const WOOD_H = 512;

/** Base colour, matches --wood in global.css (shown until the texture is ready). */
const BASE = [240, 229, 209];

// Integer hash -> [0, 1). Periodic lattice gives a seamless tile.
function hash(i: number, j: number, seed: number) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth periodic value noise. Cell size (cx, cy) must divide the tile. */
function noise(seed: number, cx: number, cy: number) {
  const px = WOOD_W / cx, py = WOOD_H / cy;
  return (x: number, y: number) => {
    const fx = x / cx, fy = y / cy;
    const xi = Math.floor(fx), yi = Math.floor(fy);
    let u = fx - xi, v = fy - yi;
    u = u * u * (3 - 2 * u);
    v = v * v * (3 - 2 * v);
    const x0 = ((xi % px) + px) % px, x1 = (x0 + 1) % px;
    const y0 = ((yi % py) + py) % py, y1 = (y0 + 1) % py;
    const a = hash(x0, y0, seed), b = hash(x1, y0, seed);
    const c = hash(x0, y1, seed), d = hash(x1, y1, seed);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
}

/** 1D growth-ring profile across the grain: irregular lines with a soft ramp into each. */
function growthProfile(seed: number) {
  const prof = new Float32Array(WOOD_H);
  let k = 0;
  const rnd = () => hash(k++, 7, seed);
  for (let y = 0; y < WOOD_H; ) {
    // stylised: sparse, thin hairlines rather than dense realistic grain
    const gap = 18 + rnd() * 46;
    const w = 0.55 + rnd() * 0.9;
    const dark = 0.4 + rnd() * 0.6;
    y += gap;
    for (let d = -Math.ceil(gap); d <= 6; d++) {
      const yy = (((Math.round(y) + d) % WOOD_H) + WOOD_H) % WOOD_H;
      // latewood: a gentle darkening ramp before the line, then the sharp line itself
      const ramp = d < 0 ? Math.max(0, 1 + d / gap) ** 4 * 0.15 : 0;
      const line = Math.exp(-((d / w) ** 2));
      prof[yy] = Math.max(prof[yy], dark * Math.max(ramp, line));
    }
  }
  return prof;
}

/**
 * Build the tile in small chunks (yielding between them) so page load never stalls.
 */
export async function makeWood(seed = 11): Promise<HTMLCanvasElement> {
  const c = document.createElement("canvas");
  c.width = WOOD_W;
  c.height = WOOD_H;
  const g = c.getContext("2d")!;
  const img = g.createImageData(WOOD_W, WOOD_H);
  const px = img.data;

  const warpA = noise(seed + 1, 512, 128); // long, gentle sweeps of the grain
  const warpB = noise(seed + 2, 128, 32); // slight irregularity
  const fiber = noise(seed + 3, 64, 2); // long thin fibres along the grain
  const tone = noise(seed + 4, 512, 256); // large, soft colour variation
  const band = noise(seed + 7, 1024, 64); // broad lighter/darker streaks along the grain
  const prof = growthProfile(seed + 5);

  const ROWS = 32;
  for (let y0 = 0; y0 < WOOD_H; y0 += ROWS) {
    for (let y = y0; y < Math.min(WOOD_H, y0 + ROWS); y++) {
      for (let x = 0; x < WOOD_W; x++) {
        const yy = y + 16 * (warpA(x, y) - 0.5) + 3 * (warpB(x, y) - 0.5);
        const fi = Math.floor(yy), fr = yy - fi;
        const i0 = ((fi % WOOD_H) + WOOD_H) % WOOD_H, i1 = (i0 + 1) % WOOD_H;
        const line = prof[i0] + (prof[i1] - prof[i0]) * fr;
        // Kept deliberately quiet so text on top stays easy to read.
        const shade =
          1 -
          0.045 * line +
          0.008 * (fiber(x, yy) - 0.5) +
          0.02 * (band(x, yy) - 0.5) +
          0.025 * (tone(x, y) - 0.5);
        const o = (y * WOOD_W + x) * 4;
        // darker wood is also a touch warmer/more saturated
        px[o] = BASE[0] * Math.pow(shade, 0.85);
        px[o + 1] = BASE[1] * shade;
        px[o + 2] = BASE[2] * Math.pow(shade, 1.35);
        px[o + 3] = 255;
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Put the texture behind the page (document coordinates), fading it in. */
export function applyWoodBackground(tile: HTMLCanvasElement) {
  const el = document.createElement("div");
  el.className = "wood-bg";
  el.setAttribute("aria-hidden", "true");
  document.body.prepend(el);
  tile.toBlob((b) => {
    if (!b) return;
    el.style.backgroundImage = `url(${URL.createObjectURL(b)})`;
    el.style.backgroundSize = `${WOOD_W}px ${WOOD_H}px`;
    requestAnimationFrame(() => el.classList.add("ready"));
  });
}
