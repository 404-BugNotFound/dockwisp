"use strict";

let qrDataUrl = "";
let generateToken = 0;

function setTab(tab) {
  const scan = tab === "scan";
  $("tabGen").setAttribute("aria-pressed", scan ? "false" : "true");
  $("tabScan").setAttribute("aria-pressed", scan ? "true" : "false");
  $("genView").hidden = scan;
  $("scanView").hidden = !scan;
}

async function generate() {
  const text = $("genText").value;
  const token = ++generateToken;
  $("genCount").textContent = text ? `${text.length} 字符` : "";
  if (!text) {
    qrDataUrl = "";
  } else {
    try {
      qrDataUrl = await tool.invoke("generate", { text, level: $("level").value, size: 512 });
    } catch (error) {
      if (token !== generateToken) return;
      qrDataUrl = "";
      $("status").textContent = `生成失败：${errorText(error)}`;
    }
  }
  if (token !== generateToken) return;
  $("qrImage").hidden = !qrDataUrl;
  $("qrEmpty").hidden = !!qrDataUrl;
  if (qrDataUrl) {
    $("qrImage").src = qrDataUrl;
    $("status").textContent = "";
  }
  $("copyQr").disabled = !qrDataUrl;
  $("saveQr").disabled = !qrDataUrl;
}
const generateSoon = debounce(generate, 150);

function showScan(text, failed) {
  setTab("scan");
  $("scanText").value = text || "";
  $("copyScan").disabled = !text;
  $("openScan").disabled = !/^https?:\/\//i.test(text || "");
  $("status").textContent = failed ? "没有识别到二维码" : text ? "识别成功" : "";
  if (failed) showToast("没有识别到二维码");
}

async function decodeDataUrl(dataUrl) {
  $("scanPreview").src = dataUrl;
  $("scanPreview").hidden = false;
  $("dropHint").hidden = true;
  try {
    const text = await tool.invoke("decodeImage", dataUrl);
    showScan(text || "", !text);
  } catch (error) {
    $("status").textContent = errorText(error);
  }
}

tool.onState((state) => {
  applyTheme(state.theme);
  if (typeof state.text === "string" && state.text) {
    setTab("gen");
    $("genText").value = state.text;
    void generate();
  }
  if (typeof state.scanned === "string") {
    $("scanPreview").hidden = true;
    $("dropHint").hidden = false;
    showScan(state.scanned, state.scanFailed === true);
  }
});

$("tabGen").addEventListener("click", () => setTab("gen"));
$("tabScan").addEventListener("click", () => setTab("scan"));
$("genText").addEventListener("input", generateSoon);
$("level").addEventListener("change", generate);
$("copyQr").addEventListener("click", async () => {
  await tool.invoke("copyImage", qrDataUrl);
  showToast("已复制二维码图片");
});
$("saveQr").addEventListener("click", async () => {
  const saved = await tool.invoke("saveImage", qrDataUrl);
  if (saved) showToast("已保存");
});
$("scanScreen").addEventListener("click", () => void tool.invoke("scan"));
$("scanClipboard").addEventListener("click", async () => {
  const dataUrl = await tool.invoke("readClipboardImage");
  if (!dataUrl) {
    showToast("剪贴板里没有图片");
    return;
  }
  await decodeDataUrl(dataUrl);
});
$("copyScan").addEventListener("click", () => copyText($("scanText").value));
$("openScan").addEventListener("click", () => {
  const url = $("scanText").value;
  if (/^https?:\/\//i.test(url)) void tool.invoke("openUrl", url);
});

const zone = $("dropZone");
for (const name of ["dragenter", "dragover"]) {
  document.addEventListener(name, (event) => {
    event.preventDefault();
    zone.classList.add("over");
  });
}
document.addEventListener("dragleave", () => zone.classList.remove("over"));
document.addEventListener("drop", (event) => {
  event.preventDefault();
  zone.classList.remove("over");
  const file = [...(event.dataTransfer?.files ?? [])].find((item) => item.type.startsWith("image/"));
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => void decodeDataUrl(String(reader.result));
  reader.readAsDataURL(file);
});
document.addEventListener("paste", async (event) => {
  const item = [...(event.clipboardData?.items ?? [])].find((entry) => entry.type.startsWith("image/"));
  if (!item || event.target === $("genText")) return;
  const file = item.getAsFile();
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => void decodeDataUrl(String(reader.result));
  reader.readAsDataURL(file);
});
