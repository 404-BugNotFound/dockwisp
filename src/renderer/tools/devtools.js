"use strict";

let jsonMode = "format";
let lastJsonOutput = "";

function setTab(tab) {
  const json = tab === "json";
  $("tabRegex").setAttribute("aria-pressed", json ? "false" : "true");
  $("tabJson").setAttribute("aria-pressed", json ? "true" : "false");
  $("regexView").hidden = json;
  $("jsonView").hidden = !json;
  (json ? $("jsonInput") : $("pattern")).focus();
}

/* ------------------------------ 正则 ------------------------------ */

let regexToken = 0;

function renderHighlight(text, matches) {
  let html = "";
  let pos = 0;
  matches.forEach((match, index) => {
    if (match.end <= pos || match.index < pos) return;
    html += escapeHtml(text.slice(pos, match.index));
    html += `<mark${index % 2 ? ' class="alt"' : ""}>${escapeHtml(text.slice(match.index, match.end)) || "&#8203;"}</mark>`;
    pos = match.end;
  });
  html += escapeHtml(text.slice(pos));
  // Trailing newline needs a character so the mirror keeps the last empty line.
  $("highlight").innerHTML = html + "\u200b";
}

function renderMatches(matches, truncated) {
  const list = $("matchList");
  list.textContent = "";
  if (matches.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "没有匹配";
    list.appendChild(empty);
    return;
  }
  matches.slice(0, 300).forEach((match, index) => {
    const item = document.createElement("div");
    item.className = "match";
    const head = document.createElement("div");
    head.className = "match-head";
    head.innerHTML = `<span>#${index + 1}</span><span>${match.index}–${match.end}</span>`;
    const body = document.createElement("div");
    body.className = "match-text";
    body.textContent = match.text || "(空匹配)";
    item.append(head, body);
    const named = Object.entries(match.named || {});
    match.groups.forEach((group, groupIndex) => {
      const row = document.createElement("div");
      row.className = "group";
      const label = document.createElement("b");
      label.textContent = `$${groupIndex + 1}`;
      const value = document.createElement("span");
      value.textContent = group === null ? "(未参与)" : group;
      row.append(label, value);
      item.appendChild(row);
    });
    for (const [name, value] of named) {
      const row = document.createElement("div");
      row.className = "group";
      const label = document.createElement("b");
      label.textContent = `<${name}>`;
      const span = document.createElement("span");
      span.textContent = value === null ? "(未参与)" : value;
      row.append(label, span);
      item.appendChild(row);
    }
    list.appendChild(item);
  });
  if (truncated || matches.length > 300) {
    const more = document.createElement("div");
    more.className = "empty";
    more.textContent = truncated ? "匹配过多，只显示前面部分" : `另有 ${matches.length - 300} 处未列出`;
    list.appendChild(more);
  }
}

async function runRegex() {
  const token = ++regexToken;
  const pattern = $("pattern").value;
  const text = $("subject").value;
  const useReplace = $("useReplace").checked;
  const result = await tool.invoke("regex", {
    pattern,
    flags: $("flags").value.trim(),
    text,
    replacement: useReplace ? $("replacement").value : null,
  });
  if (token !== regexToken) return;
  $("regexError").hidden = result.ok;
  $("regexError").textContent = result.ok ? "" : result.error;
  const matches = result.ok ? result.matches : [];
  renderHighlight(text, matches);
  renderMatches(matches, result.truncated);
  $("matchCount").textContent = pattern && result.ok ? `${matches.length}${result.truncated ? "+" : ""} 处匹配` : "";
  $("replaceCard").hidden = !useReplace;
  $("replaced").value = result.ok && typeof result.replaced === "string" ? result.replaced : "";
}
const runRegexSoon = debounce(runRegex, 120);

for (const id of ["pattern", "flags", "subject", "replacement"]) $(id).addEventListener("input", runRegexSoon);
$("useReplace").addEventListener("change", () => {
  $("replacement").disabled = !$("useReplace").checked;
  void runRegex();
});
$("subject").addEventListener("scroll", () => {
  $("highlight").scrollTop = $("subject").scrollTop;
});
$("copyReplaced").addEventListener("click", () => copyText($("replaced").value));

/* ------------------------------ JSON ------------------------------ */

let jsonToken = 0;

async function runJson() {
  const token = ++jsonToken;
  const text = $("jsonInput").value;
  if (!text.trim()) {
    $("jsonError").hidden = true;
    $("jsonOutput").value = "";
    lastJsonOutput = "";
    $("status").textContent = "";
    return;
  }
  const result = await tool.invoke("json", {
    text,
    mode: jsonMode,
    indent: $("indent").value,
    sortKeys: $("sortKeys").checked,
  });
  if (token !== jsonToken) return;
  if (result.ok) {
    $("jsonError").hidden = true;
    $("jsonOutput").value = result.output;
    lastJsonOutput = result.output;
    $("status").textContent = `有效 JSON · ${result.output.length} 字符`;
  } else {
    const error = result.error;
    $("jsonError").hidden = false;
    $("jsonError").textContent = `第 ${error.line} 行第 ${error.column} 列：${error.message}`;
    lastJsonOutput = "";
    $("status").textContent = "JSON 无效";
  }
}
const runJsonSoon = debounce(runJson, 200);

function setJsonMode(mode) {
  jsonMode = mode;
  $("modeFormat").setAttribute("aria-pressed", mode === "format" ? "true" : "false");
  $("modeMinify").setAttribute("aria-pressed", mode === "minify" ? "true" : "false");
  $("indent").disabled = mode === "minify";
  void runJson();
}

$("jsonInput").addEventListener("input", runJsonSoon);
$("indent").addEventListener("change", runJson);
$("sortKeys").addEventListener("change", runJson);
$("modeFormat").addEventListener("click", () => setJsonMode("format"));
$("modeMinify").addEventListener("click", () => setJsonMode("minify"));
$("jsonCopy").addEventListener("click", () => {
  if (lastJsonOutput) void copyText(lastJsonOutput);
});
$("jsonReplace").addEventListener("click", () => {
  if (!lastJsonOutput) return;
  $("jsonInput").value = lastJsonOutput;
  void runJson();
});
$("jsonClear").addEventListener("click", () => {
  $("jsonInput").value = "";
  void runJson();
});
$("jsonPaste").addEventListener("click", async () => {
  $("jsonInput").value = await tool.invoke("readClipboard");
  void runJson();
});

$("tabRegex").addEventListener("click", () => setTab("regex"));
$("tabJson").addEventListener("click", () => setTab("json"));

tool.onState((state) => {
  applyTheme(state.theme);
  const tab = state.tab === "json" ? "json" : "regex";
  setTab(tab);
  if (typeof state.text === "string" && state.text) {
    if (tab === "json") {
      $("jsonInput").value = state.text;
      void runJson();
    } else {
      $("subject").value = state.text;
      void runRegex();
    }
  }
});

renderMatches([], false);
