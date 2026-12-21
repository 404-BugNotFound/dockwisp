import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAdapterScript,
  buildIpRows,
  buildKillScript,
  buildProcessQueryScript,
  classifyAddress,
  describePortGroup,
  groupPortEntries,
  isIpAddress,
  killBlockReason,
  killConfirmStep,
  KILL_CONFIRM_WINDOW_MS,
  parseAdapterJson,
  parseIpQuery,
  parseKillJson,
  parseNetstatOutput,
  parsePortQuery,
  parseProcessJson,
  parsePublicIpJson,
  selectPortEntries,
} from "../src/core/net-tools";

/** Real-shaped `netstat -ano` output (Chinese Windows keeps the same columns). */
const NETSTAT = `
活动连接

  协议  本地地址          外部地址        状态           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1832
  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       9572
  TCP    127.0.0.1:8080         127.0.0.1:51234        ESTABLISHED     9572
  TCP    [::]:8080              [::]:0                 LISTENING       9572
  TCP    127.0.0.1:49777        127.0.0.1:8080         ESTABLISHED     6040
  UDP    0.0.0.0:53             *:*                                    9572
  UDP    0.0.0.0:8080           *:*                                    22628

活动连接

  协议  本地地址          外部地址        状态           PID
  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4
`;

test("parseNetstatOutput reads TCP and UDP rows", () => {
  const entries = parseNetstatOutput(NETSTAT);
  assert.equal(entries.length, 8, "表头与空行被忽略");
  const first = entries[0];
  assert.deepEqual(first, {
    protocol: "TCP",
    localAddress: "0.0.0.0",
    localPort: 135,
    remoteAddress: "0.0.0.0",
    remotePort: 0,
    state: "LISTENING",
    pid: 1832,
  });
  const udp = entries.find((entry) => entry.protocol === "UDP")!;
  assert.equal(udp.localPort, 53);
  assert.equal(udp.remotePort, null, "UDP 的 *:* 没有远端端口");
  assert.equal(udp.state, "");
  const ipv6 = entries.find((entry) => entry.localAddress === "[::]");
  assert.ok(ipv6, "IPv6 地址保留方括号");
  assert.equal(ipv6!.localPort, 8080);
});

test("parseNetstatOutput tolerates garbage and empty input", () => {
  assert.deepEqual(parseNetstatOutput(""), []);
  assert.deepEqual(parseNetstatOutput("协议 本地地址 外部地址 状态 PID"), []);
  assert.deepEqual(parseNetstatOutput("  TCP    not-an-endpoint   0.0.0.0:0   LISTENING   12"), []);
  // No numeric PID column.
  assert.deepEqual(parseNetstatOutput("  TCP    0.0.0.0:1  0.0.0.0:0  LISTENING  abc"), []);
});

test("parsePortQuery recognises 端口 / port and rejects out-of-range", () => {
  assert.deepEqual(parsePortQuery("端口 8080"), { port: 8080, error: "" });
  assert.deepEqual(parsePortQuery("port 443"), { port: 443, error: "" });
  assert.deepEqual(parsePortQuery("  PORT   3000 "), { port: 3000, error: "" });
  assert.deepEqual(parsePortQuery("端口"), { port: null, error: "" }, "只输入前缀相当于打开模式");
  assert.match(parsePortQuery("port 70000")!.error, /65535/);
  assert.equal(parsePortQuery("port 0")!.error !== "", true);
  assert.equal(parsePortQuery("端口占用"), null, "普通搜索不进入端口模式");
  assert.equal(parsePortQuery("chrome"), null);
});

test("selectPortEntries keeps one port and sorts listeners first", () => {
  const entries = parseNetstatOutput(NETSTAT);
  const hits = selectPortEntries(entries, 8080);
  assert.equal(hits.length, 4);
  assert.deepEqual(
    hits.map((entry) => `${entry.protocol}:${entry.state}:${entry.localAddress}`),
    [
      "TCP:LISTENING:0.0.0.0",
      "TCP:LISTENING:[::]",
      "UDP::0.0.0.0",
      "TCP:ESTABLISHED:127.0.0.1",
    ],
  );
  assert.deepEqual(selectPortEntries(entries, 65535), []);
});

test("groupPortEntries merges IPv4/IPv6 rows per process", () => {
  const entries = selectPortEntries(parseNetstatOutput(NETSTAT), 8080);
  const names = new Map([
    [9572, "node"],
    [22628, "svchost"],
    [6040, "chrome"],
  ]);
  const groups = groupPortEntries(entries, (pid) => names.get(pid));
  const node = groups.find((group) => group.pid === 9572 && group.state === "LISTENING")!;
  assert.equal(node.process, "node");
  assert.equal(node.protocol, "TCP");
  assert.deepEqual(node.addresses.sort(), ["0.0.0.0:8080", "[::]:8080"]);
  // TCP listener, UDP listener, then the established TCP row (the 6040 row has
  // 8080 only as its remote port, so it is not listed).
  assert.deepEqual(
    groups.map((group) => `${group.protocol}:${group.state}:${group.pid}`),
    ["TCP:LISTENING:9572", "UDP::22628", "TCP:ESTABLISHED:9572"],
  );
  // An unresolvable PID keeps a readable placeholder.
  const unknown = groupPortEntries([entries[0]], () => undefined);
  assert.equal(unknown[0].process, "PID 9572");
});

test("killBlockReason protects system and critical processes", () => {
  assert.match(killBlockReason(4, "System"), /系统进程/);
  assert.match(killBlockReason(0, "System Idle Process"), /系统进程/);
  assert.match(killBlockReason(1234, "csrss"), /系统关键进程/);
  assert.match(killBlockReason(1234, "LSASS.EXE"), /系统关键进程/);
  assert.equal(killBlockReason(9572, "node"), "");
  assert.equal(killBlockReason(999, "PID 999"), "");
});

test("describePortGroup builds a title, subtitle and admin hint", () => {
  const [group] = groupPortEntries(selectPortEntries(parseNetstatOutput(NETSTAT), 8080), () => "node");
  const row = describePortGroup(group, 8080);
  assert.equal(row.title, "node · PID 9572");
  assert.match(row.subtitle, /TCP/);
  assert.match(row.subtitle, /PORT|端口 8080/);
  assert.match(row.subtitle, /回车结束进程/);
  assert.equal(row.blocked, "");
  assert.equal(row.needsAdmin, false);

  const system = describePortGroup(
    { protocol: "TCP", pid: 4, process: "System", state: "LISTENING", addresses: ["0.0.0.0:445"] },
    445,
  );
  assert.match(system.blocked, /系统进程/);
  assert.match(system.subtitle, /系统进程/);

  const unreadable = describePortGroup(
    { protocol: "TCP", pid: 999, process: "PID 999", state: "LISTENING", addresses: ["0.0.0.0:1"] },
    1,
  );
  assert.equal(unreadable.needsAdmin, true);
  assert.match(unreadable.subtitle, /管理员/);
});

test("classifyAddress labels IPv4/IPv6 kinds", () => {
  assert.deepEqual(classifyAddress("192.168.1.8"), { address: "192.168.1.8", family: 4, kind: "global" });
  assert.equal(classifyAddress("127.0.0.1")!.kind, "loopback");
  assert.equal(classifyAddress("169.254.10.2")!.kind, "link-local");
  assert.equal(classifyAddress("fe80::1%12")!.kind, "link-local");
  assert.equal(classifyAddress("fe80::1%12")!.address, "fe80::1");
  assert.equal(classifyAddress("::1")!.kind, "loopback");
  assert.equal(classifyAddress("2408:8207:1234::1")!.family, 6);
  assert.equal(classifyAddress("999.1.1.1"), null);
  assert.equal(classifyAddress("abc"), null);
  assert.equal(classifyAddress(""), null);
});

test("parseAdapterJson keeps adapters with addresses", () => {
  const output = JSON.stringify([
    {
      name: "以太网",
      description: "Realtek PCIe GbE Family Controller",
      mac: "aa-bb-cc-dd-ee-ff",
      addresses: ["192.168.1.8", "fe80::1234"],
      gateways: ["192.168.1.1"],
    },
    { name: "无地址", description: "x", mac: "", addresses: [], gateways: [] },
    {
      name: "WLAN",
      description: "Intel Wi-Fi",
      mac: "",
      addresses: "10.0.0.5",
      gateways: null,
    },
  ]);
  const adapters = parseAdapterJson(output);
  assert.equal(adapters.length, 2, "没有地址的网卡被丢弃");
  assert.equal(adapters[0].name, "以太网");
  assert.equal(adapters[0].mac, "AA-BB-CC-DD-EE-FF");
  assert.deepEqual(adapters[0].gateways, ["192.168.1.1"]);
  // IPv4 sorts before IPv6.
  assert.deepEqual(adapters[0].addresses.map((item) => item.address), ["192.168.1.8", "fe80::1234"]);
  assert.deepEqual(adapters[1].addresses.map((item) => item.address), ["10.0.0.5"], "单个地址也能解析");
  assert.deepEqual(parseAdapterJson(""), []);
  assert.deepEqual(parseAdapterJson("not json"), []);
  assert.deepEqual(parseAdapterJson("{}"), []);
});

test("buildIpRows skips loopback and keeps MAC on every row", () => {
  const adapters = parseAdapterJson(
    JSON.stringify([
      { name: "以太网", description: "", mac: "aa-bb-cc-dd-ee-ff", addresses: ["192.168.1.8", "127.0.0.1", "fe80::1"], gateways: [] },
      { name: "WLAN", description: "", mac: "11-22-33-44-55-66", addresses: ["10.0.0.5"], gateways: [] },
    ]),
  );
  const rows = buildIpRows(adapters);
  assert.deepEqual(rows.map((row) => row.title), ["192.168.1.8", "fe80::1", "10.0.0.5"]);
  assert.equal(rows[0].copy, "192.168.1.8");
  assert.match(rows[0].subtitle, /以太网 · IPv4 · MAC AA-BB-CC-DD-EE-FF/);
  assert.match(rows[1].subtitle, /链路本地/);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, "id 唯一");
});

test("parseIpQuery separates local info from the public lookup", () => {
  assert.equal(parseIpQuery("ip"), "local");
  assert.equal(parseIpQuery("IP 地址"), "local");
  assert.equal(parseIpQuery("内网ip"), "local");
  assert.equal(parseIpQuery("本机地址"), "local");
  assert.equal(parseIpQuery("网卡"), "local");
  assert.equal(parseIpQuery("ipconfig"), "local");
  assert.equal(parseIpQuery("外网ip"), "public");
  assert.equal(parseIpQuery("公网 IP"), "public");
  assert.equal(parseIpQuery("my ip"), "public");
  assert.equal(parseIpQuery("iphone"), null);
  assert.equal(parseIpQuery(""), null);
});

test("public IP validation and JSON parsing", () => {
  assert.ok(isIpAddress("1.2.3.4"));
  assert.ok(isIpAddress("2408:8207:1234:5678::1"));
  assert.equal(isIpAddress("999.2.3.4"), false);
  assert.equal(isIpAddress(""), false);
  assert.equal(parsePublicIpJson('{"ip":"203.0.113.9"}'), "203.0.113.9");
  assert.equal(parsePublicIpJson('{"ip":"nope"}'), null);
  assert.equal(parsePublicIpJson("<html>"), null);
});

test("process and kill JSON parsing", () => {
  const single = parseProcessJson('{"pid":9572,"name":"node","path":"C:\\\\node.exe"}');
  assert.deepEqual(single, [{ pid: 9572, name: "node", path: "C:\\node.exe" }]);
  const list = parseProcessJson(
    JSON.stringify([
      { pid: 4, name: "System", path: "" },
      { pid: "bad", name: "x" },
      { pid: 12, name: "" },
    ]),
  );
  assert.equal(list.length, 2);
  assert.equal(list[1].name, "PID 12");
  assert.deepEqual(parseProcessJson(""), []);
  assert.deepEqual(parseKillJson('{"name":"node","gone":true}'), { name: "node", gone: true });
  assert.deepEqual(parseKillJson("garbage"), { name: "", gone: false });
});

test("killConfirmStep needs a second Enter on the same row", () => {
  const request = { key: "port:8080:TCP:9572:LISTENING", pid: 9572, process: "node" };
  const first = killConfirmStep(null, request, 1_000);
  assert.equal(first.step, "armed");
  // Same row, in time: kill.
  const second = killConfirmStep({ key: request.key, at: 1_000 }, request, 3_000);
  assert.equal(second.step, "kill");
  // Different row: re-arm instead of killing something else.
  const other = killConfirmStep(
    { key: request.key, at: 1_000 },
    { ...request, key: "port:8080:UDP:22628:" },
    1_500,
  );
  assert.equal(other.step, "armed");
  assert.equal(other.step === "armed" ? other.ticket.key : "", "port:8080:UDP:22628:");
  // Expired confirmation re-arms.
  const expired = killConfirmStep(
    { key: request.key, at: 1_000 },
    request,
    1_000 + KILL_CONFIRM_WINDOW_MS + 1,
  );
  assert.equal(expired.step, "armed");
  // System processes are refused before any confirmation.
  assert.deepEqual(killConfirmStep(null, { key: "k", pid: 4, process: "System" }, 0), {
    step: "blocked",
    reason: "系统进程，不能结束",
  });
  assert.match(
    killConfirmStep(null, { key: "k", pid: 700, process: "csrss" }, 0).step === "blocked"
      ? "blocked"
      : "",
    /blocked/,
  );
});

test("PowerShell scripts quote pids and ask for UTF-8 JSON", () => {  const query = buildProcessQueryScript([4, 9572]);
  assert.match(query, /Get-Process -Id \$pids/);
  assert.match(query, /@\(4,9572\)/);
  assert.match(query, /OutputEncoding/);
  assert.equal(buildProcessQueryScript([]).includes("@()"), true, "空列表直接退出");
  const kill = buildKillScript(9572);
  assert.match(kill, /\$target = 9572/);
  assert.match(kill, /Stop-Process -Id \$target -Force/);
  assert.match(kill, /gone/);
  const adapters = buildAdapterScript();
  assert.match(adapters, /Win32_NetworkAdapterConfiguration/);
  assert.match(adapters, /MACAddress/);
  assert.match(adapters, /ConvertTo-Json/);
});
