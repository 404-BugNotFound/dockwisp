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
