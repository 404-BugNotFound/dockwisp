import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { shell, type ShortcutDetails } from "electron";
import { buildSearchForms } from "../core/matcher";
import { isSkippedScanDirectoryName } from "../core/app-scan";
import {
  filterNewInstalledApps,
  type InstalledApp,
} from "../core/installed-apps";
import {
  isShellAppPath,
  isUwpAppId,
  linkIdentity,
  resolveKnownFolderPath,
} from "../core/start-apps";
import { AppEntry } from "../core/types";
import { LAUNCHABLE_EXTENSIONS } from "./custom-items";
import { ResolvedStartApp } from "./start-apps";

function entryId(filePath: string): string {
  return createHash("sha1").update(filePath.toLowerCase()).digest("hex");
}

const MAX_SCANNED_ENTRIES = 25_000;
const MAX_SCAN_DEPTH = 8;

/** Index one launchable file from a directory listing. */
function addLaunchable(
  directory: string,
  entry: Dirent,
  source: AppEntry["source"],
  result: Map<string, AppEntry>,
): void {
  if (!entry.isFile() || !LAUNCHABLE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
    return;
  }
  const fullPath = path.join(directory, entry.name);
  const key = fullPath.toLowerCase();
  if (result.has(key)) return;
  const name = path.basename(entry.name, path.extname(entry.name));
  result.set(key, {
    id: entryId(fullPath),
    name,
    path: fullPath,
    source,
    isApp: true,
    ...buildSearchForms(name),
  });
}

function scanDirectory(
  directory: string,
  source: AppEntry["source"],
  result: Map<string, AppEntry>,
  depth = 0,
): void {
  if (depth > MAX_SCAN_DEPTH || !existsSync(directory) || result.size >= MAX_SCANNED_ENTRIES) return;
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (result.size >= MAX_SCANNED_ENTRIES) return;
    if (entry.isDirectory()) {
      if (isSkippedScanDirectoryName(entry.name)) continue;
      scanDirectory(path.join(directory, entry.name), source, result, depth + 1);
    } else addLaunchable(directory, entry, source, result);
  }
}

/**
 * Same walk as scanDirectory, but each listing is read off the main thread, so
 * a large desktop (thousands of project files) never blocks search input.
 */
async function scanDirectoryAsync(
  directory: string,
  source: AppEntry["source"],
  result: Map<string, AppEntry>,
  depth = 0,
): Promise<void> {
  if (depth > MAX_SCAN_DEPTH || result.size >= MAX_SCANNED_ENTRIES) return;
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (result.size >= MAX_SCANNED_ENTRIES) return;
    if (entry.isDirectory()) {
      if (isSkippedScanDirectoryName(entry.name)) continue;
      await scanDirectoryAsync(path.join(directory, entry.name), source, result, depth + 1);
    } else {
      addLaunchable(directory, entry, source, result);
    }
  }
}

// Shortcut targets keyed by path, invalidated by the file's mtime: an index
// rebuild re-reads only shortcuts that changed since the previous one.
const shortcutCache = new Map<string, { mtimeMs: number; link: ShortcutDetails | null }>();

function readShortcutCached(filePath: string): ShortcutDetails | null {
  const key = filePath.toLowerCase();
  let mtimeMs: number;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    shortcutCache.delete(key);
    return null;
  }
  const cached = shortcutCache.get(key);
  if (cached && cached.mtimeMs === mtimeMs) return cached.link;
  let link: ShortcutDetails | null;
  try {
    link = shell.readShortcutLink(filePath);
  } catch {
    link = null;
  }
  shortcutCache.set(key, { mtimeMs, link });
  return link;
}

function addCustomItem(filePath: string, result: Map<string, AppEntry>): void {
  if (!existsSync(filePath)) return;
  let stats;
  try {
    stats = statSync(filePath);
  } catch {
    return;
  }
  if (!stats.isFile() && !stats.isDirectory()) return;
  const resolved = path.resolve(filePath);
  const key = resolved.toLowerCase();
  const name = path.basename(filePath, stats.isFile() ? path.extname(filePath) : undefined);
  // A custom item is launchable only when it is a file with a launchable
  // extension. Directories and other files remain indexed but are excluded from
  // the default (app) search; they can still surface via file search.
  const isApp =
    stats.isFile() && LAUNCHABLE_EXTENSIONS.has(path.extname(resolved).toLowerCase());
  const existing = result.get(key);
  result.set(key, {
    id: entryId(key),
    name,
    path: resolved,
    // Preserve the stronger source when a custom item duplicates a scanned app.
    source: existing ? existing.source : "custom",
    isApp: existing ? existing.isApp || isApp : isApp,
    ...buildSearchForms(name),
  });
}

function resolvedAppKey(entry: AppEntry): string {
  // Shell app paths (shell:AppsFolder\<AppID>) are not filesystem paths;
  // path.resolve / readShortcutLink would corrupt them, so key them as-is.
  if (isShellAppPath(entry.path)) return entry.path.toLowerCase();
  if (path.extname(entry.path).toLowerCase() !== ".lnk") {
    return path.resolve(entry.path).toLowerCase();
  }
  const target = readShortcutCached(entry.path)?.target;
  if (target) return path.resolve(target).toLowerCase();
  // Unreadable or non-file shortcuts (for example UWP entries) keep their path.
  return path.resolve(entry.path).toLowerCase();
}

/**
 * Merge the resolved Start Menu app list into the index, skipping entries a
 * .lnk/.exe scan already covers (by display name or shared target path) and
 * collapsing duplicate Start App names against one another. An auto-generated
 * Start App that launches the same target and arguments as a scanned shortcut
 * replaces that shortcut (unless it is pinned): it carries the localized
 * display name and launches through the shell, which works for shortcuts that
 * ShellExecute on the raw .lnk does not start.
 */
function mergeStartApps(
  startApps: ResolvedStartApp[],
  result: Map<string, AppEntry>,
  pinned: Set<string>,
): void {
  if (startApps.length === 0) return;
  const existingNames = new Set<string>();
  const existingTargets = new Set<string>();
  const shortcutsByLink = new Map<string, string>();
  for (const [key, entry] of result) {
    existingNames.add(entry.name.toLowerCase());
    if (isShellAppPath(entry.path)) continue;
    if (path.extname(entry.path).toLowerCase() === ".lnk") {
      // Unreadable shortcuts cannot be matched by target.
      const link = readShortcutCached(entry.path);
      if (link?.target) {
        existingTargets.add(path.resolve(link.target).toLowerCase());
        if (!pinned.has(key)) shortcutsByLink.set(linkIdentity(link.target, link.args), key);
      }
      continue;
    }
    existingTargets.add(path.resolve(entry.path).toLowerCase());
  }
  for (const app of startApps) {
    const nameKey = app.name.trim().toLowerCase();
    if (!nameKey || existingNames.has(nameKey)) continue;
    // A KnownFolder executable that a scanned shortcut already targets is a
    // duplicate even when the display names differ.
    if (!isUwpAppId(app.appId)) {
      const resolved = resolveKnownFolderPath(app.appId);
      if (resolved && existingTargets.has(resolved.toLowerCase())) {
        existingNames.add(nameKey);
        continue;
      }
    }
    if (app.target) {
      const shortcutKey = shortcutsByLink.get(linkIdentity(app.target, app.arguments));
      if (shortcutKey) result.delete(shortcutKey);
    }
    existingNames.add(nameKey);
    const key = app.path.toLowerCase();
    if (result.has(key)) continue;
    const entry: AppEntry = {
      id: entryId(app.path),
      name: app.name,
      path: app.path,
      source: "start-apps",
      isApp: true,
      ...buildSearchForms(app.name),
    };
    if (app.iconPath) entry.iconPath = app.iconPath;
    result.set(key, entry);
  }
}

/**
 * Merge applications discovered from the uninstall registry. Their launch
 * path is a real executable, so they are skipped when a scanned shortcut,
 * Start App or custom/pinned item already targets that executable or already
 * carries the same display name. This is what makes normally-installed apps
 * without Start Menu shortcuts (e.g. MSI Afterburner) searchable without
 * creating duplicates for apps that do have shortcuts.
 */
function mergeInstalledApps(
  installedApps: InstalledApp[],
  startApps: ResolvedStartApp[],
  result: Map<string, AppEntry>,
): void {
  if (installedApps.length === 0) return;
  const existingNames = new Set<string>();
  const existingTargets = new Set<string>();
  const existingDirectories = new Set<string>();
  const addTarget = (targetPath: string): void => {
    const normalized = path.resolve(targetPath);
    existingTargets.add(normalized.toLowerCase());
    existingDirectories.add(path.dirname(normalized).toLowerCase());
  };
  for (const entry of result.values()) {
    existingNames.add(entry.name.toLowerCase());
    if (isShellAppPath(entry.path)) continue;
    if (path.extname(entry.path).toLowerCase() === ".lnk") {
      const link = readShortcutCached(entry.path);
      if (link?.target) addTarget(link.target);
      continue;
    }
    if (entry.isApp) addTarget(entry.path);
  }
  // Start App entries launch through the shell and may carry a concrete target
  // (auto-generated items) or a KnownFolder executable path.
  for (const app of startApps) {
    if (app.target) {
      addTarget(app.target);
    } else if (!isUwpAppId(app.appId)) {
      const resolved = resolveKnownFolderPath(app.appId);
      if (resolved) addTarget(resolved);
    }
  }
  for (const app of filterNewInstalledApps(
    installedApps,
    existingNames,
    existingTargets,
    existingDirectories,
  )) {
    const key = app.path.toLowerCase();
    if (result.has(key)) continue;
    result.set(key, {
      id: entryId(app.path),
      name: app.name,
      path: app.path,
      source: "installed",
      isApp: true,
      ...buildSearchForms(app.name),
    });
  }
}

/** The Start Menu and desktop folders buildApplicationIndex scans, in order. */
function scanRoots(): Array<{ directory: string; source: AppEntry["source"] }> {
  const roots: Array<{ directory: string; source: AppEntry["source"] }> = [];
  const appData = process.env.APPDATA;
  const programData = process.env.ProgramData;
  if (appData) {
    roots.push({ directory: path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"), source: "start-menu" });
  }
  if (programData) {
    roots.push({ directory: path.join(programData, "Microsoft", "Windows", "Start Menu", "Programs"), source: "start-menu" });
  }
  roots.push({ directory: path.join(os.homedir(), "Desktop"), source: "desktop" });
  roots.push({ directory: path.join(process.env.PUBLIC ?? "C:\\Users\\Public", "Desktop"), source: "desktop" });
  return roots;
}

export function buildApplicationIndex(
  customItems: string[],
  pinnedPaths: string[] = [],
  startApps: ResolvedStartApp[] = [],
  installedApps: InstalledApp[] = [],
): AppEntry[] {
  const result = new Map<string, AppEntry>();
  for (const root of scanRoots()) scanDirectory(root.directory, root.source, result);
  return finishApplicationIndex(result, customItems, pinnedPaths, startApps, installedApps);
}

/**
 * buildApplicationIndex for a running app: the folder walk is asynchronous, so
 * rebuilding after an install does not stall the launcher's search IPC.
 */
export async function buildApplicationIndexAsync(
  customItems: string[],
  pinnedPaths: string[] = [],
  startApps: ResolvedStartApp[] = [],
  installedApps: InstalledApp[] = [],
): Promise<AppEntry[]> {
  const result = new Map<string, AppEntry>();
  for (const root of scanRoots()) await scanDirectoryAsync(root.directory, root.source, result);
  return finishApplicationIndex(result, customItems, pinnedPaths, startApps, installedApps);
}

function finishApplicationIndex(
  result: Map<string, AppEntry>,
  customItems: string[],
  pinnedPaths: string[],
  startApps: ResolvedStartApp[],
  installedApps: InstalledApp[],
): AppEntry[] {
  for (const item of customItems) addCustomItem(item, result);
  // Ensure pinned app/file paths are present even if removed from custom items.
  for (const item of pinnedPaths) {
    if (!result.has(path.resolve(item).toLowerCase())) addCustomItem(item, result);
  }

  // Merge the complete Start Menu app list (UWP apps, shell virtual items,
  // KnownFolder executables). A synthesised entry is dropped when a .lnk/.exe
  // already covers it: by display name, or — for a KnownFolder executable — by
  // resolving to the same target path a scanned shortcut points at. Start Apps
  // are also deduplicated against one another by name (Get-StartApps lists
  // duplicate auto-generated entries).
  const pinned = new Set(pinnedPaths.map((item) => path.resolve(item).toLowerCase()));
  mergeStartApps(startApps, result, pinned);
  mergeInstalledApps(installedApps, startApps, result);

  // A Start Menu shortcut and a desktop shortcut commonly point at the same
  // executable. They are indexed under different filesystem paths, so without
  // this pass the launcher shows the same app twice. Group by display name and
  // resolve .lnk targets only for duplicate names; this preserves genuinely
  // different apps that happen to share a name while keeping startup scanning
  // cheap. A pinned entry wins over the Start Menu/desktop duplicate.
  const groups = new Map<string, AppEntry[]>();
  for (const entry of result.values()) {
    const key = entry.name.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const deduped: AppEntry[] = [];
  for (const group of groups.values()) {
    if (group.length === 1) {
      deduped.push(group[0]);
      continue;
    }
    const ordered = [...group].sort((left, right) => {
      const leftPinned = pinned.has(left.path.toLowerCase()) ? 0 : 1;
      const rightPinned = pinned.has(right.path.toLowerCase()) ? 0 : 1;
      return leftPinned - rightPinned;
    });
    const seen = new Set<string>();
    for (const entry of ordered) {
      const key = resolvedAppKey(entry);
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(entry);
      }
    }
  }
  return deduped;
}
