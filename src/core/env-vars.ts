export type EnvScope = "user" | "system";

export interface EnvVariable {
  name: string;
  value: string;
  /** REG_EXPAND_SZ: the value may contain %OTHER% references. */
  expand: boolean;
}

const NAME_RE = /^[^=\s\u0000][^=\u0000]*$/;

export function envNameProblem(name: string): string {
  if (!name) return "变量名不能为空";
  if (!NAME_RE.test(name)) return "变量名不能包含 = 或以空白开头";
  if (name.length > 255) return "变量名过长";
  return "";
}

/** Variables whose value is a ;-separated list edited one entry per line. */
export function isListVariable(name: string): boolean {
  return /^(path|pathext|psmodulepath|include|lib|libpath|classpath)$/i.test(name);
}

export function splitPathList(value: string): string[] {
  return value
    .split(";")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function joinPathList(items: string[]): string {
  return items
    .map((item) => item.trim())
    .filter(Boolean)
    .join(";");
}

/** Removes repeated entries (case-insensitive, trailing \ ignored), keeping the first. */
export function dedupePathList(items: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const key = item.trim().replace(/[\\/]+$/, "").toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item.trim());
  }
  return result;
}

/**
 * Parse the JSON printed by ENV_READ_SCRIPT: [{name, value, kind}] (a single
 * object when there is one value). Only string kinds are kept.
 */
export function parseEnvJson(output: string): EnvVariable[] {
  const text = output.trim();
  if (!text) return [];
  const parsed: unknown = JSON.parse(text);
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const result: EnvVariable[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.name !== "string" || !raw.name) continue;
    if (raw.kind !== "String" && raw.kind !== "ExpandString") continue;
    result.push({ name: raw.name, value: typeof raw.value === "string" ? raw.value : "", expand: raw.kind === "ExpandString" });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: "base" }));
}

/** Single-quoted PowerShell literal (PowerShell also treats ‘ ’ ‚ ‛ as quotes). */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
}

export interface EnvChange {
  name: string;
  /** null deletes the variable. */
  value: string | null;
  expand?: boolean;
}

const KEYS: Record<EnvScope, string> = {
  user: "HKCU:\\Environment",
  system: "HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
};

/** PowerShell that prints one scope's variables as UTF-8 JSON, values unexpanded. */
export function buildEnvReadScript(scope: EnvScope): string {
  return [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `$k = Get-Item -LiteralPath ${psQuote(KEYS[scope])}`,
    "@($k.GetValueNames() | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{ name = $_; value = [string]$k.GetValue($_, '', 'DoNotExpandEnvironmentNames'); kind = $k.GetValueKind($_).ToString() } }) | ConvertTo-Json -Compress",
  ].join("; ");
}

/**
 * PowerShell that applies the changes to the registry and then broadcasts
 * WM_SETTINGCHANGE so newly started programs see them. Values are written
 * through Set-ItemProperty with an explicit type, so %VAR% references in
 * REG_EXPAND_SZ values stay unexpanded.
 */
export function buildEnvScript(scope: EnvScope, changes: EnvChange[]): string {
  const key = psQuote(KEYS[scope]);
  const lines = ["$ErrorActionPreference = 'Stop'"];
  for (const change of changes) {
    if (envNameProblem(change.name)) throw new Error(`无效的变量名：${change.name}`);
    const name = psQuote(change.name);
    if (change.value === null) {
      lines.push(`Remove-ItemProperty -LiteralPath ${key} -Name ${name} -ErrorAction SilentlyContinue`);
    } else {
      const type = change.expand ? "ExpandString" : "String";
      lines.push(
        `if ((Get-Item -LiteralPath ${key}).GetValueNames() -contains ${name}) { Remove-ItemProperty -LiteralPath ${key} -Name ${name} }`,
        `New-ItemProperty -LiteralPath ${key} -Name ${name} -PropertyType ${type} -Value ${psQuote(change.value)} | Out-Null`,
      );
    }
  }
  lines.push(
    "$sig = '[DllImport(\"user32.dll\", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);'",
    "$type = Add-Type -MemberDefinition $sig -Name DwEnvBroadcast -Namespace Dockwisp -PassThru",
    "$out = [UIntPtr]::Zero",
    "[void]$type::SendMessageTimeout([IntPtr]0xffff, 0x1A, [UIntPtr]::Zero, 'Environment', 2, 3000, [ref]$out)",
  );
  return lines.join("\r\n");
}
