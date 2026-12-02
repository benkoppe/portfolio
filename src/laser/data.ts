/** What the build embeds in the page for the browser. Font units, ink box at the origin. */
export interface LaserData {
  w: number;
  h: number;
  glyphs: string[][];
  /** Flat polyline, [x0, y0, x1, y1, ...]. */
  sig: number[];
}
