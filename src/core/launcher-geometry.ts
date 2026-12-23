/**
 * Launcher window geometry in DIP, kept pure so it can be unit tested.
 *
 * The main process remembers the bounds it asked for and never feeds the
 * window's own getBounds() size back into these functions: on a scaled
 * Windows display the bounds are rounded through physical pixels, so a
 * 720 DIP wide window can read back as 721-723. Recomputing from that readback
 * moved the launcher by a pixel on every result-height change.
 */

export interface LauncherPoint {
  x: number;
  y: number;
}

export interface LauncherSize {
  width: number;
  height: number;
}

export interface LauncherRect extends LauncherPoint, LauncherSize {}

export const LAUNCHER_MIN_HEIGHT = 64;
export const LAUNCHER_MAX_HEIGHT = 700;
export const LAUNCHER_MAX_WIDTH = 1_200;

export interface LauncherGeometry {
  /** Bounds last applied to the window. */
  layout: LauncherRect;
  /** Height the renderer asked for; the compact layout may be shorter near the bottom edge. */
  requestedHeight: number;
  /** Compact position to return to when the wide hub closes. */
  compactOrigin: LauncherPoint | null;
}

export interface LauncherResizePlan extends LauncherGeometry {
  /** Width changes (compact bar <-> hub) are animated; height changes are not. */
  animate: boolean;
}

export function initialLauncherGeometry(
  compactWidth: number,
  origin: LauncherPoint = { x: 0, y: 0 },
): LauncherGeometry {
  return {
    layout: { x: origin.x, y: origin.y, width: compactWidth, height: LAUNCHER_MIN_HEIGHT },
    requestedHeight: LAUNCHER_MIN_HEIGHT,
    compactOrigin: null,
  };
}

/** Clamp an untrusted resize request from the renderer. */
export function normalizeResizeRequest(
  height: unknown,
  width: unknown,
  compactWidth: number,
): LauncherSize {
  const numericHeight = typeof height === "number" && Number.isFinite(height) ? height : 0;
  return {
    width:
      typeof width === "number" && Number.isFinite(width)
        ? Math.round(Math.min(LAUNCHER_MAX_WIDTH, Math.max(compactWidth, width)))
        : compactWidth,
    height: Math.round(Math.min(LAUNCHER_MAX_HEIGHT, Math.max(LAUNCHER_MIN_HEIGHT, numericHeight))),
  };
}

/** Default placement: horizontally centered, near 18% from the top. */
export function defaultLauncherPoint(width: number, area: LauncherRect): LauncherPoint {
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height * 0.18),
  };
}

/** Keep a window of the given size within one work area. */
export function clampLauncherPoint(
  point: LauncherPoint,
  size: LauncherSize,
  area: LauncherRect,
): LauncherPoint {
  return {
    x: Math.round(Math.max(area.x, Math.min(point.x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(point.y, area.y + area.height - size.height))),
  };
}

/**
 * A saved position is usable when its top-left lies inside some work area, or
 * at least 80px of the window stays visible on one of them. Guards against
 * positions left over from an unplugged monitor or a smaller remote session.
 */
export function isLauncherPositionVisible(
  point: LauncherPoint,
  size: LauncherSize,
  areas: readonly LauncherRect[],
): boolean {
  const MIN_VISIBLE = 80;
  for (const area of areas) {
    const inside =
      point.x >= area.x &&
      point.y >= area.y &&
      point.x < area.x + area.width &&
      point.y < area.y + area.height;
    if (inside) return true;
    const overlapX = Math.min(point.x + size.width, area.x + area.width) - Math.max(point.x, area.x);
    const overlapY = Math.min(point.y + size.height, area.y + area.height) - Math.max(point.y, area.y);
    if (overlapX >= MIN_VISIBLE && overlapY >= MIN_VISIBLE) return true;
  }
  return false;
}

/** The work area closest to a point (distance 0 when the point is inside). */
export function nearestWorkArea(
  point: LauncherPoint,
  areas: readonly LauncherRect[],
  fallback: LauncherRect,
): LauncherRect {
  let best = fallback;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const area of areas) {
    const dx = Math.max(area.x - point.x, 0, point.x - (area.x + area.width - 1));
    const dy = Math.max(area.y - point.y, 0, point.y - (area.y + area.height - 1));
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      best = area;
      bestDistance = distance;
    }
  }
  return best;
}

/** Work area under the top-center of a window: it decides the room for results. */
function areaUnder(
  point: LauncherPoint,
  width: number,
  areas: readonly LauncherRect[],
  fallback: LauncherRect,
): LauncherRect {
  return nearestWorkArea({ x: Math.round(point.x + width / 2), y: point.y }, areas, fallback);
}

/**
 * Height of the compact launcher at a given top: the requested height cut to
 * the room left above the bottom of the work area. The 64px search bar itself
 * is never shortened, even at the very bottom edge; the result list simply
 * shows the rows that fit and scrolls.
 */
export function fitLauncherHeight(y: number, requested: number, area: LauncherRect): number {
  const room = Math.floor(area.y + area.height - y);
  return Math.max(LAUNCHER_MIN_HEIGHT, Math.min(Math.round(requested), room));
}

function compactLayout(
  point: LauncherPoint,
  requestedHeight: number,
  compactWidth: number,
  areas: readonly LauncherRect[],
  fallback: LauncherRect,
): LauncherRect {
  const area = areaUnder(point, compactWidth, areas, fallback);
  return {
    x: point.x,
    y: point.y,
    width: compactWidth,
    height: fitLauncherHeight(point.y, requestedHeight, area),
  };
}

export interface LauncherShowInput {
  state: LauncherGeometry;
  /** Position saved by the last drag; null or undefined means the default. */
  saved: LauncherPoint | null | undefined;
  openSettings: boolean;
  settingsSize: LauncherSize;
  compactWidth: number;
  workAreas: readonly LauncherRect[];
  /** Work area of the display under the cursor, used for the default position. */
  cursorArea: LauncherRect;
}

/**
 * Where to show the launcher. The compact bar goes exactly to the saved
 * position while it is still visible, otherwise to the default position on
 * the cursor's display. The wide hub starts from that point but is kept
 * inside the work area; closing it returns to the compact position.
 */
export function planLauncherShow(input: LauncherShowInput): LauncherGeometry {
  const { state, compactWidth, workAreas, cursorArea } = input;
  const hubOpen = state.layout.width !== compactWidth;
  const compactSize = { width: compactWidth, height: LAUNCHER_MIN_HEIGHT };
  const saved = input.saved
    ? { x: Math.round(input.saved.x), y: Math.round(input.saved.y) }
    : null;
  const compact =
    saved && isLauncherPositionVisible(saved, compactSize, workAreas)
      ? saved
      : defaultLauncherPoint(compactWidth, cursorArea);
  if (!input.openSettings && !hubOpen) {
    return {
      layout: compactLayout(compact, state.requestedHeight, compactWidth, workAreas, cursorArea),
      requestedHeight: state.requestedHeight,
      compactOrigin: null,
    };
  }
  const size: LauncherSize = input.openSettings
    ? { width: input.settingsSize.width, height: input.settingsSize.height }
    : { width: state.layout.width, height: state.layout.height };
  const area = areaUnder(compact, compactWidth, workAreas, cursorArea);
  const point = clampLauncherPoint(compact, size, area);
  return {
    layout: { ...point, ...size },
    requestedHeight: size.height,
    compactOrigin: compact,
  };
}

/**
 * Apply a renderer resize. The compact bar never moves: a taller result list
 * is cut to the room left above the bottom of the work area. Opening the hub
 * grows from the bar's center and may shift to fit the work area; closing it
 * returns to the exact compact position recorded when it opened.
 */
export function planLauncherResize(
  state: LauncherGeometry,
  request: LauncherSize,
  compactWidth: number,
  workAreas: readonly LauncherRect[],
  fallbackArea: LauncherRect,
): LauncherResizePlan {
  const { layout } = state;
  if (request.width === compactWidth) {
    const closing = layout.width !== compactWidth;
    const origin = closing
      ? state.compactOrigin ?? {
        x: Math.round(layout.x + (layout.width - compactWidth) / 2),
        y: layout.y,
      }
      : { x: layout.x, y: layout.y };
    return {
      layout: compactLayout(origin, request.height, compactWidth, workAreas, fallbackArea),
      requestedHeight: request.height,
      compactOrigin: null,
      animate: closing,
    };
  }
  const opening = layout.width === compactWidth;
  const desiredX =
    request.width === layout.width
      ? layout.x
      : Math.round(layout.x + (layout.width - request.width) / 2);
  const area = areaUnder(layout, layout.width, workAreas, fallbackArea);
  const point = clampLauncherPoint({ x: desiredX, y: layout.y }, request, area);
  return {
    layout: { ...point, width: request.width, height: request.height },
    requestedHeight: request.height,
    compactOrigin: opening ? { x: layout.x, y: layout.y } : state.compactOrigin,
    animate: request.width !== layout.width,
  };
}

/**
 * The window was moved to a new top-left (custom drag of the search bar, or a
 * native drag of the hub title bar). The size stays the logical one; the
 * compact bar re-fits its height to the room below the new position. Moving
 * the hub keeps the compact origin, so closing it still returns there.
 */
export function planLauncherMove(
  state: LauncherGeometry,
  point: LauncherPoint,
  compactWidth: number,
  workAreas: readonly LauncherRect[],
  fallbackArea: LauncherRect,
): LauncherGeometry {
  const target = { x: Math.round(point.x), y: Math.round(point.y) };
  if (state.layout.width === compactWidth) {
    return {
      ...state,
      layout: compactLayout(target, state.requestedHeight, compactWidth, workAreas, fallbackArea),
    };
  }
  return { ...state, layout: { ...state.layout, ...target } };
}

/** "还原默认位置": the compact bar, or the hub's compact origin, goes to the default point. */
export function planLauncherReset(
  state: LauncherGeometry,
  compactWidth: number,
  workAreas: readonly LauncherRect[],
  cursorArea: LauncherRect,
): LauncherGeometry {
  const compact = defaultLauncherPoint(compactWidth, cursorArea);
  if (state.layout.width === compactWidth) {
    return {
      ...state,
      layout: compactLayout(compact, state.requestedHeight, compactWidth, workAreas, cursorArea),
      compactOrigin: null,
    };
  }
  const size = { width: state.layout.width, height: state.layout.height };
  const point = clampLauncherPoint(compact, size, cursorArea);
  return { ...state, layout: { ...point, ...size }, compactOrigin: compact };
}

/**
 * A launcher rebuilt for a Remote Desktop switch is a new compact 64px window:
 * its page reloads with the hub closed and no results, and resizes again.
 */
export function launcherGeometryAfterRebuild(
  state: LauncherGeometry,
  compactWidth: number,
): LauncherGeometry {
  return initialLauncherGeometry(compactWidth, state.compactOrigin ?? state.layout);
}

/** Interpolated frame of the hub open/close animation (ease-out cubic). */
export function launcherAnimationFrame(
  from: LauncherRect,
  to: LauncherRect,
  progress: number,
): LauncherRect {
  const t = Math.min(1, Math.max(0, progress));
  const eased = 1 - Math.pow(1 - t, 3);
  return {
    x: Math.round(from.x + (to.x - from.x) * eased),
    y: Math.round(from.y + (to.y - from.y) * eased),
    width: Math.round(from.width + (to.width - from.width) * eased),
    height: Math.round(from.height + (to.height - from.height) * eased),
  };
}
