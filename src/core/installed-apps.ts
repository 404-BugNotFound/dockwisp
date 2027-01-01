import path from "node:path";

/**
 * One row from the Windows "Programs and Features" uninstall registry keys.
 * Field names mirror the values read by the PowerShell enumeration script so
 * the parser stays easy to test against captured registry output.
 */
export interface UninstallEntry {
  name: string;
  /** Registry key name, e.g. the product code or `Afterburner`. */
  key?: string;
  version?: string;
  publisher?: string;
  installLocation?: string;
  displayIcon?: string;
  uninstallString?: string;
  systemComponent?: boolean;
  parentKeyName?: string;
  releaseType?: string;
}

/** A Windows application discovered from an uninstall registry entry. */
export interface InstalledApp {
  name: string;
  /** Absolute path to the application's main executable. */
  path: string;
}

/** Version resources read from a candidate executable, used to confirm names. */
export interface ExecutableVersionInfo {
  productName?: string;
  fileDescription?: string;
}

/** A concrete `.exe` that may be the main program of an installed app. */
export interface ExecutableCandidate {
  path: string;
  directory: string;
  fileName: string;
  size?: number;
  /** PE subsystem: 2 = Windows GUI, 3 = console. */
  subsystem?: number;
  productName?: string;
  fileDescription?: string;
}

function pickString(
  record: Record<string, unknown>,
  keys: string[],
): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function pickRaw(
  record: Record<string, unknown>,
  keys: string[],
): unknown {
  for (const key of keys) {
    if (key in record) return record[key];
  }
  return undefined;
}

function asFlag(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    return text === "1" || text === "true";
  }
  return false;
}

/**
 * Parse the JSON produced by the uninstall-key enumeration script. PowerShell
 * emits a bare object for one row and nothing for zero rows; both shapes are
 * normalised to an array. Rows without a display name are dropped.
 */
export function parseUninstallEntries(json: string): UninstallEntry[] {
  let data: unknown;
  try {
    data = JSON.parse(json.replace(/^\uFEFF/, ""));
  } catch {
    return [];
  }
  const rows = Array.isArray(data) ? data : data == null ? [] : [data];
  const result: UninstallEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const name = pickString(record, ["Name", "DisplayName", "name", "displayName"]);
    if (!name) continue;
    const entry: UninstallEntry = { name };
    const key = pickString(record, ["Key", "PSChildName", "key"]);
    if (key) entry.key = key;
    const version = pickString(record, ["Version", "DisplayVersion", "version"]);
    if (version) entry.version = version;
    const publisher = pickString(record, ["Publisher", "publisher"]);
    if (publisher) entry.publisher = publisher;
    const installLocation = pickString(record, [
      "InstallLocation",
      "installLocation",
    ]);
    if (installLocation) entry.installLocation = installLocation;
    const displayIcon = pickString(record, ["DisplayIcon", "displayIcon"]);
    if (displayIcon) entry.displayIcon = displayIcon;
    const uninstallString = pickString(record, [
      "UninstallString",
      "uninstallString",
    ]);
    if (uninstallString) entry.uninstallString = uninstallString;
    const systemComponent = pickRaw(record, [
      "SystemComponent",
      "systemComponent",
    ]);
    if (asFlag(systemComponent)) entry.systemComponent = true;
    const parentKeyName = pickString(record, [
      "ParentKeyName",
      "parentKeyName",
    ]);
    if (parentKeyName) entry.parentKeyName = parentKeyName;
    const releaseType = pickString(record, ["ReleaseType", "releaseType"]);
    if (releaseType) entry.releaseType = releaseType;
    result.push(entry);
  }
  return result;
}

// Installer/runtime/driver products that show up in the uninstall registry but
// are not user-launchable applications.
const NOISE_NAME_PATTERNS: RegExp[] = [
  /\bredistributable\b/i,
  /\bredist\b/i,
  /\bruntime\b/i,
  /\bsdk\b/i,
  /\bdriver\b/i,
  /\bdrivers\b/i,
  /\bchipset\b/i,
  /\bframework\b/i,
  /\bvisual c\+\+/i,
  /\bdirectx\b/i,
  /\bupdate for\b/i,
  /\bhotfix\b/i,
  /\bsecurity update\b/i,
  /\bservice pack\b/i,
  /\blanguage pack\b/i,
  /\bclicktorun\b/i,
  /\bonline services\b/i,
  /\bcompatibility fix\b/i,
  /\bupdate health\b/i,
  /\bsysteminfo\b/i,
  /\bsystem clr types\b/i,
  /\bplatform-tools\b/i,
  /\bvs_[a-z0-9_]+/i,
  /\bcuda\b/i,
  /\bnsight\b/i,
  /\bsoftware development kit\b/i,
  /\bwindows sdk\b/i,
  /\bpython launcher\b/i,
  /\bepic online services\b/i,
  /\btools extension\b/i,
  /\bvisual studio installer\b/i,
];

const NOISE_NAME_FRAGMENTS = [
  "驱动程序",
  "运行库",
  "运行环境",
  "安全更新",
  "更新程序",
  "补丁",
  "组件",
];

/** Whether an uninstall display name is a component rather than an app. */
export function isNoiseInstalledName(name: string): boolean {
  const text = name.trim();
  if (!text) return true;
  if (NOISE_NAME_PATTERNS.some((pattern) => pattern.test(text))) return true;
  return NOISE_NAME_FRAGMENTS.some((fragment) => text.includes(fragment));
}

/** Whether a registry row should be considered as a launchable application. */
export function isDiscoverableUninstallEntry(entry: UninstallEntry): boolean {
  const name = entry.name.trim();
  if (name.length < 2) return false;
  if (entry.systemComponent) return false;
  if (entry.parentKeyName && entry.parentKeyName.trim()) return false;
  const release = (entry.releaseType ?? "").trim().toLowerCase();
  if (release && /(update|hotfix|security|patch|servicepack)/.test(release)) {
    return false;
  }
  if (isNoiseInstalledName(name)) return false;
  // Steam registers every installed game as an uninstall entry; those launch
  // through Steam, not through a local main executable.
  if (/^steam app /i.test(name)) return false;
  if (entry.uninstallString && /steam:\/\/uninstall/i.test(entry.uninstallString)) {
    return false;
  }
  return true;
}

/**
 * Strip trailing version / architecture suffixes from a DisplayName:
 * "MSI Afterburner 4.6.5" -> "MSI Afterburner",
 * "LocalSend 版本 1.17.0" -> "LocalSend".
 */
export function cleanInstalledAppName(raw: string): string {
  let name = raw.replace(/\s+/g, " ").trim();
  const original = name;
  for (let pass = 0; pass < 2; pass += 1) {
    const before = name;
    name = name
      .replace(/\s*[\(（]\s*(?:x64|x86|64[- ]?bit|32[- ]?bit)\s*[\)）]\s*$/i, "")
      .trim();
    name = name
      .replace(
        /\s*(?:[-–—]\s*)?(?:version|版本)\s*v?\d+(?:\.\d+)+(?:[.\-_][0-9a-z]+)*\s*$/i,
        "",
      )
      .trim();
    name = name
      .replace(/\s+v?\d+(?:\.\d+)+(?:[.\-_][0-9a-z]+)*\s*$/i, "")
      .trim();
    if (name === before) break;
  }
  if (name.length < 2 || !/[\p{L}\p{N}]/u.test(name)) return original;
  return name;
}

/** Lowercase alphanumeric-only key for comparing names across separators. */
export function normalizeAppKey(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Whether a path is an absolute Windows path (drive letter or UNC). */
export function isAbsoluteWindowsPath(filePath: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || /^\\\\[^\\]+\\[^\\]+/.test(filePath);
}

/** Expand %VARS% using the supplied environment, case-insensitively. */
export function expandWindowsPath(
  value: string,
  env: Record<string, string | undefined> = process.env,
): string {
  let text = value.trim();
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    text = text.slice(1, -1).trim();
  }
  if (!text.includes("%")) return text;
  const lookup = new Map<string, string>();
  for (const [key, entry] of Object.entries(env)) {
    if (typeof entry === "string" && entry) lookup.set(key.toLowerCase(), entry);
  }
  return text
    .replace(/%([^%]+)%/g, (whole, name: string) => lookup.get(name.toLowerCase()) ?? whole)
    .trim();
}

/**
 * Extract a filesystem path from a registry DisplayIcon value. Handles quoted
 * paths, unquoted paths with a trailing `,0` icon index and environment vars.
 */
export function cleanDisplayIconPath(
  value: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  let text = value.trim();
  if (!text) return undefined;
  if (text.startsWith('"')) {
    const close = text.indexOf('"', 1);
    if (close > 1) text = text.slice(1, close);
  } else {
    text = text.replace(/,\s*-?\d+\s*$/, "");
  }
  const expanded = expandWindowsPath(text, env);
  if (!expanded || !isAbsoluteWindowsPath(expanded)) return undefined;
  return path.win32.normalize(expanded);
}

const SYSTEM_COMMAND_NAMES = new Set([
  "msiexec.exe",
  "rundll32.exe",
  "cmd.exe",
  "powershell.exe",
  "pwsh.exe",
  "winget.exe",
  "wscript.exe",
  "cscript.exe",
  "explorer.exe",
  "regsvr32.exe",
  "mshta.exe",
  "conhost.exe",
]);

/**
 * Extract the executable path from a quoted or unquoted command line such as
 * `"C:\Program Files\Foo\uninstall.exe" /allusers`. System hosts like msiexec
 * return undefined because their path says nothing about the app's location.
 */
export function extractCommandExecutable(
  command: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const text = command.trim();
  if (!text) return undefined;
  let raw: string | undefined;
  if (text.startsWith('"')) {
    const close = text.indexOf('"', 1);
    if (close > 1) raw = text.slice(1, close);
  } else {
    const match = /^(.+?\.exe)(?=\s|$)/i.exec(text);
    if (match) raw = match[1];
  }
  if (!raw) return undefined;
  const expanded = expandWindowsPath(raw, env);
  if (
    !expanded ||
    !isAbsoluteWindowsPath(expanded) ||
    path.win32.extname(expanded).toLowerCase() !== ".exe"
  ) {
    return undefined;
  }
  const base = path.win32.basename(expanded).toLowerCase();
  if (SYSTEM_COMMAND_NAMES.has(base)) return undefined;
  return path.win32.normalize(expanded);
}

/**
 * Whether a path lies in a location that holds installers, caches, shared
 * components or Windows' own binaries rather than a user application.
 */
export function isExcludedAppPath(
  filePath: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!filePath) return true;
  const normalized = path.win32.normalize(filePath).toLowerCase();
  const systemRoot = env.SystemRoot?.trim() || env.windir?.trim() || "C:\\Windows";
  const windowsDir = path.win32
    .normalize(systemRoot)
    .toLowerCase()
    .replace(/[\\/]+$/, "");
  if (normalized === windowsDir || normalized.startsWith(`${windowsDir}\\`)) return true;
  const segments = [
    "\\package cache\\",
    "\\installer2\\",
    "\\installercore\\",
    "\\installshield installation information\\",
    "\\windowsapps\\",
    "\\$recycle.bin\\",
    "\\common files\\",
    "\\microsoft\\winget\\",
  ];
  if (segments.some((segment) => normalized.includes(segment))) return true;
  const localAppData = (env.LOCALAPPDATA ?? env.LocalAppData ?? "").trim().toLowerCase();
  if (localAppData) {
    const base = path.win32.normalize(localAppData).toLowerCase().replace(/[\\/]+$/, "");
    if (normalized.startsWith(`${base}\\package cache\\`)) return true;
  }
  const programData = (env.ProgramData ?? env.PROGRAMDATA ?? "").trim().toLowerCase();
  if (programData) {
    const base = path.win32.normalize(programData).toLowerCase().replace(/[\\/]+$/, "");
    if (normalized.startsWith(`${base}\\package cache\\`)) return true;
  }
  return false;
}

const EXCLUDED_EXE_PATTERNS: RegExp[] = [
  /unins/i,
  /uninst/i,
  /卸载/,
  /setup/i,
  /^install/i,
  /installer/i,
  /\bupdate/i,
  /updater/i,
  /upgrade/i,
  /upd/i,
  /report/i,
  /helper/i,
  /crash/i,
  /redist/i,
  /dxsetup/i,
  /oalinst/i,
  /dotnet/i,
  /^kb\d+/i,
];

/** Whether an executable filename looks like an installer/helper, not the app. */
export function isExcludedExecutableName(fileName: string): boolean {
  const stem = fileName.toLowerCase().replace(/\.exe$/i, "");
  if (!stem) return true;
  return EXCLUDED_EXE_PATTERNS.some((pattern) => pattern.test(stem));
}

/** Directory candidates derived from an uninstall entry's recorded paths. */
export function candidateDirectories(
  entry: UninstallEntry,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const dirs: string[] = [];
  const add = (directory: string | undefined): void => {
    if (!directory) return;
    const normalized = path.win32.normalize(directory);
    if (!isAbsoluteWindowsPath(normalized)) return;
    if (isExcludedAppPath(normalized, env)) return;
    const key = normalized.toLowerCase();
    if (dirs.some((item) => item.toLowerCase() === key)) return;
    dirs.push(normalized);
  };
  if (entry.installLocation) {
    const location = expandWindowsPath(entry.installLocation, env).replace(/[\\/]+$/, "");
    if (location && path.win32.extname(location).toLowerCase() !== ".exe") add(location);
  }
  const icon = entry.displayIcon ? cleanDisplayIconPath(entry.displayIcon, env) : undefined;
  if (icon) add(path.win32.dirname(icon));
  const uninstaller = entry.uninstallString
    ? extractCommandExecutable(entry.uninstallString, env)
    : undefined;
  if (uninstaller) add(path.win32.dirname(uninstaller));
  return dirs;
}

/** Direct executable path named by DisplayIcon, when it is an app-like exe. */
export function displayIconExecutable(
  entry: UninstallEntry,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!entry.displayIcon) return undefined;
  const icon = cleanDisplayIconPath(entry.displayIcon, env);
  if (!icon || path.win32.extname(icon).toLowerCase() !== ".exe") return undefined;
  if (isExcludedAppPath(icon, env)) return undefined;
  if (isExcludedExecutableName(path.win32.basename(icon))) return undefined;
  return icon;
}

/**
 * Score candidate executables and choose the app's main program. DisplayIcon
 * naming the executable is the strongest signal; an executable matching the
 * display name / install folder or its version ProductName comes next. A
 * single surviving GUI executable can be accepted as a last resort once
 * version resources were consulted.
 */
export function pickMainExecutable(
  entry: UninstallEntry,
  candidates: ExecutableCandidate[],
  options: {
    iconExecutable?: string;
    allowSingleFallback?: boolean;
    env?: Record<string, string | undefined>;
  } = {},
): string | null {
  const env = options.env ?? process.env;
  const cleanName = cleanInstalledAppName(entry.name);
  const nameKeys = new Set(
    [normalizeAppKey(cleanName), normalizeAppKey(entry.name)].filter((key) => key.length > 0),
  );
  const iconExecutable = options.iconExecutable
    ? path.win32.normalize(options.iconExecutable).toLowerCase()
    : "";
  const plausible: Array<{ candidate: ExecutableCandidate; score: number }> = [];
  for (const candidate of candidates) {
    const fileName = candidate.fileName || path.win32.basename(candidate.path);
    if (isExcludedExecutableName(fileName)) continue;
    if (candidate.subsystem !== undefined && candidate.subsystem !== 2) continue;
    if (isExcludedAppPath(candidate.path, env)) continue;
    const stem = fileName.replace(/\.exe$/i, "");
    const exeKey = normalizeAppKey(stem);
    if (!exeKey) continue;
    const normalizedPath = path.win32.normalize(candidate.path).toLowerCase();
    let score = 0;
    if (iconExecutable && normalizedPath === iconExecutable) score += 1000;
    if (nameKeys.has(exeKey)) score += 500;
    else if (exeKey.length >= 4) {
      for (const nameKey of nameKeys) {
        if (nameKey.length >= 4 && (nameKey.includes(exeKey) || exeKey.includes(nameKey))) {
          score += 400;
          break;
        }
      }
    }
    const folderKey = normalizeAppKey(path.win32.basename(candidate.directory));
    if (folderKey) {
      if (folderKey === exeKey) score += 450;
      else if (
        exeKey.length >= 4 &&
        folderKey.length >= 4 &&
        (folderKey.includes(exeKey) || exeKey.includes(folderKey))
      ) {
        score += 300;
      }
    }
    const productKeys = [
      normalizeAppKey(candidate.productName ?? ""),
      normalizeAppKey(candidate.fileDescription ?? ""),
    ].filter((key) => key.length > 0);
    if (productKeys.some((key) => nameKeys.has(key) || (folderKey.length >= 4 && key === folderKey))) {
      score += 420;
    } else if (
      productKeys.some(
        (key) =>
          key.length >= 4 &&
          [...nameKeys, folderKey].some(
            (target) =>
              target.length >= 4 && (target.includes(key) || key.includes(target)),
          ),
      )
    ) {
      score += 200;
    }
    if ((candidate.size ?? 0) > 0) {
      score += Math.min(20, Math.floor((candidate.size ?? 0) / 5_000_000));
    }
    plausible.push({ candidate, score });
  }
  if (plausible.length === 0) return null;
  plausible.sort(
    (left, right) =>
      right.score - left.score ||
      (right.candidate.size ?? 0) - (left.candidate.size ?? 0) ||
      left.candidate.path.localeCompare(right.candidate.path),
  );
  const best = plausible[0];
  if (best.score >= 300) return best.candidate.path;
  if (options.allowSingleFallback && plausible.length === 1) return best.candidate.path;
  return null;
}

/**
 * Drop discovered apps already covered by an existing index entry (by display
 * name, executable path, or executable folder) or by an earlier discovered app.
 * Same-folder matching catches launchers whose existing shortcut points at a
 * sibling executable (for example EA's `EALauncher.exe` vs `EADesktop.exe`).
 */
export function filterNewInstalledApps(
  installedApps: InstalledApp[],
  existingNames: Set<string>,
  existingTargets: Set<string>,
  existingDirectories: Set<string> = new Set(),
): InstalledApp[] {
  const names = new Set(existingNames);
  const targets = new Set(existingTargets);
  const result: InstalledApp[] = [];
  for (const app of installedApps) {
    const name = app.name.trim();
    const filePath = app.path.trim();
    if (!name || !filePath) continue;
    const nameKey = name.toLowerCase();
    const targetKey = path.win32.normalize(filePath).toLowerCase();
    const directoryKey = path.win32.dirname(targetKey).toLowerCase();
    if (
      names.has(nameKey) ||
      targets.has(targetKey) ||
      existingDirectories.has(directoryKey)
    ) {
      continue;
    }
    names.add(nameKey);
    targets.add(targetKey);
    result.push({ name, path: filePath });
  }
  return result;
}
