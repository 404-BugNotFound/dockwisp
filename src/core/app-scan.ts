/**
 * Directories skipped when indexing apps from the Start Menu and desktop.
 * These hold dependency/cache trees (Python virtualenvs, node_modules, VCS
 * metadata) whose executables are tooling noise, not apps the user launches.
 * Skipping them also keeps the desktop scan small: a few projects on the
 * desktop can otherwise contribute tens of thousands of files.
 */
const SKIPPED_SCAN_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".svn",
  ".hg",
  "__pycache__",
  ".venv",
  "venv",
  ".tox",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".next",
  ".nuxt",
]);

export function isSkippedScanDirectoryName(name: string): boolean {
  return SKIPPED_SCAN_DIRECTORIES.has(name.toLowerCase());
}

/** Whether any path component of a relative watch path is a skipped directory. */
export function hasSkippedScanDirectory(relativePath: string): boolean {
  return relativePath
    .split(/[\\/]+/)
    .some((segment) => segment !== "" && isSkippedScanDirectoryName(segment));
}
