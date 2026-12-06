import fs from 'fs';
import path from 'path';

let legacyRoots: string[] = [];
let currentRoot: string | null = null;

/**
 * Move an old user-data folder to the new name once (same drive, so it is an atomic rename).
 * Absolute paths saved inside it are fixed on read with `rebaseLegacyPath`.
 */
export function migrateLegacyUserData(appDataDir: string, legacyNames: string[], newName: string): void {
  const target = path.join(appDataDir, newName);
  currentRoot = target;
  legacyRoots = legacyNames.map((n) => path.join(appDataDir, n));
  if (fs.existsSync(target)) return;
  for (const old of legacyRoots) {
    if (fs.existsSync(old)) {
      try {
        fs.renameSync(old, target);
      } catch {
        // Folder in use or permissions: keep using defaults; old data stays where it was.
      }
      return;
    }
  }
}

/** Map a path saved under an old user-data folder to the current one, if the file moved. */
export function rebaseLegacyPath(p: string): string {
  if (!p || !currentRoot || fs.existsSync(p)) return p;
  const lower = p.toLowerCase();
  for (const old of legacyRoots) {
    const prefix = old.toLowerCase() + path.sep;
    if (lower.startsWith(prefix)) {
      const candidate = path.join(currentRoot, p.slice(prefix.length));
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return p;
}

/** Test hook. */
export function _setLegacyRootsForTest(roots: string[], current: string): void {
  legacyRoots = roots;
  currentRoot = current;
}

/** After the data folder moved: map paths under the old folder (or the default one) to the new folder. */
export function setDataRoot(current: string, extraLegacy: string[]): void {
  currentRoot = current;
  for (const r of extraLegacy) if (r && !legacyRoots.includes(r) && r !== current) legacyRoots.push(r);
}
