export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const hex2 = (value: number): string => Math.round(value).toString(16).padStart(2, "0");

export function toHex({ r, g, b }: RgbColor): string {
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`.toUpperCase();
}

export function toRgbString({ r, g, b }: RgbColor): string {
  return `rgb(${r}, ${g}, ${b})`;
}

export function toHsl({ r, g, b }: RgbColor): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  let h = 0;
  let s = 0;
  if (delta > 0) {
    s = delta / (1 - Math.abs(2 * l - 1));
    if (max === rn) h = ((gn - bn) / delta) % 6;
    else if (max === gn) h = (bn - rn) / delta + 2;
    else h = (rn - gn) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h: Math.round(h) % 360, s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function toHslString(color: RgbColor): string {
  const { h, s, l } = toHsl(color);
  return `hsl(${h}, ${s}%, ${l}%)`;
}

export function colorFormats(color: RgbColor): { hex: string; rgb: string; hsl: string } {
  return { hex: toHex(color), rgb: toRgbString(color), hsl: toHslString(color) };
}

export type ColorFormatKey = "hex" | "rgb" | "hsl";
export const COLOR_FORMAT_KEYS: readonly ColorFormatKey[] = ["hex", "rgb", "hsl"];

export function normalizeColorFormatKey(value: unknown): ColorFormatKey {
  return typeof value === "string" && (COLOR_FORMAT_KEYS as readonly string[]).includes(value)
    ? (value as ColorFormatKey)
    : "hex";
}

/** Clamp each channel to an integer 0-255; non-numbers become 0. */
export function clampColor(value: { r?: unknown; g?: unknown; b?: unknown }): RgbColor {
  const channel = (item: unknown) => Math.max(0, Math.min(255, Math.round(Number(item) || 0)));
  return { r: channel(value.r), g: channel(value.g), b: channel(value.b) };
}

/** "#RRGGBB" or "RRGGBB" (any case) to RGB; null for anything else. */
export function parseHex(text: string): RgbColor | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance({ r, g, b }: RgbColor): number {
  const linear = (value: number) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Black or white text, whichever contrasts more with the background. */
export function readableTextColor(background: RgbColor): "black" | "white" {
  const luminance = relativeLuminance(background);
  // Contrast against black (L+0.05)/0.05 vs white 1.05/(L+0.05) cross at ~0.179.
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? "black" : "white";
}
