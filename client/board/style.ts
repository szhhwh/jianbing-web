import { reducedMotion } from "../ui/motion";

export { CELL } from "./layout";
/** Below this cell size in CSS pixels, glyphs become overview squares. */
export const GLYPH_SIZE = 14;
/** Font size as a fraction of the cell, and the baseline offset below the cell center. */
export const FONT_SCALE = 0.66;
export const LABEL_FONT_SIZE = 12;
export const LABEL_FONT_FAMILY = "system-ui, sans-serif";
/** Duration factor for animations. */
export const M = reducedMotion ? 0 : 1;

export const DUR = {
  appear: 320 * M,
  stagger: 45 * M,
  settle: 420 * M,
  move: 460 * M,
  ghost: 320 * M,
  ripple: 700 * M,
  cellRipple: 600 * M,
  label: 2000 * M,
  born: 300 * M,
  shake: 460 * M,
};

export const COLORS = {
  paper: "#f4eee2",
  grid: "rgba(120, 96, 70, 0.09)",
  outside: "#e5dbca",
  fixedGrid: "rgba(120, 96, 70, 0.17)",
  border: "#ad9272",
  corner: "#aa5039",
  origin: "rgba(181, 65, 44, 0.35)",
  ink: "#2b2622",
  overviewInk: "rgba(43, 38, 34, 0.55)",
  mine: "rgba(181, 65, 44, 0.11)",
  mineEdge: "rgba(181, 65, 44, 0.32)",
  share: "rgba(181, 65, 44, 0.55)",
  conflict: "rgba(214, 60, 45, 0.30)",
  conflictTile: "#f6dcd6",
  conflictInk: "#8b1a10",
  conflictEdge: "#c0392b",
  conflictHatch: "rgba(160, 30, 20, 0.4)",
  tile: "#fffdf7",
  tileEdge: "rgba(43, 38, 34, 0.75)",
  shareTile: "#e3efe4",
  shareRing: "rgba(63, 125, 88, 0.85)",
  ghost: "rgba(120, 100, 80, 0.18)",
};

/** Canvas shadowBlur is about twice the Gaussian sigma; Pixi's 5-tap blur spreads about 1.29 steps per unit of strength. */
export const blurStrength = (shadowBlur: number) => shadowBlur / 2 / 1.29;

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
