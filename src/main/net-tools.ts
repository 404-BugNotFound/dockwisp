import { execFile } from "node:child_process";
import {
  buildAdapterScript,
  buildKillScript,
  buildProcessQueryScript,
  groupPortEntries,
  parseAdapterJson,
  parseKillJson,
  parseNetstatOutput,
  parseProcessJson,
  parsePublicIpJson,
  selectPortEntries,
  type NetworkAdapter,
  type PortGroup,
} from "../core/net-tools";

/**
 * Main-process side of the network commands: run netstat / PowerShell
 * asynchronously (never on the UI thread), resolve the PIDs that hold a port,
 * list adapters, end a process and look up the public IP on demand.
 */

const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];
const NETSTAT_TIMEOUT_MS = 15_000;
const POWERSHELL_TIMEOUT_MS = 25_000;
const PUBLIC_IP_ENDPOINT = "https://api.ipify.org?format=json";
const PUBLIC_IP_TIMEOUT_MS = 6_000;

function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  file: string,
  args: string[],
  timeout: number,
  encoding: BufferEncoding | "buffer",
): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        timeout,
        encoding: "buffer",
        maxBuffer: 32 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        const decode = (buffer: Buffer): string =>
          buffer.toString(encoding === "buffer" ? "latin1" : encoding);
        resolve({ code, stdout: decode(stdout ?? Buffer.alloc(0)), stderr: decode(stderr ?? Buffer.alloc(0)) });
      },
    );
  });
}

function runPowerShell(script: string, timeout = POWERSHELL_TIMEOUT_MS): Promise<RunResult> {
  return run(
    "powershell.exe",
    [...POWERSHELL_ARGS, "-EncodedCommand", encodePowerShell(script)],
    timeout,
    "utf8",
  );
}

export interface PortLookup {
  groups: PortGroup[];
  /** Empty unless the lookup itself failed (netstat unavailable). */
  error: string;
}

/** netstat takes a second or two; typed queries reuse its result briefly. */
const PORT_CACHE_MS = 1_500;
let portCache: { at: number; text: string } | null = null;
let portInFlight: Promise<{ text: string; error: string }> | null = null;

function readNetstat(): Promise<{ text: string; error: string }> {
  if (portCache && Date.now() - portCache.at < PORT_CACHE_MS) {
    return Promise.resolve({ text: portCache.text, error: "" });
  }
  if (portInFlight) return portInFlight;
  portInFlight = (async () => {
    const result = await run("netstat.exe", ["-ano"], NETSTAT_TIMEOUT_MS, "buffer");
    if (result.code !== 0) {
      return { text: "", error: result.stderr.trim() || "netstat 执行失败" };
    }
    portCache = { at: Date.now(), text: result.stdout };
    return { text: result.stdout, error: "" };
  })().finally(() => {
    portInFlight = null;
  });
  return portInFlight;
}

/** Forget the cached netstat rows, so a just-killed process disappears. */
export function invalidatePortCache(): void {
  portCache = null;
}

/**
 * Find the processes using `port`: netstat rows, grouped per process, with
 * names resolved in one Get-Process call. Nothing here blocks the caller.
 */
export async function lookupPort(port: number): Promise<PortLookup> {
  const netstat = await readNetstat();
  if (netstat.error) return { groups: [], error: netstat.error };
  const entries = selectPortEntries(parseNetstatOutput(netstat.text), port);
  if (entries.length === 0) return { groups: [], error: "" };
  const pids = [...new Set(entries.map((entry) => entry.pid))].slice(0, 64);
  const names = new Map<number, string>();
  const query = await runPowerShell(buildProcessQueryScript(pids)).catch(() => null);
  if (query && query.code === 0 && query.stdout.trim()) {
    for (const process of parseProcessJson(query.stdout)) {
      // Get-Process spells "chrome" without .exe; keep the familiar name.
      names.set(process.pid, process.name);
    }
  }
  return { groups: groupPortEntries(entries, (pid) => names.get(pid)), error: "" };
}

export interface KillResult {
  ok: boolean;
  message: string;
}

/** UAC was dismissed (ERROR_CANCELLED). */
const UAC_CANCELLED = 1223;

async function stopProcess(pid: number): Promise<{ name: string; gone: boolean }> {
  const result = await runPowerShell(buildKillScript(pid)).catch(() => null);
  if (!result || result.code !== 0) return { name: "", gone: false };
  return parseKillJson(result.stdout);
}

/**
 * End one process. A normal user process is stopped directly; a process that
 * survives (elevated or owned by another user) is retried through a UAC prompt
 * so the user gets an explicit choice instead of a silent failure.
 */
export async function killPortProcess(pid: number): Promise<KillResult> {
  const first = await stopProcess(pid);
  invalidatePortCache();
  if (first.gone) return { ok: true, message: `已结束 ${first.name || `PID ${pid}`}` };

  const script = buildKillScript(pid);
  const argList = [...POWERSHELL_ARGS, "-WindowStyle", "Hidden", "-EncodedCommand", encodePowerShell(script)]
    .map((arg) => `'${arg.replace(/'/g, "''")}'`)
    .join(",");
  const launcher =
    "$ErrorActionPreference='Stop';" +
    `try { $p = Start-Process -FilePath 'powershell.exe' -ArgumentList ${argList} -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode }` +
    ` catch { exit ${UAC_CANCELLED} }`;
  const elevated = await runPowerShell(launcher, 120_000).catch(() => null);
  if (!elevated) return { ok: false, message: "结束进程失败：无法启动管理员权限" };
  if (elevated.code === UAC_CANCELLED) {
    return { ok: false, message: "需要管理员权限才能结束该进程（已取消授权）" };
  }
  const second = await stopProcess(pid);
  invalidatePortCache();
  if (second.gone) return { ok: true, message: `已结束 ${second.name || `PID ${pid}`}` };
  const failed = parseKillJson(elevated.stdout);
  if (failed.gone) return { ok: true, message: `已结束 ${failed.name || `PID ${pid}`}` };
  return {
    ok: false,
    message: `无法结束 PID ${pid}（可能受系统保护或已在退出）`,
  };
}

export interface AdapterLookup {
  adapters: NetworkAdapter[];
  error: string;
}

/** Adapter info barely changes; reuse it briefly while the user types. */
const ADAPTER_CACHE_MS = 10_000;
let adapterCache: { at: number; value: AdapterLookup } | null = null;

/** List physical/virtual adapters that currently have an address. */
export async function lookupAdapters(): Promise<AdapterLookup> {
  if (adapterCache && Date.now() - adapterCache.at < ADAPTER_CACHE_MS) return adapterCache.value;
  const result = await runPowerShell(buildAdapterScript()).catch(() => null);
  const value: AdapterLookup = !result
    ? { adapters: [], error: "读取网卡信息失败" }
    : result.code !== 0
      ? { adapters: [], error: result.stderr.trim() || "读取网卡信息失败" }
      : (() => {
          const adapters = parseAdapterJson(result.stdout);
          return { adapters, error: adapters.length === 0 ? "没有找到已联网的网卡" : "" };
        })();
  adapterCache = { at: Date.now(), value };
  return value;
}

export interface PublicIpResult {
  ip: string;
  error: string;
}

/**
 * Ask api.ipify.org for the public address. Only called when the user picks
 * the "查询外网 IP" row, never as part of a normal search.
 */
export async function lookupPublicIp(): Promise<PublicIpResult> {
  try {
    const response = await fetch(PUBLIC_IP_ENDPOINT, {
      signal: AbortSignal.timeout(PUBLIC_IP_TIMEOUT_MS),
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { ip: "", error: `查询失败（HTTP ${response.status}）` };
    const ip = parsePublicIpJson(await response.text());
    return ip ? { ip, error: "" } : { ip: "", error: "返回内容不是有效 IP" };
  } catch (error) {
    return {
      ip: "",
      error: `查询外网 IP 失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
