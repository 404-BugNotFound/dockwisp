import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { nativeImage, type NativeImage } from "electron";
import {
  type IconImageEntry,
  decodeIconImage,
  isIcoHeader,
  pickIconImage,
  readIcoEntries,
  readPeIconGroup,
} from "../core/pe-icon";

const PE_EXTENSIONS = new Set([".exe", ".dll"]);
/** Rendered size: the launcher shows 40px icons, so 64px stays sharp at 150%. */
const ICON_SIZE = 64;
/** Upper bound for an extension-less icon file read fully into memory. */
const MAX_ICO_FILE_BYTES = 8 * 1024 * 1024;

export function hasPeIcon(filePath: string): boolean {
  return PE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function entriesToImage(entries: IconImageEntry[]): NativeImage | undefined {
  const entry = pickIconImage(entries, ICON_SIZE);
  if (!entry) return undefined;
  const decoded = decodeIconImage(entry.data);
  if (!decoded) return undefined;
  let image =
    decoded.kind === "png"
      ? nativeImage.createFromBuffer(decoded.data)
      : nativeImage.createFromBitmap(decoded.bgra, {
          width: decoded.width,
          height: decoded.height,
        });
  if (image.isEmpty()) return undefined;
  const size = image.getSize();
  if (size.width > ICON_SIZE || size.height > ICON_SIZE) {
    image = image.resize({ width: ICON_SIZE, height: ICON_SIZE, quality: "best" });
  }
  return image;
}

/**
 * Load the icon embedded in an .exe/.dll as a NativeImage, or `undefined` when
 * the file has no readable icon resource. Only the headers and icon resources
 * are read from disk.
 */
export function loadPeIcon(filePath: string, iconIndex = 0): NativeImage | undefined {
  let fd: number;
  try {
    fd = openSync(filePath, "r");
  } catch {
    return undefined;
  }
  try {
    const entries = readPeIconGroup((offset, length) => {
      const buffer = Buffer.alloc(length);
      const bytesRead = readSync(fd, buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    }, iconIndex);
    return entriesToImage(entries);
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Load a standalone icon file by content, whatever its extension. MSI installs
 * point shortcuts at extension-less icon files under C:\Windows\Installer\{GUID}\
 * (for example Tailscale); the shell then shows a blank file-type icon for them.
 */
export function loadIcoFile(filePath: string): NativeImage | undefined {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile() || stats.size > MAX_ICO_FILE_BYTES) return undefined;
    const data = readFileSync(filePath);
    if (!isIcoHeader(data)) return undefined;
    return entriesToImage(readIcoEntries(data));
  } catch {
    return undefined;
  }
}
