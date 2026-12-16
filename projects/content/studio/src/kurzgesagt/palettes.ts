export type PaletteId = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
type Hex = `#${string}`;

export interface Palette {
  paletteId: PaletteId;
  swatches: readonly [Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex];
  bgDeep: Hex;
  bgMid: Hex;
  bgGlow: Hex;
  surface: Hex;
  surfaceAlt: Hex;
  primary: Hex;
  secondary: Hex;
  accent: Hex;
  warm: Hex;
  ink: Hex;
  muted: Hex;
  nearBlack: Hex;
}

function preset(
  paletteId: PaletteId,
  swatches: Palette["swatches"],
  roles: readonly [Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex],
): Palette {
  const [bgDeep, bgMid, bgGlow, surface, surfaceAlt, primary, secondary, accent, warm, ink, muted, nearBlack] = roles;
  return {paletteId, swatches, bgDeep, bgMid, bgGlow, surface, surfaceAlt, primary, secondary, accent, warm, ink, muted, nearBlack};
}

const c1: Palette["swatches"] = ["#0a0223", "#260c4d", "#61196f", "#1c1ea9", "#19b3cf", "#d6d2ee", "#7d5bd1", "#e17747"];
const c2: Palette["swatches"] = ["#09011e", "#230a46", "#58ccd2", "#69196c", "#cc981b", "#2d4aa3", "#f6f7eb", "#cc8091"];
const c3: Palette["swatches"] = ["#57c8f7", "#180e51", "#368a9b", "#e1a243", "#6b1489", "#c7384d", "#82260e", "#e8e2d8"];
const c4: Palette["swatches"] = ["#d1f4e6", "#f2ef8b", "#eaca27", "#262d43", "#778a25", "#1c9b62", "#70c4c9", "#a6385d"];
const c5: Palette["swatches"] = ["#020829", "#121e58", "#7362c0", "#6a0697", "#bb9edc", "#25428e", "#169f94", "#98ce1c"];
const c6: Palette["swatches"] = ["#e2eab9", "#222c45", "#3396e6", "#40d0ed", "#cf539d", "#1392a9", "#eca64a", "#5d3ec8"];
const c7: Palette["swatches"] = ["#350756", "#6ad6ee", "#c8f5eb", "#43c25f", "#8eeb27", "#92129f", "#306c83", "#e6835c"];
const c8: Palette["swatches"] = ["#000102", "#091617", "#1f2c2f", "#36464d", "#5b6769", "#f0f1f2", "#909b98", "#13a3c2"];

export const PALETTES: Readonly<Record<PaletteId, Palette>> = {
  1: preset(1, c1, [c1[0], c1[1], c1[2], c1[3], c1[6], c1[4], c1[6], c1[5], c1[7], c1[5], c1[6], c1[0]]),
  2: preset(2, c2, [c2[0], c2[1], c2[3], c2[5], c2[3], c2[2], c2[7], c2[4], c2[4], c2[6], c2[7], c2[0]]),
  3: preset(3, c3, [c3[1], c3[2], c3[0], c3[4], c3[6], c3[0], c3[5], c3[3], c3[3], c3[7], c3[2], c1[0]]),
  4: preset(4, c4, [c4[3], c4[5], c4[0], c4[4], c4[1], c4[5], c4[6], c4[7], c4[2], c4[0], c4[6], c1[0]]),
  5: preset(5, c5, [c5[0], c5[1], c5[3], c5[5], c5[2], c5[6], c5[2], c5[7], c5[7], c5[4], c5[2], c5[0]]),
  6: preset(6, c6, [c6[1], c6[5], c6[0], c6[2], c6[7], c6[3], c6[4], c6[7], c6[6], c6[0], c6[2], c5[0]]),
  7: preset(7, c7, [c7[0], c7[6], c7[5], c7[6], c7[3], c7[1], c7[3], c7[4], c7[7], c7[2], c7[1], c7[0]]),
  8: preset(8, c8, [c8[0], c8[1], c8[3], c8[2], c8[3], c8[7], c8[6], c8[5], c8[6], c8[5], c8[4], c8[0]]),
};
