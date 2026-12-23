/** Zoom steps of the eyedropper loupe; the wheel moves between them. */
export const EYEDROPPER_ZOOMS = [5, 10, 15] as const;
export type EyedropperZoom = (typeof EYEDROPPER_ZOOMS)[number];
export const DEFAULT_EYEDROPPER_ZOOM: EyedropperZoom = 10;
/** Edge of the loupe in DIP. */
export const LOUPE_SIZE = 150;
/** Minimum distance between the cursor and the preview bubble, in DIP. */
export const BUBBLE_GAP = 20;
/** Preview bubble with the loupe, and the smaller "已复制" note, in DIP. */
export const BUBBLE_SIZE = { width: 168, height: 236 } as const;
export const COPIED_SIZE = { width: 220, height: 40 } as const;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export function normalizeZoom(zoom: number): EyedropperZoom {
  return (EYEDROPPER_ZOOMS as readonly number[]).includes(zoom) ? (zoom as EyedropperZoom) : DEFAULT_EYEDROPPER_ZOOM;
}

/** Step the zoom by wheel direction, stopping at either end. */
export function nextZoom(zoom: number, wheelDelta: number): EyedropperZoom {
  const index = EYEDROPPER_ZOOMS.indexOf(normalizeZoom(zoom));
  const step = wheelDelta > 0 ? 1 : wheelDelta < 0 ? -1 : 0;
  return EYEDROPPER_ZOOMS[Math.max(0, Math.min(EYEDROPPER_ZOOMS.length - 1, index + step))];
}

/**
 * Sampled square edge in physical pixels: odd, so one pixel sits exactly in
 * the middle, and about LOUPE_SIZE / zoom (31, 15, 11). Matches the helper.
 */
export function sampleSizeForZoom(zoom: number): number {
  const value = normalizeZoom(zoom);
  return value === 5 ? 31 : value === 15 ? 11 : 15;
}

/** Physical-pixel square centered on the cursor pixel. */
export function sampleRect(cursor: Point, zoom: number): Rect {
  const size = sampleSizeForZoom(zoom);
  const half = Math.floor(size / 2);
  return { x: Math.round(cursor.x) - half, y: Math.round(cursor.y) - half, width: size, height: size };
}

/** The DIP and physical layout of one display, as Electron reports it. */
export interface DisplayLayout {
  bounds: Rect;
  workArea: Rect;
  nativeOrigin: Point;
  scaleFactor: number;
}

/** The display whose physical rectangle contains `point`, if any. */
export function displayAtPhysical<T extends DisplayLayout>(point: Point, displays: readonly T[]): T | null {
  for (const display of displays) {
    const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
    const width = Math.round(display.bounds.width * scale);
    const height = Math.round(display.bounds.height * scale);
    if (
      point.x >= display.nativeOrigin.x &&
      point.x < display.nativeOrigin.x + width &&
      point.y >= display.nativeOrigin.y &&
      point.y < display.nativeOrigin.y + height
    ) {
      return display;
    }
  }
  return null;
}

/** Physical screen point -> DIP on the given display. */
export function physicalToDip(point: Point, display: DisplayLayout): Point {
  const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
  return {
    x: display.bounds.x + (point.x - display.nativeOrigin.x) / scale,
    y: display.bounds.y + (point.y - display.nativeOrigin.y) / scale,
  };
}

/**
 * Where the preview bubble goes: below-right of the cursor, at least `gap`
 * away; flipped to the left / top when it would leave the work area, and
 * always clamped inside it.
 */
export function placeBubble(cursor: Point, size: Size, workArea: Rect, gap = BUBBLE_GAP): Point & { flipX: boolean; flipY: boolean } {
  const right = workArea.x + workArea.width;
  const bottom = workArea.y + workArea.height;
  let x = cursor.x + gap;
  let y = cursor.y + gap;
  const flipX = x + size.width > right;
  const flipY = y + size.height > bottom;
  if (flipX) x = cursor.x - gap - size.width;
  if (flipY) y = cursor.y - gap - size.height;
  x = Math.min(Math.max(x, workArea.x), Math.max(workArea.x, right - size.width));
  y = Math.min(Math.max(y, workArea.y), Math.max(workArea.y, bottom - size.height));
  return { x: Math.round(x), y: Math.round(y), flipX, flipY };
}

export interface EyedropperFrame {
  x: number;
  y: number;
  zoom: number;
  size: number;
  r: number;
  g: number;
  b: number;
  /** size * size pixels, six uppercase hex digits each (RRGGBB), top-down rows. */
  pixels: string;
}

const isByte = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255;

/** Accept only a well-formed frame from the helper. */
export function isEyedropperFrame(value: unknown): value is EyedropperFrame {
  if (!value || typeof value !== "object") return false;
  const frame = value as Record<string, unknown>;
  if (!Number.isFinite(frame.x) || !Number.isFinite(frame.y)) return false;
  if (typeof frame.zoom !== "number" || frame.size !== sampleSizeForZoom(frame.zoom)) return false;
  if (!isByte(frame.r) || !isByte(frame.g) || !isByte(frame.b)) return false;
  const size = frame.size as number;
  return typeof frame.pixels === "string" && frame.pixels.length === size * size * 6 && /^[0-9A-F]*$/.test(frame.pixels);
}

/** The pixel at (column, row) of a frame as {r, g, b}. */
export function framePixel(frame: Pick<EyedropperFrame, "size" | "pixels">, column: number, row: number): { r: number; g: number; b: number } {
  const offset = (row * frame.size + column) * 6;
  const value = parseInt(frame.pixels.slice(offset, offset + 6), 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}
