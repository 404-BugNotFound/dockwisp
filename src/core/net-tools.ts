/**
 * Pure parsing and presentation helpers for the network commands:
 *
 *  - "端口 8080" / "port 8080": netstat rows -> processes holding the port
 *  - "ip": adapter / address / MAC rows, with the public IP only on request
 *
 * Everything here is string-in / value-out so the netstat, PowerShell and
 * process-listing parsers can be tested without spawning anything.
 */

export type PortProtocol = "TCP" | "UDP";

/** One netstat connection / endpoint row. */
export interface PortEntry {
  protocol: PortProtocol;
  /** Local address as printed: "0.0.0.0", "127.0.0.1", "[::]". */
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  /** null for UDP rows ("*:*") and unparsable endpoints. */
  remotePort: number | null;
  /** "LISTENING" / "ESTABLISHED" / …; empty for UDP. */
  state: string;
  pid: number;
}

export interface PortQuery {
  /** null when the user typed just "端口" / "port" or an invalid number. */
  port: number | null;
  /** Non-empty when the number is out of range. */
  error: string;
}

const PORT_PREFIX_RE = /^(?:port|端口)\s*(\d*)$/i;
const PORT_MIN = 1;
const PORT_MAX = 65_535;

/**
 * Recognise the port-search mode: "端口 8080", "port 8080", "端口", "port".
 * Returns null when the text is an ordinary search.
 */
export function parsePortQuery(text: string): PortQuery | null {
  const match = PORT_PREFIX_RE.exec(text.trim());
  if (!match) return null;
  const digits = match[1];
  if (!digits) return { port: null, error: "" };
  const value = Number(digits);
  if (!Number.isInteger(value) || value < PORT_MIN || value > PORT_MAX) {
    return { port: null, error: `端口号需在 ${PORT_MIN}–${PORT_MAX} 之间` };
  }
  return { port: value, error: "" };
}

/** Split "0.0.0.0:80", "[::]:443" or "*:*" into address and port. */
function parseEndpoint(value: string): { address: string; port: number | null } {
  const text = value.trim();
  if (!text) return { address: "", port: null };
  const bracketed = /^(\[[^\]]+\]):(\d+|\*)$/.exec(text);
  if (bracketed) {
    return {
      address: bracketed[1],
      port: bracketed[2] === "*" ? null : Number(bracketed[2]),
    };
  }
  const separator = text.lastIndexOf(":");
  if (separator < 0) return { address: text, port: null };
  const portText = text.slice(separator + 1);
  if (portText === "*") return { address: text.slice(0, separator), port: null };
  if (!/^\d+$/.test(portText)) return { address: text, port: null };
  return { address: text.slice(0, separator), port: Number(portText) };
}

/**
 * Parse `netstat -ano` output. Only lines whose protocol is TCP / UDP are read,
 * so the (localised) header and any trailing text are ignored. Works for both
 * "TCP  local  remote  STATE  pid" and "UDP  local  remote  pid".
 */
export function parseNetstatOutput(output: string): PortEntry[] {
  const entries: PortEntry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const tokens = rawLine.trim().split(/\s+/);
    if (tokens.length < 4) continue;
    const protocol = tokens[0].toUpperCase();
    if (protocol !== "TCP" && protocol !== "UDP") continue;
    const pidText = tokens[tokens.length - 1];
    if (!/^\d+$/.test(pidText)) continue;
    const local = parseEndpoint(tokens[1]);
    // A listening socket always has a local port; malformed rows are dropped.
    if (local.port === null) continue;
    const remote = parseEndpoint(tokens[2] ?? "");
    const state = protocol === "TCP" && tokens.length >= 5 ? tokens.slice(3, -1).join(" ") : "";
    entries.push({
      protocol,
      localAddress: local.address,
      localPort: local.port,
      remoteAddress: remote.address,
      remotePort: remote.port,
      state,
      pid: Number(pidText),
    });
  }
  return entries;
}

/** Entries that use `port` as their local port, listeners first. */
export function selectPortEntries(entries: PortEntry[], port: number): PortEntry[] {
  return entries
    .filter((entry) => entry.localPort === port)
    .sort((left, right) => stateRank(left.state) - stateRank(right.state) || left.pid - right.pid);
}

function stateRank(state: string): number {
  if (state === "LISTENING") return 0;
  if (!state) return 1;
  return 2;
}

export interface PortGroup {
  protocol: PortProtocol;
  pid: number;
  process: string;
  state: string;
  /** Distinct local endpoints, e.g. "0.0.0.0:8080" and "[::]:8080". */
  addresses: string[];
}

/**
 * Collapse netstat rows into one row per protocol + pid + state so a process
 * bound on IPv4 and IPv6 is listed once with both addresses. `processName`
 * resolves a PID; unknown PIDs fall back to "PID 1234".
 */
export function groupPortEntries(
  entries: PortEntry[],
  processName: (pid: number) => string | undefined,
): PortGroup[] {
  const groups = new Map<string, PortGroup>();
  for (const entry of entries) {
    const name = (processName(entry.pid) ?? "").trim() || `PID ${entry.pid}`;
    const key = `${entry.protocol}|${entry.pid}|${entry.state}`;
    const endpoint = `${entry.localAddress}:${entry.localPort}`;
    const existing = groups.get(key);
    if (existing) {
      if (!existing.addresses.includes(endpoint)) existing.addresses.push(endpoint);
      continue;
    }
    groups.set(key, {
      protocol: entry.protocol,
      pid: entry.pid,
      process: name,
      state: entry.state,
      addresses: [endpoint],
    });
  }
  return [...groups.values()].sort(
    (left, right) =>
      stateRank(left.state) - stateRank(right.state) ||
      left.protocol.localeCompare(right.protocol) ||
      left.pid - right.pid,
  );
}

/** Processes Windows will not let anyone terminate, plus user-facing wording. */
const CRITICAL_PROCESSES = new Set([
  "system",
  "system idle process",
  "idle",
  "registry",
  "memory compression",
  "smss",
  "csrss",
  "wininit",
  "services",
  "lsass",
  "winlogon",
]);

function processKey(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/, "");
}

/** Why a PID must not be killed, or "" when it is a normal user process. */
export function killBlockReason(pid: number, process: string): string {
  if (pid <= 4) return "系统进程，不能结束";
  if (CRITICAL_PROCESSES.has(processKey(process))) return `${process} 是系统关键进程，不能结束`;
  return "";
}

export interface PortRowView {
  title: string;
  subtitle: string;
  /** Non-empty: the row must not be killed; show this instead. */
  blocked: string;
  /** The process could not be inspected: ending it likely needs admin rights. */
  needsAdmin: boolean;
}

/** Title / subtitle for one grouped port row. */
export function describePortGroup(group: PortGroup, port: number): PortRowView {
  const blocked = killBlockReason(group.pid, group.process);
  const needsAdmin = /^PID \d+$/.test(group.process);
  const addresses =
    group.addresses.slice(0, 3).join("、") +
    (group.addresses.length > 3 ? ` 等 ${group.addresses.length} 个地址` : "");
  const details = [group.protocol, group.state || "—", addresses, `PID ${group.pid}`].filter(Boolean);
  const hint = blocked
    ? blocked
    : needsAdmin
      ? "进程信息不可读，结束它可能需要管理员权限"
      : "回车结束进程（需再按一次确认）";
  return {
    title: `${group.process} · PID ${group.pid}`,
    subtitle: `${details.join(" · ")} · 端口 ${port} · ${hint}`,
    blocked,
    needsAdmin,
  };
}

// ------------------------------------------------------------------ network

export interface NetworkAddress {
  address: string;
  family: 4 | 6;
  kind: "global" | "link-local" | "loopback";
}

export interface NetworkAdapter {
  /** Friendly name (连接名), e.g. "以太网". */
  name: string;
  description: string;
  /** "AA-BB-CC-DD-EE-FF"; empty when the adapter has none. */
  mac: string;
  addresses: NetworkAddress[];
  gateways: string[];
}

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;

/** Classify one address; returns null for empty / malformed values. */
export function classifyAddress(value: string): NetworkAddress | null {
  const text = value.trim();
  if (!text) return null;
  // IPv6 zone indexes ("fe80::1%12") are not part of the address itself.
  const address = text.replace(/%.*$/, "");
  if (IPV4_RE.test(address)) {
    const parts = address.split(".").map(Number);
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
    if (parts[0] === 127) return { address, family: 4, kind: "loopback" };
    if (parts[0] === 169 && parts[1] === 254) return { address, family: 4, kind: "link-local" };
    return { address, family: 4, kind: "global" };
  }
  if (!address.includes(":")) return null;
  const lower = address.toLowerCase();
  if (lower === "::1") return { address, family: 6, kind: "loopback" };
  if (/^fe[89ab]/.test(lower)) return { address, family: 6, kind: "link-local" };
  return { address, family: 6, kind: "global" };
}

function asText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === null || value === undefined ? [] : [value];
}

/**
 * Parse the JSON from the adapter script: [{name, description, mac,
 * addresses[], gateways[]}] (a single object for one adapter). Adapters without
 * an address are dropped; IPv4 comes first.
 */
export function parseAdapterJson(output: string): NetworkAdapter[] {
  const text = output.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const adapters: NetworkAdapter[] = [];
  for (const item of asList(parsed)) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const name = asText(raw.name) || asText(raw.description);
    if (!name) continue;
    const addresses: NetworkAddress[] = [];
    for (const value of asList(raw.addresses)) {
      const address = classifyAddress(asText(value));
      if (address && !addresses.some((item) => item.address === address.address)) {
        addresses.push(address);
      }
    }
    if (addresses.length === 0) continue;
    addresses.sort(
      (left, right) =>
        left.family - right.family ||
        (left.kind === "global" ? 0 : 1) - (right.kind === "global" ? 0 : 1),
    );
    adapters.push({
      name,
      description: asText(raw.description),
      mac: asText(raw.mac).toUpperCase(),
      addresses,
      gateways: asList(raw.gateways)
        .map((value) => asText(value))
        .filter(Boolean),
    });
  }
  return adapters.sort(
    (left, right) =>
      Number(right.addresses.some((item) => item.family === 4 && item.kind === "global")) -
        Number(left.addresses.some((item) => item.family === 4 && item.kind === "global")) ||
      left.name.localeCompare(right.name, "zh-Hans-CN"),
  );
}

export interface IpInfoRow {
  /** Stable id for the launcher result. */
  id: string;
  title: string;
  subtitle: string;
  /** Address copied on Enter; null for the "查询外网 IP" action row. */
  copy: string | null;
}

/**
 * Launcher rows for local addresses. Loopback is skipped (not useful as a
 * LAN address); link-local IPv6 is kept but labelled. MAC and adapter name are
 * repeated on every row so a copied address also tells where it came from.
 */
export function buildIpRows(adapters: NetworkAdapter[]): IpInfoRow[] {
  const rows: IpInfoRow[] = [];
  adapters.forEach((adapter, adapterIndex) => {
    adapter.addresses.forEach((address, addressIndex) => {
      if (address.kind === "loopback") return;
      const family = address.family === 4 ? "IPv4" : "IPv6";
      const notes = [family];
      if (address.kind === "link-local") notes.push("链路本地");
      if (adapter.mac) notes.push(`MAC ${adapter.mac}`);
      rows.push({
        id: `ip:${adapterIndex}:${addressIndex}`,
        title: address.address,
        subtitle: `${adapter.name} · ${notes.join(" · ")} · 回车复制`,
        copy: address.address,
      });
    });
  });
  return rows;
}

/** Recognise the "ip" search: local info, or an explicit public-IP lookup. */
export function parseIpQuery(text: string): "local" | "public" | null {
  // "IP 地址" / "本机 IP" all collapse to one form before matching.
  const query = text.trim().toLowerCase().replace(/\s+/g, "");
  if (!query) return null;
  if (/^(?:外网|公网|public|external)(?:ip|地址)?$/.test(query)) return "public";
  if (query === "myip") return "public";
  if (
    /^(?:ip|ip地址|本机ip|本机地址|内网ip|内网地址|局域网ip|局域网地址|网卡|网卡信息|网络信息|ipconfig|mylocalip)$/.test(
      query,
    )
  ) {
    return "local";
  }
  return null;
}

/** Validate an IPv4/IPv6 literal returned by the public-IP service. */
export function isIpAddress(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 64) return false;
  if (IPV4_RE.test(text)) {
    return text.split(".").every((part) => {
      const value = Number(part);
      return Number.isInteger(value) && value >= 0 && value <= 255;
    });
  }
  return /^[0-9a-f:]+$/i.test(text) && text.includes(":") && text.split(":").length >= 3;
}

/** Parse {"ip":"1.2.3.4"} (ipify JSON); null when the payload is unusable. */
export function parsePublicIpJson(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object") return null;
    const value = (parsed as Record<string, unknown>).ip;
    return typeof value === "string" && isIpAddress(value) ? value.trim() : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- processes

export interface ProcessInfo {
  pid: number;
  /** Process name without ".exe" (Get-Process ProcessName). */
  name: string;
  /** Executable path; empty when the process cannot be inspected. */
  path: string;
}

/** Host-side view of one "kill PID" attempt. */
export interface KillOutcome {
  name: string;
  gone: boolean;
}

/** How long a first Enter stays armed before it must be pressed again. */
export const KILL_CONFIRM_WINDOW_MS = 8_000;

export interface KillTicket {
  /** The launcher row that was armed. */
  key: string;
  at: number;
}

export type KillConfirmStep =
  | { step: "blocked"; reason: string }
  | { step: "armed"; ticket: KillTicket }
  | { step: "kill" };

/**
 * Two-step confirmation for ending a process: the first Enter arms the row,
 * a second Enter on the same row within KILL_CONFIRM_WINDOW_MS ends it.
 * System / critical processes are refused outright.
 */
export function killConfirmStep(
  pending: KillTicket | null,
  request: { key: string; pid: number; process: string },
  now: number,
): KillConfirmStep {
  const blocked = killBlockReason(request.pid, request.process);
  if (blocked) return { step: "blocked", reason: blocked };
  if (
    pending &&
    pending.key === request.key &&
    now - pending.at >= 0 &&
    now - pending.at <= KILL_CONFIRM_WINDOW_MS
  ) {
    return { step: "kill" };
  }
  return { step: "armed", ticket: { key: request.key, at: now } };
}

/** Parse the process JSON: [{pid, name, path}] (a single object allowed). */
export function parseProcessJson(output: string): ProcessInfo[] {
  const text = output.trim();
  if (!text) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const processes: ProcessInfo[] = [];
  for (const item of asList(parsed)) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const pid = Number(raw.pid);
    if (!Number.isInteger(pid) || pid < 0) continue;
    processes.push({
      pid,
      name: asText(raw.name) || `PID ${pid}`,
      path: asText(raw.path),
    });
  }
  return processes;
}

/** Parse the kill result JSON: {name, gone}. */
export function parseKillJson(output: string): KillOutcome {
  try {
    const parsed: unknown = JSON.parse(output.trim());
    if (parsed && typeof parsed === "object") {
      const raw = parsed as Record<string, unknown>;
      return {
        name: asText(raw.name),
        gone: raw.gone === true,
      };
    }
  } catch {
    // Fall through to the default verdict.
  }
  return { name: "", gone: false };
}

/** PowerShell that prints selected adapters and their addresses as JSON. */
export function buildAdapterScript(): string {
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "$adapters = @(Get-CimInstance -ClassName Win32_NetworkAdapter -ErrorAction SilentlyContinue | Select-Object Index, NetConnectionID, MACAddress)",
    "$configs = @(Get-CimInstance -ClassName Win32_NetworkAdapterConfiguration -Filter 'IPEnabled = TRUE' -ErrorAction SilentlyContinue)",
    "$rows = foreach ($c in $configs) {",
    "  $a = $adapters | Where-Object { $_.Index -eq $c.Index } | Select-Object -First 1",
    "  $name = $c.Description",
    "  if ($a -and $a.NetConnectionID) { $name = $a.NetConnectionID }",
    "  $mac = $c.MACAddress",
    "  if (-not $mac -and $a) { $mac = $a.MACAddress }",
    "  [pscustomobject]@{ name = $name; description = $c.Description; mac = $mac; addresses = @($c.IPAddress); gateways = @($c.DefaultIPGateway) }",
    "}",
    "@($rows) | ConvertTo-Json -Depth 4 -Compress",
  ].join("\n");
}

/** PowerShell that prints pids with their process name and path. */
export function buildProcessQueryScript(pids: number[]): string {
  const list = pids
    .filter((pid) => Number.isInteger(pid) && pid >= 0)
    .slice(0, 500)
    .join(",");
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$pids = @(${list})`,
    "if ($pids.Count -eq 0) { exit 0 }",
    "@(Get-Process -Id $pids -ErrorAction SilentlyContinue | ForEach-Object {",
    "  $path = ''",
    "  try { $path = $_.Path } catch { $path = '' }",
    "  [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; path = $path }",
    "}) | ConvertTo-Json -Depth 3 -Compress",
  ].join("\n");
}

/** PowerShell that stops one PID and reports whether it is really gone. */
export function buildKillScript(pid: number): string {
  const value = Math.max(0, Math.floor(pid));
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$target = ${value}`,
    "$process = Get-Process -Id $target -ErrorAction SilentlyContinue",
    "$name = ''",
    "if ($process) { $name = $process.ProcessName }",
    "if ($process) { Stop-Process -Id $target -Force -ErrorAction SilentlyContinue }",
    "Start-Sleep -Milliseconds 150",
    "$still = Get-Process -Id $target -ErrorAction SilentlyContinue",
    "[pscustomobject]@{ name = $name; gone = (-not $still) } | ConvertTo-Json -Compress",
  ].join("\n");
}
