import { clipboard } from "electron";
import type { SelectionContent } from "../core/super-panel";
import type { MouseHelper } from "./mouse-helper";

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

interface ClipboardSnapshot {
  text: string;
  html: string;
  rtf: string;
  files: string[];
  hadContent: boolean;
}

/**
 * Wait until the hotkey's modifiers (and Space) are released, so the
 * simulated Ctrl+C is not read as e.g. Ctrl+Alt+C. Older helper builds have no
 * "keys" command; a short fixed pause is used then.
 */
async function waitForKeysReleased(helper: MouseHelper): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const down = await helper.hotkeyKeysDown().catch(() => null);
    if (down === null) {
      await wait(250);
      return;
    }
    if (!down) return;
    await wait(40);
  }
}

async function waitForSequenceChange(helper: MouseHelper, before: number, attempts: number): Promise<number> {
  let sequence = before;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await wait(40);
    sequence = await helper.getClipboardSequence();
    if (sequence !== before) break;
  }
  return sequence;
}

function snapshotClipboard(files: string[]): ClipboardSnapshot {
  // Text formats only: cheap to read. Used when the helper cannot keep a full
  // copy (older build); images are then not restored.
  return {
    text: clipboard.readText(),
    html: clipboard.readHTML(),
    rtf: clipboard.readRTF(),
    files,
    hadContent: clipboard.availableFormats().length > 0 || files.length > 0,
  };
}

async function restoreClipboard(helper: MouseHelper, snapshot: ClipboardSnapshot | null): Promise<void> {
  // Remote-control tools (Sunlogin) may hold the clipboard open; retry briefly.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      if (!snapshot) {
        if (await helper.clipboardSnapshot("restore")) return;
      } else if (snapshot.files.length > 0) {
        if (await helper.setClipboardFiles(snapshot.files)) return;
      } else if (!snapshot.hadContent) {
        clipboard.clear();
        return;
      } else {
        clipboard.write({ text: snapshot.text, html: snapshot.html, rtf: snapshot.rtf });
        return;
      }
    } catch {
      // Clipboard busy; try again.
    }
    await wait(120);
  }
  if (!snapshot) await helper.clipboardSnapshot("drop").catch(() => false);
}

/**
 * Read what the user has selected in the foreground window: selected text
 * through UI Automation first, otherwise a simulated copy (Ctrl+C, then
 * Ctrl+Insert) whose result may be text or Explorer files (CF_HDROP). The
 * previous clipboard content is put back afterwards unless something else
 * changed the clipboard in the meantime. Null when nothing is selected.
 */
export async function captureSelection(
  helper: MouseHelper,
  diagnostic: (stage: string) => void = () => undefined,
): Promise<SelectionContent | null> {
  diagnostic("waiting for hotkey keys to be released");
  await waitForKeysReleased(helper);
  diagnostic("hotkey keys released; reading UI Automation selection");
  const direct = (await helper.readSelectedText().catch(() => "")).trim();
  if (direct) {
    diagnostic(`UI Automation selection length=${direct.length}`);
    return { kind: "text", text: direct };
  }

  // The helper copies every clipboard format (images included) in its own
  // process; the text-only fallback is for helpers without "clipsnap".
  const kept = await helper.clipboardSnapshot("save").catch(() => false);
  diagnostic(`UI Automation empty; clipboard snapshot=${kept ? "native" : "text-only"}`);
  const snapshot = kept
    ? null
    : snapshotClipboard((await helper.getClipboardInfo().catch(() => null))?.files ?? []);
  let before = await helper.getClipboardSequence();
  await helper.copySelection();
  let copied = await waitForSequenceChange(helper, before, 30);
  if (copied === before) {
    before = await helper.getClipboardSequence();
    await helper.copySelectionAlternate();
    copied = await waitForSequenceChange(helper, before, 20);
  }
  if (copied === before) {
    diagnostic("simulated Ctrl+C and Ctrl+Insert produced no clipboard change");
    if (kept) await helper.clipboardSnapshot("drop").catch(() => false);
    return null;
  }
  await wait(80);
  copied = await helper.getClipboardSequence();
  const info = await helper.getClipboardInfo().catch(() => null);
  const files = info?.files ?? [];
  const text = files.length > 0 ? "" : clipboard.readText();
  diagnostic(files.length > 0 ? `clipboard files=${files.length}` : `clipboard text length=${text.length}`);
  if ((await helper.getClipboardSequence()) === copied) await restoreClipboard(helper, snapshot);
  else if (kept) await helper.clipboardSnapshot("drop").catch(() => false);
  if (files.length > 0) return { kind: "files", files };
  return text.trim() ? { kind: "text", text } : null;
}
