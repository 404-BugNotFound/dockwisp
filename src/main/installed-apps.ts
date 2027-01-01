import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  candidateDirectories,
  cleanInstalledAppName,
  displayIconExecutable,
  isDiscoverableUninstallEntry,
  isExcludedAppPath,
  isExcludedExecutableName,
  parseUninstallEntries,
  pickMainExecutable,
  type ExecutableCandidate,
  type ExecutableVersionInfo,
  type InstalledApp,
  type UninstallEntry,
} from "../core/installed-apps";

export type { InstalledApp } from "../core/installed-apps";

/**
 * PowerShell script: read the three uninstall registry hives Windows uses for
 * "Programs and Features". Only plain registry reads run here; file-system
 * scanning and executable selection stay in Node so they can be tested.
 */
const UNINSTALL_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$keys = @(
  'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$items = foreach ($key in $keys) {
  Get-ItemProperty -Path $key | Where-Object { $_.DisplayName } | ForEach-Object {
    [pscustomobject]@{
      Name = [string]$_.DisplayName
      Key = [string]$_.PSChildName
      Version = [string]$_.DisplayVersion
      Publisher = [string]$_.Publisher
      InstallLocation = [string]$_.InstallLocation
      DisplayIcon = [string]$_.DisplayIcon
      UninstallString = [string]$_.UninstallString
      SystemComponent = $_.SystemComponent
      ParentKeyName = [string]$_.ParentKeyName
      ReleaseType = [string]$_.ReleaseType
    }
  }
}
$items | ConvertTo-Json -Compress
`;

/**
 * PowerShell script: read ProductName/FileDescription for a batch of
 * executable paths supplied as a JSON array on stdin. Only ambiguous
 * candidates need this extra confirmation pass.
 */
const VERSION_INFO_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$text = [Console]::In.ReadToEnd()
if (-not $text) { return }
$paths = @($text | ConvertFrom-Json)
$result = foreach ($p in $paths) {
  $info = (Get-Item -LiteralPath ([string]$p)).VersionInfo
  if ($info) {
    [pscustomobject]@{
      Path = [string]$p
      ProductName = [string]$info.ProductName
      FileDescription = [string]$info.FileDescription
    }
  }
}
$result | ConvertTo-Json -Compress
`;

/** Enumerate raw uninstall registry rows; resolves to [] on any failure. */
export function enumerateUninstallEntries(timeoutMs = 15_000): Promise<UninstallEntry[]> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (entries: UninstallEntry[]): void => {
      if (settled) return;
      settled = true;
      resolve(entries);
    };
    let child;
    try {
      child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", UNINSTALL_SCRIPT],
        { windowsHide: true },
      );
    } catch {
      done([]);
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already exited.
      }
      done([]);
    }, timeoutMs);
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", () => {
      clearTimeout(timer);
      done([]);
    });
    child.on("close", () => {
      clearTimeout(timer);
      done(parseUninstallEntries(Buffer.concat(chunks).toString("utf8")));
    });
  });
}

/** Parse the version-info batch JSON into a map keyed by lowercased path. */
export function parseVersionInfo(json: string): Map<string, ExecutableVersionInfo> {
  const result = new Map<string, ExecutableVersionInfo>();
  let data: unknown;
  try {
    const text = json.replace(/^\uFEFF/, "").trim();
    data = text ? JSON.parse(text) : null;
  } catch {
    return result;
  }
  const rows = Array.isArray(data) ? data : data == null ? [] : [data];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const filePath = typeof record.Path === "string" ? record.Path.trim() : "";
    if (!filePath) continue;
    const info: ExecutableVersionInfo = {};
    if (typeof record.ProductName === "string" && record.ProductName.trim()) {
      info.productName = record.ProductName.trim();
    }
    if (typeof record.FileDescription === "string" && record.FileDescription.trim()) {
      info.fileDescription = record.FileDescription.trim();
    }
    if (!info.productName && !info.fileDescription) continue;
    result.set(path.win32.normalize(filePath).toLowerCase(), info);
  }
  return result;
}

/** Read version resources for a batch of executables via one PowerShell run. */
export function readExecutableVersionInfo(
  paths: string[],
  timeoutMs = 8_000,
): Promise<Map<string, ExecutableVersionInfo>> {
  return new Promise((resolve) => {
    if (paths.length === 0) {
      resolve(new Map());
      return;
    }
    let settled = false;
    const done = (info: Map<string, ExecutableVersionInfo>): void => {
      if (settled) return;
      settled = true;
      resolve(info);
    };
    let child;
    try {
      child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", VERSION_INFO_SCRIPT],
        { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
      );
    } catch {
      done(new Map());
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // Already exited.
      }
      done(new Map());
    }, timeoutMs);
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stdin?.on("error", () => {
      // The process may exit before consuming stdin; ignore EPIPE.
    });
    try {
      child.stdin?.end(JSON.stringify(paths), "utf8");
    } catch {
      // Ignore a closed stdin; close/error handlers still settle.
    }
    child.on("error", () => {
      clearTimeout(timer);
      done(new Map());
    });
    child.on("close", () => {
      clearTimeout(timer);
      done(parseVersionInfo(Buffer.concat(chunks).toString("utf8")));
    });
  });
}

/**
 * Read the PE optional header subsystem: 2 = Windows GUI, 3 = console.
 * Returns undefined for unreadable or non-PE files.
 */
function readPeSubsystem(filePath: string): number | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const dos = Buffer.alloc(64);
    if (readSync(fd, dos, 0, dos.length, 0) < dos.length) return undefined;
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return undefined;
    const peOffset = dos.readUInt32LE(0x3c);
    if (peOffset <= 0 || peOffset > 0x10000000) return undefined;
    const header = Buffer.alloc(24 + 96);
    if (readSync(fd, header, 0, header.length, peOffset) < header.length) return undefined;
    if (header[0] !== 0x50 || header[1] !== 0x45 || header[2] !== 0 || header[3] !== 0) {
      return undefined;
    }
    const magic = header.readUInt16LE(24);
    if (magic !== 0x10b && magic !== 0x20b) return undefined;
    return header.readUInt16LE(24 + 68);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Already closed.
      }
    }
  }
}

export interface ResolveInstalledAppsOptions {
  env?: Record<string, string | undefined>;
  readVersionInfo?: (paths: string[]) => Promise<Map<string, ExecutableVersionInfo>>;
}

interface CandidateWork {
  entry: UninstallEntry;
  candidates: ExecutableCandidate[];
  iconExecutable?: string;
}

/**
 * Resolve uninstall registry rows to launchable applications by locating each
 * app's main GUI executable. Pure registry rows plus file-system scanning can
 * be tested with injected version info; production uses PowerShell.
 */
export async function resolveInstalledAppsFromEntries(
  entries: UninstallEntry[],
  options: ResolveInstalledAppsOptions = {},
): Promise<InstalledApp[]> {
  const env = options.env ?? process.env;
  const readVersionInfo = options.readVersionInfo ?? readExecutableVersionInfo;
  const dirCache = new Map<string, string[]>();
  const exeMetaCache = new Map<string, { size: number; subsystem: number | undefined }>();
  const works: CandidateWork[] = [];

  for (const entry of entries) {
    if (!isDiscoverableUninstallEntry(entry)) continue;
    const dirs = candidateDirectories(entry, env);
    const iconExecutable = displayIconExecutable(entry, env);
    const paths = new Map<string, string>();
    for (const dir of dirs) {
      const dirKey = dir.toLowerCase();
      let listing = dirCache.get(dirKey);
      if (!listing) {
        listing = [];
        try {
          for (const item of readdirSync(dir, { withFileTypes: true })) {
            if (!item.isFile()) continue;
            if (path.win32.extname(item.name).toLowerCase() !== ".exe") continue;
            listing.push(path.win32.join(dir, item.name));
          }
        } catch {
          listing = [];
        }
        dirCache.set(dirKey, listing);
      }
      for (const file of listing) paths.set(file.toLowerCase(), file);
    }
    if (iconExecutable && existsSync(iconExecutable)) {
      paths.set(iconExecutable.toLowerCase(), iconExecutable);
    }

    const candidates: ExecutableCandidate[] = [];
    for (const file of paths.values()) {
      if (isExcludedAppPath(file, env)) continue;
      const fileName = path.win32.basename(file);
      if (isExcludedExecutableName(fileName)) continue;
      const fileKey = file.toLowerCase();
      let meta = exeMetaCache.get(fileKey);
      if (!meta) {
        let size = 0;
        try {
          const stats = statSync(file);
          if (!stats.isFile()) continue;
          size = stats.size;
        } catch {
          continue;
        }
        const subsystem = readPeSubsystem(file);
        meta = { size, subsystem };
        exeMetaCache.set(fileKey, meta);
      }
      // Only GUI executables are user-launchable apps; this drops CLI helpers
      // (bun, rg, python, node) that happen to live in their own folders.
      if (meta.subsystem !== 2) continue;
      candidates.push({
        path: file,
        directory: path.win32.dirname(file),
        fileName,
        size: meta.size,
        subsystem: meta.subsystem,
      });
    }
    if (candidates.length === 0) continue;
    works.push({ entry, candidates, iconExecutable });
  }

  const resolved: Array<{ app: InstalledApp; version?: string }> = [];
  const pending: CandidateWork[] = [];
  for (const work of works) {
    const picked = pickMainExecutable(work.entry, work.candidates, {
      iconExecutable: work.iconExecutable,
      allowSingleFallback: false,
      env,
    });
    if (picked) {
      resolved.push({
        app: { name: cleanInstalledAppName(work.entry.name), path: picked },
        version: work.entry.version,
      });
    } else {
      pending.push(work);
    }
  }

  if (pending.length > 0) {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const work of pending) {
      for (const candidate of work.candidates) {
        const key = path.win32.normalize(candidate.path).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        paths.push(candidate.path);
      }
    }
    let versionInfo = new Map<string, ExecutableVersionInfo>();
    if (paths.length > 0) {
      try {
        versionInfo = await readVersionInfo(paths);
      } catch {
        versionInfo = new Map();
      }
    }
    for (const work of pending) {
      const candidates = work.candidates.map((candidate) => {
        const info = versionInfo.get(path.win32.normalize(candidate.path).toLowerCase());
        if (!info) return candidate;
        return {
          ...candidate,
          productName: info.productName,
          fileDescription: info.fileDescription,
        };
      });
      const picked = pickMainExecutable(work.entry, candidates, {
        iconExecutable: work.iconExecutable,
        allowSingleFallback: true,
        env,
      });
      if (picked) {
        resolved.push({
          app: { name: cleanInstalledAppName(work.entry.name), path: picked },
          version: work.entry.version,
        });
      }
    }
  }

  const deduped: InstalledApp[] = [];
  const seenPaths = new Set<string>();
  const seenNames = new Set<string>();
  const sorted = resolved.sort((left, right) => {
    const byName = left.app.name.localeCompare(right.app.name);
    if (byName !== 0) return byName;
    const byVersion = compareVersionsDesc(left.version, right.version);
    if (byVersion !== 0) return byVersion;
    const leftX86 = /\(x86\)/i.test(left.app.path) ? 1 : 0;
    const rightX86 = /\(x86\)/i.test(right.app.path) ? 1 : 0;
    if (leftX86 !== rightX86) return leftX86 - rightX86;
    return left.app.path.localeCompare(right.app.path);
  });
  for (const item of sorted) {
    const app = item.app;
    const pathKey = path.win32.normalize(app.path).toLowerCase();
    const nameKey = app.name.toLowerCase();
    if (!nameKey || seenPaths.has(pathKey) || seenNames.has(nameKey)) continue;
    seenPaths.add(pathKey);
    seenNames.add(nameKey);
    deduped.push(app);
  }
  return deduped;
}

/** Sort newer dotted versions first; missing/invalid versions rank last. */
function compareVersionsDesc(left?: string, right?: string): number {
  const parse = (value?: string): number[] =>
    (value ?? "")
      .replace(/[^0-9.]+/g, ".")
      .split(".")
      .map((part) => Number(part) || 0);
  const a = parse(left);
  const b = parse(right);
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (b[index] ?? 0) - (a[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Load the cached discovered-app list; returns [] on any failure. */
export function loadCachedInstalledApps(cachePath: string): InstalledApp[] {
  try {
    const data = JSON.parse(readFileSync(cachePath, "utf8").replace(/^\uFEFF/, ""));
    if (!Array.isArray(data)) return [];
    const apps: InstalledApp[] = [];
    for (const item of data) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name.trim() : "";
      const filePath = typeof record.path === "string" ? record.path.trim() : "";
      if (!name || !filePath) continue;
      apps.push({ name, path: filePath });
    }
    return apps;
  } catch {
    return [];
  }
}

/**
 * Re-scan uninstall registry entries, resolve them to main executables, write
 * the cache and return the fresh list. An empty enumeration (PowerShell
 * failure or timeout) leaves the previous cache untouched and returns [].
 */
export async function refreshInstalledApps(
  cachePath: string,
  timeoutMs = 15_000,
): Promise<InstalledApp[]> {
  const entries = await enumerateUninstallEntries(timeoutMs);
  if (entries.length === 0) return [];
  const resolved = await resolveInstalledAppsFromEntries(entries);
  try {
    writeFileSync(cachePath, JSON.stringify(resolved), "utf8");
  } catch {
    // A non-writable cache directory must not break discovery.
  }
  return resolved;
}
