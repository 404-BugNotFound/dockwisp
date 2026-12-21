import { clipboard, nativeImage, safeStorage } from "electron";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, promises as fsp, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import {
  addClipboardEntry,
  CLIPBOARD_MAX_TEXT_LENGTH,
  fingerprint,
  parseClipboardIndex,
  pruneClipboardEntries,
  searchClipboard,
  shouldSkipClipboard,
  type ClipboardEntry,
} from "../core/clipboard-history";
import { diagLog } from "./diag-log";
import type { MouseHelper } from "./mouse-helper";

const POLL_MS = 600;
const SAVE_DELAY_MS = 1_000;
/** Images above this pixel count are not recorded (a 8K screenshot is ~33 MP). */
const MAX_IMAGE_PIXELS = 40_000_000;
const THUMBNAIL_SIZE = 64;

const wait = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export interface ClipboardPasteResult {
  ok: boolean;
  message?: string;
}

/**
 * Records clipboard changes (text, Explorer file copies, images) and pastes
 * them back. The clipboard sequence number is polled through the native helper
 * (one cheap request every 600 ms); content is only read when it changes, and
 * image encoding runs in sharp's thread pool so the main thread never blocks
 * on large screenshots. Storage under <userData>/clipboard is encrypted with
 * safeStorage (DPAPI); when encryption is unavailable nothing is written.
 */
export class ClipboardHistory {
  private entries: ClipboardEntry[] = [];
  private timer: NodeJS.Timeout | null = null;
  private lastSequence = -1;
  /** When the user last changed the clipboard (0 = not since startup). */
  private lastChangeAt = 0;
  private polling = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private saving: Promise<void> = Promise.resolve();
  /** Async index saves queued or running. */
  private pendingSaves = 0;
  /** Set by flushSync: the synchronous index on disk is final. */
  private closed = false;
  private loaded = false;
  private encryption: boolean | null = null;
  private readonly indexPath: string;

  constructor(
    private readonly helper: MouseHelper,
    private readonly directory: string,
    private readonly isEnabled: () => boolean,
  ) {
    this.indexPath = path.join(directory, "index.bin");
  }

  async start(): Promise<void> {
    await this.load();
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    this.timer.unref();
  }

  /**
   * Stop polling and write pending index changes before quitting. Synchronous because the app
   * is exiting and an async save would be cut off; still encrypted with
   * safeStorage (the sync and async APIs share the same DPAPI format).
   */
  flushSync(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const pending = this.saveTimer !== null || this.pendingSaves > 0;
    this.closed = true;
    if (!pending) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.encryption) return;
    try {
      if (!safeStorage.isEncryptionAvailable()) return;
      mkdirSync(this.directory, { recursive: true });
      const encrypted = safeStorage.encryptString(JSON.stringify(this.entries));
      const temporary = `${this.indexPath}.sync.tmp`;
      writeFileSync(temporary, encrypted);
      renameSync(temporary, this.indexPath);
    } catch {
      // Nothing more can be done while quitting.
    }
  }

  list(): ClipboardEntry[] {
    return this.entries.slice();
  }

  search(query: string, limit = 60): ClipboardEntry[] {
    return searchClipboard(this.entries, query, limit);
  }

  get(id: string): ClipboardEntry | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  /** The newest entry when it was copied within `withinMs`. */
  latest(withinMs: number, now = Date.now()): ClipboardEntry | undefined {
    const first = this.entries[0];
    return first && now - first.copiedAt <= withinMs ? first : undefined;
  }

  /**
   * Text or files copied by the user within `withinMs`, read from the live
   * clipboard (so it also works with history recording switched off). Writes
   * made by Dockwisp itself are not counted as copies.
   */
  async recentContent(
    withinMs: number,
  ): Promise<{ kind: "text"; text: string } | { kind: "files"; files: string[] } | null> {
    // Catch a copy made just before the summon that the poll has not seen yet.
    await this.poll();
    if (!this.lastChangeAt || Date.now() - this.lastChangeAt > withinMs) return null;
    const info = await this.helper.getClipboardInfo().catch(() => null);
    if (
      info &&
      shouldSkipClipboard({
        excludeFromMonitor: info.exclude,
        viewerIgnore: info.viewerIgnore,
        canIncludeInHistory: info.canInclude,
        canUploadToCloud: info.canUpload,
      })
    ) {
      return null;
    }
    if (info && info.files.length > 0) return { kind: "files", files: info.files };
    const text = clipboard.readText();
    if (!text.trim() || text.length > CLIPBOARD_MAX_TEXT_LENGTH) return null;
    return { kind: "text", text };
  }

  async remove(id: string): Promise<boolean> {
    const entry = this.get(id);
    if (!entry) return false;
    this.entries = this.entries.filter((item) => item !== entry);
    await this.deleteFiles([entry]);
    this.scheduleSave();
    return true;
  }

  async clear(): Promise<void> {
    const removed = this.entries;
    this.entries = [];
    await this.deleteFiles(removed);
    this.scheduleSave();
  }

  /** Put an entry back on the clipboard without pasting it. */
  async copy(id: string): Promise<ClipboardPasteResult> {
    const entry = this.get(id);
    if (!entry) return { ok: false, message: "该记录已不存在" };
    return this.writeToClipboard(entry);
  }

  /**
   * Put an entry on the clipboard, return focus to `target` and send Ctrl+V.
   * Remote-control tools (Sunlogin and the like) sometimes keep the clipboard
   * open; writing is retried for about a second and the holder is named when
   * it still fails.
   */
  async paste(id: string, target: string | null): Promise<ClipboardPasteResult> {
    const entry = this.get(id);
    if (!entry) return { ok: false, message: "该记录已不存在" };
    const written = await this.writeToClipboard(entry);
    if (!written.ok) return written;
    return this.sendPaste(target);
  }

  /**
   * Paste arbitrary text (quick phrases, plain-text paste) into `target`.
   * The text is recorded like any copy when history is on.
   */
  async pasteText(text: string, target: string | null): Promise<ClipboardPasteResult> {
    const written = await this.writeText(text);
    if (!written.ok) return written;
    return this.sendPaste(target);
  }

  /**
   * Put text on the clipboard, retrying for about a second while another
   * program (Sunlogin and the like) holds it open.
   */
  async writeText(text: string): Promise<ClipboardPasteResult> {
    let written = false;
    for (let attempt = 0; attempt < 8 && !written; attempt += 1) {
      try {
        clipboard.writeText(text);
        written = clipboard.readText() === text;
      } catch {
        written = false;
      }
      if (!written) await wait(150);
    }
    return written ? { ok: true } : { ok: false, message: await this.busyMessage() };
  }

  private async sendPaste(target: string | null): Promise<ClipboardPasteResult> {
    if (target) {
      try {
        await this.helper.focusWindow(BigInt(target));
      } catch {
        // The window may be gone; paste into whatever has focus.
      }
    }
    await wait(90);
    try {
      await this.helper.paste();
    } catch (error) {
      return { ok: false, message: `模拟粘贴失败：${error instanceof Error ? error.message : String(error)}` };
    }
    return { ok: true };
  }

  private async busyMessage(): Promise<string> {
    const info = await this.helper.getClipboardInfo().catch(() => null);
    const holder = info?.holder ? path.basename(info.holder) : "";
    return holder
      ? `剪贴板被 ${holder} 占用，暂时无法写入。若在用向日葵等远控软件，请稍后重试或关闭其剪贴板同步`
      : "剪贴板暂时被其他程序占用，请稍后重试";
  }

  /** Decrypted image of an image entry. */
  async readImage(entry: ClipboardEntry): Promise<Electron.NativeImage | null> {
    if (entry.kind !== "image") return null;
    const png = await this.readImageFile(entry.id);
    return png ? nativeImage.createFromBuffer(png) : null;
  }

  private async writeToClipboard(entry: ClipboardEntry): Promise<ClipboardPasteResult> {
    let image: Electron.NativeImage | null = null;
    if (entry.kind === "image") {
      image = await this.readImage(entry);
      if (!image || image.isEmpty()) return { ok: false, message: "图片文件已丢失" };
    }
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let ok = false;
      try {
        if (entry.kind === "text") {
          clipboard.writeText(entry.text ?? "");
          ok = clipboard.readText() === (entry.text ?? "");
        } else if (entry.kind === "files") {
          ok = await this.helper.setClipboardFiles(entry.files ?? []);
        } else if (image) {
          const before = await this.sequence();
          clipboard.writeImage(image);
          ok = (await this.sequence()) !== before;
        }
      } catch {
        ok = false;
      }
      if (ok) {
        // Our own write is not a new copy; just move the entry to the top.
        this.lastSequence = await this.sequence();
        this.bump(entry);
        return { ok: true };
      }
      await wait(150);
    }
    return { ok: false, message: await this.busyMessage() };
  }

  private bump(entry: ClipboardEntry): void {
    const now = Date.now();
    const result = addClipboardEntry(this.entries, { ...entry, copiedAt: now }, now);
    this.entries = result.entries;
    void this.deleteFiles(result.removed);
    this.scheduleSave();
  }

  private async sequence(): Promise<number> {
    try {
      return await this.helper.getClipboardSequence();
    } catch {
      return -1;
    }
  }

  private async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const sequence = await this.sequence();
      if (sequence < 0 || sequence === this.lastSequence) return;
      const first = this.lastSequence < 0;
      this.lastSequence = sequence;
      // The content present at startup was copied before Dockwisp ran.
      if (first) return;
      this.lastChangeAt = Date.now();
      if (!this.isEnabled()) return;
      await this.capture();
    } catch (error) {
      diagLog("clipboard", `capture failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.polling = false;
    }
  }

  private async capture(): Promise<void> {
    const info = await this.helper.getClipboardInfo().catch(() => null);
    if (!info) return;
    if (
      shouldSkipClipboard({
        excludeFromMonitor: info.exclude,
        viewerIgnore: info.viewerIgnore,
        canIncludeInHistory: info.canInclude,
        canUploadToCloud: info.canUpload,
      })
    ) {
      return;
    }
    const now = Date.now();
    if (info.files.length > 0) {
      const files = info.files.slice(0, 1_000);
      this.add({
        id: randomUUID(),
        kind: "files",
        files,
        hash: fingerprint(files.join("\n").toLowerCase()),
        createdAt: now,
        copiedAt: now,
      });
      return;
    }
    const formats = clipboard.availableFormats();
    const hasText = formats.some((format) => format === "text/plain" || format === "text/html");
    const hasImage = formats.some((format) => format.startsWith("image/"));
    if (hasText) {
      const text = clipboard.readText();
      if (text.trim() && text.length <= CLIPBOARD_MAX_TEXT_LENGTH) {
        this.add({
          id: randomUUID(),
          kind: "text",
          text,
          hash: fingerprint(text),
          createdAt: now,
          copiedAt: now,
        });
        return;
      }
      if (text.trim()) return;
    }
    if (hasImage) await this.captureImage(now);
  }

  private async captureImage(now: number): Promise<void> {
    if (!(await this.canEncrypt())) return;
    // The helper reads (and hashes) the bitmap in its own process; only the
    // pipe transfer touches the main thread, in small chunks.
    const image = await this.helper.readClipboardImage(MAX_IMAGE_PIXELS).catch(() => null);
    if (!image || image.width <= 0 || image.height <= 0) return;
    const { width, height } = image;
    const hash = image.hash
      ? `${image.format}:${image.hash}`
      : createHash("sha1").update(image.data).digest("hex");
    const existing = this.entries.find((entry) => entry.kind === "image" && entry.hash === hash);
    if (existing) {
      this.bump(existing);
      return;
    }
    // One pipeline per output: sharp's clone() copies the whole input buffer
    // on the main thread (~50 ms for 12 MP), separate pipelines share it.
    const source = (): sharp.Sharp =>
      image.format === "png"
        ? sharp(image.data, { limitInputPixels: MAX_IMAGE_PIXELS })
        : sharp(image.data, { raw: { width, height, channels: 4 } }).recomb([
            [0, 0, 1],
            [0, 1, 0],
            [1, 0, 0],
          ]);
    const [png, thumbnail] = await Promise.all([
      image.format === "png" ? Promise.resolve(image.data) : source().png({ compressionLevel: 6 }).toBuffer(),
      source()
        .resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: "inside", withoutEnlargement: true })
        .png()
        .toBuffer(),
    ]);
    const id = randomUUID();
    await this.writeImageFile(id, png);
    this.add({
      id,
      kind: "image",
      width,
      height,
      thumbnail: `data:image/png;base64,${thumbnail.toString("base64")}`,
      hash,
      createdAt: now,
      copiedAt: now,
    });
  }

  private add(entry: ClipboardEntry): void {
    const result = addClipboardEntry(this.entries, entry);
    this.entries = result.entries;
    // A duplicate image keeps the existing id, so its new file is unused.
    void this.deleteFiles(result.removed);
    this.scheduleSave();
  }

  private async canEncrypt(): Promise<boolean> {
    if (this.encryption === null) {
      try {
        this.encryption = await safeStorage.isAsyncEncryptionAvailable();
      } catch {
        this.encryption = false;
      }
      if (!this.encryption) diagLog("clipboard", "safeStorage unavailable; history kept in memory only");
    }
    return this.encryption;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!(await this.canEncrypt())) return;
    try {
      const encrypted = await fsp.readFile(this.indexPath);
      const { result } = await safeStorage.decryptStringAsync(encrypted);
      const pruned = pruneClipboardEntries(parseClipboardIndex(JSON.parse(result)));
      this.entries = pruned.entries;
      if (pruned.removed.length > 0) {
        void this.deleteFiles(pruned.removed);
        this.scheduleSave();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
        diagLog("clipboard", `index unreadable: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.save();
    }, SAVE_DELAY_MS);
  }

  private save(): Promise<void> {
    this.pendingSaves += 1;
    this.saving = this.saving.then(async () => {
      try {
        if (this.closed || !(await this.canEncrypt())) return;
        await fsp.mkdir(this.directory, { recursive: true });
        const encrypted = await safeStorage.encryptStringAsync(JSON.stringify(this.entries));
        const temporary = `${this.indexPath}.tmp`;
        // flushSync may have written a newer index meanwhile; keep it.
        if (this.closed) return;
        await fsp.writeFile(temporary, encrypted);
        if (this.closed) return;
        await fsp.rename(temporary, this.indexPath);
      } catch (error) {
        diagLog("clipboard", `save failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        this.pendingSaves -= 1;
      }
    });
    return this.saving;
  }

  private imagePath(id: string): string {
    return path.join(this.directory, `${id}.img`);
  }

  private async writeImageFile(id: string, png: Buffer): Promise<void> {
    await fsp.mkdir(this.directory, { recursive: true });
    const encrypted = await safeStorage.encryptStringAsync(png.toString("base64"));
    await fsp.writeFile(this.imagePath(id), encrypted);
  }

  private async readImageFile(id: string): Promise<Buffer | null> {
    try {
      const encrypted = await fsp.readFile(this.imagePath(id));
      const { result } = await safeStorage.decryptStringAsync(encrypted);
      return Buffer.from(result, "base64");
    } catch {
      return null;
    }
  }

  private async deleteFiles(entries: ClipboardEntry[]): Promise<void> {
    await Promise.all(
      entries
        .filter((entry) => entry.kind === "image" && !this.entries.some((item) => item.id === entry.id))
        .map((entry) => fsp.rm(this.imagePath(entry.id), { force: true }).catch(() => undefined)),
    );
  }
}
