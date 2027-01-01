import { existsSync, watch, type FSWatcher } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hasSkippedScanDirectory } from "../core/app-scan";

export interface AppIndexWatchRoot {
  path: string;
  /** Start Menu folders also feed Get-StartApps; desktop folders do not. */
  startMenu: boolean;
}

export interface AppIndexChange {
  /** A Start Menu folder changed, so the Start Apps list may be stale too. */
  startMenu: boolean;
}

// Shortcut / executable types the index picks up (see LAUNCHABLE_EXTENSIONS).
const WATCHED_EXTENSIONS = new Set([".lnk", ".exe", ".url", ".appref-ms", ".msc", ".cpl"]);

/** Folders whose shortcuts feed the app index (see buildApplicationIndex). */
export function appIndexWatchRoots(): AppIndexWatchRoot[] {
  const roots: AppIndexWatchRoot[] = [];
  const appData = process.env.APPDATA;
  const programData = process.env.ProgramData;
  if (appData) {
    roots.push({ path: path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"), startMenu: true });
  }
  if (programData) {
    roots.push({ path: path.join(programData, "Microsoft", "Windows", "Start Menu", "Programs"), startMenu: true });
  }
  roots.push({ path: path.join(os.homedir(), "Desktop"), startMenu: false });
  roots.push({ path: path.join(process.env.PUBLIC ?? "C:\\Users\\Public", "Desktop"), startMenu: false });
  return roots;
}

/**
 * Whether a change under a watched folder can alter the app index. Desktops
 * often hold whole projects, so only launchable file types count there. In the
 * Start Menu an extensionless name is usually a program folder an uninstaller
 * removed in one step, so it counts too.
 *
 * `eventType` ("rename" for create/delete/rename, "change" for in-place
 * modification) is optional for callers that only classify names. Content-only
 * changes to binaries are ignored: the index stores names and paths, and on
 * NTFS merely reading an executable (icon extraction, antivirus scans) can
 * surface as a "change" event — treating those as index changes caused the
 * whole desktop to be re-scanned over and over. Only editing a shortcut
 * in place can change its target/arguments/icon resolution.
 */
export function isAppIndexChange(
  fileName: string | null | undefined,
  startMenu: boolean,
  eventType?: string,
): boolean {
  if (!fileName) return true;
  if (hasSkippedScanDirectory(fileName)) return false;
  const extension = path.extname(fileName).toLowerCase();
  if (eventType === "change") return extension === ".lnk";
  if (WATCHED_EXTENSIONS.has(extension)) return true;
  return startMenu && extension === "";
}

/**
 * Watch the Start Menu and desktop folders and call `onChange` once a burst of
 * launchable-file changes settles. Installers write several shortcuts in a
 * row, so events are debounced. Returns a function that stops every watcher.
 */
export function watchAppIndexRoots(
  onChange: (change: AppIndexChange) => void,
  debounceMs = 1_500,
  roots: Array<string | AppIndexWatchRoot> = appIndexWatchRoots(),
): () => void {
  const watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | null = null;
  let startMenuChanged = false;
  const schedule = (startMenu: boolean): void => {
    if (startMenu) startMenuChanged = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      const change = { startMenu: startMenuChanged };
      startMenuChanged = false;
      onChange(change);
    }, debounceMs);
  };
  const unique = new Map<string, boolean>();
  for (const root of roots) {
    const item = typeof root === "string" ? { path: root, startMenu: false } : root;
    const key = path.resolve(item.path);
    unique.set(key, (unique.get(key) ?? false) || item.startMenu);
  }
  for (const [root, startMenu] of unique) {
    if (!existsSync(root)) continue;
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, (eventType, fileName) => {
        if (isAppIndexChange(fileName, startMenu, eventType)) schedule(startMenu);
      });
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch {
      // A folder we cannot watch only loses automatic refresh.
    }
  }
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const watcher of watchers) watcher.close();
  };
}
