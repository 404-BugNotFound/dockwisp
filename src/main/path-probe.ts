import { access } from "node:fs/promises";

/**
 * Whether a path exists, answered asynchronously and within `timeoutMs`. Used
 * on the search / summon path, where existsSync on an unreachable UNC share
 * could block the main thread for seconds. A timeout counts as missing.
 */
export async function pathExistsSoon(
  candidate: string,
  timeoutMs = 400,
  check: (target: string) => Promise<unknown> = access,
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      check(candidate).then(
        () => true,
        () => false,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
