import { existsSync, watch, type FSWatcher } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Folders whose shortcuts feed the app index (see buildApplicationIndex). */
export function appIndexWatchRoots(): string[] {
  const roots: string[] = [];
  const appData = process.env.APPDATA;
  const programData = process.env.ProgramData;
  if (appData) roots.push(path.join(appData, "Microsoft", "Windows", "Start Menu", "Programs"));
  if (programData) roots.push(path.join(programData, "Microsoft", "Windows", "Start Menu", "Programs"));
  roots.push(path.join(os.homedir(), "Desktop"));
  roots.push(path.join(process.env.PUBLIC ?? "C:\\Users\\Public", "Desktop"));
  return roots;
}

/**
 * Watch the Start Menu and desktop folders and call `onChange` once a burst of
 * changes settles. Installers write several shortcuts in a row, so events are
 * debounced. Returns a function that stops every watcher.
 */
export function watchAppIndexRoots(
  onChange: () => void,
  debounceMs = 1_500,
  roots: string[] = appIndexWatchRoots(),
): () => void {
  const watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | null = null;
  const schedule = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onChange();
    }, debounceMs);
  };
  for (const root of new Set(roots.map((item) => path.resolve(item)))) {
    if (!existsSync(root)) continue;
    try {
      const watcher = watch(root, { recursive: true, persistent: false }, schedule);
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch {
      // A folder we cannot watch only loses automatic refresh.
    }
  }
  return () => {
    if (timer) clearTimeout(timer);
    timer = null;
    for (const watcher of watchers) watcher.close();
  };
}
