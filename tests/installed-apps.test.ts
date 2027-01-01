import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  candidateDirectories,
  cleanDisplayIconPath,
  cleanInstalledAppName,
  displayIconExecutable,
  extractCommandExecutable,
  filterNewInstalledApps,
  isDiscoverableUninstallEntry,
  isExcludedAppPath,
  isExcludedExecutableName,
  isNoiseInstalledName,
  parseUninstallEntries,
  pickMainExecutable,
  type ExecutableCandidate,
  type UninstallEntry,
} from "../src/core/installed-apps";
import {
  loadCachedInstalledApps,
  parseVersionInfo,
  resolveInstalledAppsFromEntries,
} from "../src/main/installed-apps";
import { buildSearchForms } from "../src/core/matcher";

const testEnv: Record<string, string | undefined> = {
  SystemRoot: "C:\\Windows",
  ProgramData: "C:\\ProgramData",
  LOCALAPPDATA: "C:\\Users\\Test\\AppData\\Local",
  ProgramFiles: "C:\\Program Files",
  "ProgramFiles(x86)": "C:\\Program Files (x86)",
};

function candidate(
  filePath: string,
  options: Partial<ExecutableCandidate> = {},
): ExecutableCandidate {
  return {
    path: filePath,
    directory: path.win32.dirname(filePath),
    fileName: path.win32.basename(filePath),
    subsystem: 2,
    ...options,
  };
}

test("parseUninstallEntries normalises array, single-object and empty output", () => {
  const rows = parseUninstallEntries(
    JSON.stringify([
      {
        Name: "MSI Afterburner 4.6.5",
        Key: "Afterburner",
        Version: "4.6.5",
        DisplayIcon: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
        UninstallString: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
      },
      { Name: "", Key: "drop" },
    ]),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, "MSI Afterburner 4.6.5");
  assert.equal(rows[0].key, "Afterburner");
  assert.equal(rows[0].version, "4.6.5");

  const single = parseUninstallEntries(
    JSON.stringify({ DisplayName: "Solo", SystemComponent: 1, ParentKeyName: "Base" }),
  );
  assert.equal(single.length, 1);
  assert.equal(single[0].name, "Solo");
  assert.equal(single[0].systemComponent, true);
  assert.equal(single[0].parentKeyName, "Base");

  assert.deepEqual(parseUninstallEntries(""), []);
  assert.deepEqual(parseUninstallEntries("null"), []);
  assert.deepEqual(parseUninstallEntries("not json"), []);
});

test("discoverable filtering drops components, updates, drivers and Steam games", () => {
  assert.equal(isDiscoverableUninstallEntry({ name: "MSI Afterburner 4.6.5" }), true);
  assert.equal(isDiscoverableUninstallEntry({ name: "RivaTuner Statistics Server 7.3.4" }), true);

  for (const name of [
    "Microsoft Visual C++ 2013 Redistributable (x64) - 12.0.30501",
    "NVIDIA 图形驱动程序 621.47",
    "NVIDIA CUDA Development 11.8",
    "Realtek Ethernet Controller Driver",
    "Microsoft Update Health Tools",
    "Windows Software Development Kit - Windows 10.0.22621.3233",
    "Microsoft System CLR Types for SQL Server 2019",
    "Steam App 578080",
  ]) {
    assert.equal(isNoiseInstalledName(name) || /^steam app /i.test(name), true, name);
  }

  assert.equal(isDiscoverableUninstallEntry({ name: "Steam App 578080" }), false);
  assert.equal(
    isDiscoverableUninstallEntry({
      name: "PUBG: BATTLEGROUNDS",
      uninstallString: '"C:\\Steam\\steam.exe" steam://uninstall/578080',
    }),
    false,
  );
  assert.equal(
    isDiscoverableUninstallEntry({ name: "Hidden Component", systemComponent: true }),
    false,
  );
  assert.equal(
    isDiscoverableUninstallEntry({ name: "Office Update", parentKeyName: "Base" }),
    false,
  );
  assert.equal(
    isDiscoverableUninstallEntry({ name: "Security Patch", releaseType: "Security Update" }),
    false,
  );
});

test("cleanInstalledAppName strips trailing version and architecture suffixes", () => {
  assert.equal(cleanInstalledAppName("MSI Afterburner 4.6.5"), "MSI Afterburner");
  assert.equal(cleanInstalledAppName("LocalSend 版本 1.17.0"), "LocalSend");
  assert.equal(cleanInstalledAppName("Typora version 0.9.95"), "Typora");
  assert.equal(cleanInstalledAppName("7-Zip 23.01 (x64)"), "7-Zip");
  assert.equal(cleanInstalledAppName("Everything 1.4.1.1032 (x64)"), "Everything");
  assert.equal(cleanInstalledAppName("微信开发者工具 1.06.2405020"), "微信开发者工具");
  assert.equal(cleanInstalledAppName("Reqable version 3.0.26 (64-bit)"), "Reqable");
  assert.equal(cleanInstalledAppName("PotPlayer-64 bit"), "PotPlayer-64 bit");
  assert.equal(cleanInstalledAppName("Xshell 7"), "Xshell 7");
  assert.equal(cleanInstalledAppName("Microsoft Edge"), "Microsoft Edge");
});

test("registry path helpers handle quotes, icon indexes, env vars and system hosts", () => {
  assert.equal(
    cleanDisplayIconPath(
      '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
      testEnv,
    ),
    "C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe",
  );
  assert.equal(
    cleanDisplayIconPath("C:\\Program Files\\Foo\\foo.exe,0", testEnv),
    "C:\\Program Files\\Foo\\foo.exe",
  );
  assert.equal(
    cleanDisplayIconPath("%ProgramFiles%\\Foo\\foo.exe", testEnv),
    "C:\\Program Files\\Foo\\foo.exe",
  );
  assert.equal(cleanDisplayIconPath("logo.ico", testEnv), undefined);

  assert.equal(
    extractCommandExecutable(
      '"C:\\Program Files\\Dockwisp\\Uninstall Dockwisp.exe" /allusers',
      testEnv,
    ),
    "C:\\Program Files\\Dockwisp\\Uninstall Dockwisp.exe",
  );
  assert.equal(
    extractCommandExecutable("C:\\Program Files\\Foo\\unins000.exe /SILENT", testEnv),
    "C:\\Program Files\\Foo\\unins000.exe",
  );
  assert.equal(
    extractCommandExecutable('MsiExec.exe /X{000420DE-0A08-46D7-A941-E6120CB6D9CA}', testEnv),
    undefined,
  );
});

test("exclusion rules reject Windows/installer caches and uninstaller executables", () => {
  for (const excluded of [
    "C:\\Windows\\Installer\\{2C5F58B0}\\ARPPRODUCTICON.exe",
    "C:\\Windows\\System32\\cmd.exe",
    "C:\\ProgramData\\Package Cache\\{050d4fc8}\\vcredist_x64.exe",
    "C:\\Program Files\\Common Files\\Microsoft Shared\\ClickToRun\\OfficeClickToRun.exe",
    "C:\\Program Files (x86)\\InstallShield Installation Information\\{guid}\\setup.exe",
    "C:\\Program Files\\NVIDIA Corporation\\Installer2\\InstallerCore\\NVI2.dll",
  ]) {
    assert.equal(isExcludedAppPath(excluded, testEnv), true, excluded);
  }
  assert.equal(
    isExcludedAppPath("C:\\Program Files (x86)\\MSI Afterburner\\MSIAfterburner.exe", testEnv),
    false,
  );

  for (const name of [
    "Uninstall.exe",
    "unins000.exe",
    "TIMUninst.exe",
    "Uninstall Dockwisp.exe",
    "卸载微信开发者工具.exe",
    "RTSSSetup.exe",
    "setup.exe",
    "vcredist_x64.exe",
    "UpdateChecker.exe",
    "CrashReporter.exe",
    "foo_helper.exe",
  ]) {
    assert.equal(isExcludedExecutableName(name), true, name);
  }
  for (const name of ["MSIAfterburner.exe", "7zFM.exe", "Weixin.exe", "pycharm64.exe"]) {
    assert.equal(isExcludedExecutableName(name), false, name);
  }
});

test("candidateDirectories derives install, icon and uninstaller folders", () => {
  const msi: UninstallEntry = {
    name: "MSI Afterburner 4.6.5",
    displayIcon: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
    uninstallString: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
  };
  assert.deepEqual(candidateDirectories(msi, testEnv), [
    "C:\\Program Files (x86)\\MSI Afterburner",
  ]);
  assert.equal(displayIconExecutable(msi, testEnv), undefined);

  const clash: UninstallEntry = {
    name: "Clash Verge",
    installLocation: '"C:\\Program Files\\Clash Verge"',
    displayIcon: '"C:\\Program Files\\Clash Verge\\clash-verge.exe"',
    uninstallString: '"C:\\Program Files\\Clash Verge\\uninstall.exe"',
  };
  assert.deepEqual(candidateDirectories(clash, testEnv), ["C:\\Program Files\\Clash Verge"]);
  assert.equal(displayIconExecutable(clash, testEnv), "C:\\Program Files\\Clash Verge\\clash-verge.exe");
});

test("pickMainExecutable chooses MSIAfterburner over its uninstaller from the folder", () => {
  const entry: UninstallEntry = {
    name: "MSI Afterburner 4.6.5",
    displayIcon: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
    uninstallString: '"C:\\Program Files (x86)\\MSI Afterburner\\uninstall.exe"',
  };
  const candidates = [
    candidate("C:\\Program Files (x86)\\MSI Afterburner\\Uninstall.exe", { size: 200_000 }),
    candidate("C:\\Program Files (x86)\\MSI Afterburner\\MSIAfterburner.exe", { size: 6_000_000 }),
  ];
  assert.equal(
    pickMainExecutable(entry, candidates, { env: testEnv }),
    "C:\\Program Files (x86)\\MSI Afterburner\\MSIAfterburner.exe",
  );
});

test("pickMainExecutable prefers DisplayIcon executable and drops console programs", () => {
  const chrome: UninstallEntry = {
    name: "Google Chrome 159.0.8154.113",
    displayIcon: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",0',
  };
  const chromeCandidates = [
    candidate("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", { size: 3_000_000 }),
    candidate("C:\\Program Files\\Google\\Chrome\\Application\\chrome_proxy.exe", { size: 800_000 }),
  ];
  assert.equal(
    pickMainExecutable(chrome, chromeCandidates, {
      iconExecutable: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      env: testEnv,
    }),
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  );

  const bun: UninstallEntry = {
    name: "Bun",
    displayIcon: "C:\\Users\\Pan\\.bun\\bin\\bun.exe",
  };
  assert.equal(
    pickMainExecutable(
      bun,
      [candidate("C:\\Users\\Pan\\.bun\\bin\\bun.exe", { subsystem: 3 })],
      { env: testEnv },
    ),
    null,
  );
});

test("pickMainExecutable uses version resources and single-GUI fallback for ambiguous directories", () => {
  const rtss: UninstallEntry = {
    name: "RivaTuner Statistics Server 7.3.4",
    displayIcon: '"C:\\Program Files (x86)\\RivaTuner Statistics Server\\uninstall.exe"',
  };
  const withoutVersion = [
    candidate("C:\\Program Files (x86)\\RivaTuner Statistics Server\\RTSS.exe"),
    candidate("C:\\Program Files (x86)\\RivaTuner Statistics Server\\RTSSHooksLoader64.exe"),
  ];
  assert.equal(
    pickMainExecutable(rtss, withoutVersion, { allowSingleFallback: true, env: testEnv }),
    null,
  );
  const withVersion = withoutVersion.map((item) =>
    item.fileName === "RTSS.exe"
      ? { ...item, productName: "RivaTuner Statistics Server" }
      : item,
  );
  assert.equal(
    pickMainExecutable(rtss, withVersion, { allowSingleFallback: true, env: testEnv }),
    "C:\\Program Files (x86)\\RivaTuner Statistics Server\\RTSS.exe",
  );

  const single: UninstallEntry = { name: "贝锐蒲公英" };
  const only = [candidate("C:\\Program Files\\Oray\\Client\\PgyVisitor.exe")];
  assert.equal(pickMainExecutable(single, only, { env: testEnv }), null);
  assert.equal(
    pickMainExecutable(single, only, { allowSingleFallback: true, env: testEnv }),
    "C:\\Program Files\\Oray\\Client\\PgyVisitor.exe",
  );
});

test("filterNewInstalledApps removes apps covered by name or target path", () => {
  const installed = [
    { name: "Google Chrome", path: "C:\\Chrome\\chrome.exe" },
    { name: "MSI Afterburner", path: "C:\\MSI\\MSIAfterburner.exe" },
    { name: "msi afterburner", path: "C:\\Other\\MSIAfterburner.exe" },
    { name: "Steam", path: "C:\\Steam\\steam.exe" },
    { name: "EA app", path: "C:\\EA\\EADesktop.exe" },
  ];
  const result = filterNewInstalledApps(
    installed,
    new Set(["google chrome"]),
    new Set(["c:\\steam\\steam.exe"]),
    new Set(["c:\\ea"]),
  );
  assert.deepEqual(result, [
    { name: "MSI Afterburner", path: "C:\\MSI\\MSIAfterburner.exe" },
  ]);
});

function peBuffer(subsystem: number): Buffer {
  const buffer = Buffer.alloc(256);
  buffer[0] = 0x4d;
  buffer[1] = 0x5a;
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.write("PE\0\0", 0x80, "ascii");
  buffer.writeUInt16LE(0x20b, 0x80 + 24);
  buffer.writeUInt16LE(subsystem, 0x80 + 24 + 68);
  return buffer;
}

test("resolveInstalledAppsFromEntries discovers shortcut-less apps from a fixture folder", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-installed-"));
  try {
    const msiDir = path.join(root, "MSI Afterburner");
    mkdirSync(path.join(msiDir, "Redist"), { recursive: true });
    writeFileSync(path.join(msiDir, "MSIAfterburner.exe"), peBuffer(2));
    writeFileSync(path.join(msiDir, "Uninstall.exe"), peBuffer(2));
    writeFileSync(path.join(msiDir, "Redist", "RTSSSetup.exe"), peBuffer(2));

    const rtssDir = path.join(root, "RivaTuner Statistics Server");
    mkdirSync(rtssDir, { recursive: true });
    writeFileSync(path.join(rtssDir, "RTSS.exe"), peBuffer(2));
    writeFileSync(path.join(rtssDir, "RTSSHooksLoader64.exe"), peBuffer(2));

    const cliDir = path.join(root, "CLI Tool");
    mkdirSync(cliDir, { recursive: true });
    writeFileSync(path.join(cliDir, "cli.exe"), peBuffer(3));

    const entries: UninstallEntry[] = [
      {
        name: "MSI Afterburner 4.6.5",
        key: "Afterburner",
        displayIcon: `"${path.join(msiDir, "Uninstall.exe")}"`,
        uninstallString: `"${path.join(msiDir, "Uninstall.exe")}"`,
      },
      {
        name: "RivaTuner Statistics Server 7.3.4",
        key: "RTSS",
        displayIcon: `"${path.join(rtssDir, "Uninstall.exe")}"`,
      },
      {
        name: "CLI Tool 1.2.3",
        installLocation: cliDir,
      },
      {
        name: "Microsoft Visual C++ 2013 Redistributable (x64) - 12.0.30501",
        installLocation: msiDir,
      },
      {
        name: "System Component",
        systemComponent: true,
        installLocation: msiDir,
      },
    ];
    const versionRequests: string[][] = [];
    const apps = await resolveInstalledAppsFromEntries(entries, {
      env: testEnv,
      readVersionInfo: async (paths) => {
        versionRequests.push(paths);
        const map = new Map();
        map.set(path.join(rtssDir, "RTSS.exe").toLowerCase(), {
          productName: "RivaTuner Statistics Server",
        });
        return map;
      },
    });
    assert.deepEqual(apps, [
      { name: "MSI Afterburner", path: path.join(msiDir, "MSIAfterburner.exe") },
      {
        name: "RivaTuner Statistics Server",
        path: path.join(rtssDir, "RTSS.exe"),
      },
    ]);
    // Only the ambiguous RTSS folder should need version resources.
    assert.equal(versionRequests.length, 1);
    assert.deepEqual(
      versionRequests[0].map((item) => path.basename(item)).sort(),
      ["RTSS.exe", "RTSSHooksLoader64.exe"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("version info parsing and cached installed-app loading tolerate odd input", () => {
  const parsed = parseVersionInfo(
    JSON.stringify({
      Path: "C:\\Program Files\\Foo\\Foo.exe",
      ProductName: "Foo App",
      FileDescription: "",
    }),
  );
  assert.deepEqual(parsed.get("c:\\program files\\foo\\foo.exe"), {
    productName: "Foo App",
  });
  assert.equal(parseVersionInfo("").size, 0);
  assert.equal(parseVersionInfo("not json").size, 0);

  const root = mkdtempSync(path.join(os.tmpdir(), "dockwisp-installed-cache-"));
  try {
    const cache = path.join(root, "installed-apps.json");
    writeFileSync(
      cache,
      JSON.stringify([
        { name: " MSI Afterburner ", path: " C:\\MSI\\MSIAfterburner.exe " },
        { name: "", path: "C:\\Bad\\bad.exe" },
        { name: "NoPath" },
        null,
      ]),
    );
    assert.deepEqual(loadCachedInstalledApps(cache), [
      { name: "MSI Afterburner", path: "C:\\MSI\\MSIAfterburner.exe" },
    ]);
    assert.deepEqual(loadCachedInstalledApps(path.join(root, "missing.json")), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MSI Afterburner search forms match a lowercase msi query", () => {
  const forms = buildSearchForms("MSI Afterburner");
  assert.equal(forms.tokens.includes("msi"), true);
  assert.equal(forms.tokens.includes("afterburner"), true);
});
