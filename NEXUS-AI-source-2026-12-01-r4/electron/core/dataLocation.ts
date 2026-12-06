import fs from 'node:fs';
import path from 'node:path';

/**
 * Where NEXUS keeps its data (chats, settings, engines, models…). Default: %APPDATA%\NEXUS AI.
 * The user can move it. Moving happens at the next start, before Electron opens any file in it,
 * so nothing is copied while in use. A small pointer file next to the default folder remembers
 * the new place:  %APPDATA%\NEXUS AI.location.json
 *
 * Safety: the old folder is only renamed (same drive) or copied (other drive). A copy never
 * deletes the original; the user removes it from Settings once they've checked the new place.
 */

export interface LocationPointer {
  dataDir: string;
  /** Set while a move is waiting for the next start. */
  pendingFrom?: string | null;
  /** Old folder kept after a cross-drive copy (user can delete it). */
  oldDir?: string | null;
  /** Folder whose paths still need rewriting in renderer storage. */
  movedFrom?: string | null;
  lastError?: string | null;
  movedAt?: string | null;
}

export function pointerFile(appDataDir: string, appName = 'NEXUS AI'): string {
  return path.join(appDataDir, `${appName}.location.json`);
}

export function readPointer(appDataDir: string): LocationPointer | null {
  try {
    const j = JSON.parse(fs.readFileSync(pointerFile(appDataDir), 'utf-8')) as LocationPointer;
    return j && typeof j.dataDir === 'string' && j.dataDir ? j : null;
  } catch {
    return null;
  }
}

export function writePointer(appDataDir: string, p: LocationPointer): void {
  fs.writeFileSync(pointerFile(appDataDir), JSON.stringify(p, null, 2), 'utf-8');
}

const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (child: string, parent: string) => path.resolve(child).toLowerCase().startsWith(path.resolve(parent).toLowerCase() + path.sep);

/** Chromium caches: rebuilt automatically, not worth copying. */
const SKIP_TOP = new Set(['cache', 'code cache', 'gpucache', 'dawncache', 'dawngraphitecache', 'dawnwebgpucache', 'grshadercache', 'shadercache', 'crashpad']);

/** Validate a target folder and return the final data folder path. */
export function planMove(currentDir: string, chosenDir: string): string {
  const chosen = path.resolve(chosenDir);
  const target = path.basename(chosen).toLowerCase() === 'nexus ai' ? chosen : path.join(chosen, 'NEXUS AI');
  if (same(target, currentDir)) throw new Error('That is already the current data folder.');
  if (inside(target, currentDir)) throw new Error('The new folder cannot be inside the current data folder.');
  if (inside(currentDir, target)) throw new Error('The new folder cannot contain the current data folder.');
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    throw new Error(`"${target}" already exists and is not empty. Pick another folder.`);
  }
  return target;
}

function copyTree(src: string, dst: string, top = true): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (top && SKIP_TOP.has(e.name.toLowerCase())) continue;
    if (e.name.endsWith('.part')) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, false);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/** Replace old absolute paths in NEXUS's own JSON files (registry, engines, settings…). */
export function rewriteJsonPaths(root: string, fromDir: string, toDir: string, maxDepth = 4): number {
  const variants = (p: string) => {
    const r = path.resolve(p);
    return [JSON.stringify(r).slice(1, -1), r.replace(/\\/g, '/')];
  };
  const froms = variants(fromDir);
  const tos = variants(toDir);
  let changed = 0;
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth && !SKIP_TOP.has(e.name.toLowerCase()) && !/^(local storage|indexeddb|session storage|blob_storage)$/i.test(e.name)) walk(p, depth + 1);
      } else if (e.isFile() && e.name.toLowerCase().endsWith('.json')) {
        try {
          if (fs.statSync(p).size > 20 * 1024 * 1024) continue;
          let text = fs.readFileSync(p, 'utf-8');
          const before = text;
          froms.forEach((f, i) => {
            if (f) text = text.split(f).join(tos[i]);
          });
          if (text !== before) {
            fs.writeFileSync(p, text, 'utf-8');
            changed += 1;
          }
        } catch {
          // skip unreadable file
        }
      }
    }
  };
  walk(root, 0);
  return changed;
}

/**
 * Resolve the data folder for this start, performing a pending move first.
 * Called before Electron is ready. Never throws: on failure it keeps using the old folder.
 */
export function resolveDataDir(appDataDir: string, defaultDir: string, log: (m: string) => void = () => undefined): { dir: string; pointer: LocationPointer | null } {
  const ptr = readPointer(appDataDir);
  if (!ptr) return { dir: defaultDir, pointer: null };
  if (ptr.pendingFrom) {
    const from = ptr.pendingFrom;
    const to = ptr.dataDir;
    try {
      if (!fs.existsSync(from)) throw new Error(`The current data folder "${from}" no longer exists.`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(to) && fs.readdirSync(to).length > 0) throw new Error(`"${to}" is not empty.`);
      if (fs.existsSync(to)) fs.rmdirSync(to);
      let oldKept: string | null = null;
      try {
        fs.renameSync(from, to); // same drive: instant, nothing left behind
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
        log(`moving by copy (${code}) from ${from} to ${to}`);
        try {
          copyTree(from, to);
        } catch (copyErr) {
          fs.rmSync(to, { recursive: true, force: true });
          throw copyErr;
        }
        oldKept = from;
      }
      rewriteJsonPaths(to, from, to);
      const next: LocationPointer = { dataDir: to, pendingFrom: null, oldDir: oldKept, movedFrom: from, lastError: null, movedAt: new Date().toISOString() };
      writePointer(appDataDir, next);
      return { dir: to, pointer: next };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log(`data move failed: ${msg}`);
      const back: LocationPointer = { dataDir: from, pendingFrom: null, oldDir: null, movedFrom: null, lastError: `Moving the data folder failed: ${msg}` };
      if (same(from, defaultDir)) {
        // Back at the default place: keep the pointer only to show the error once.
        writePointer(appDataDir, back);
        return { dir: defaultDir, pointer: back };
      }
      writePointer(appDataDir, back);
      return { dir: from, pointer: back };
    }
  }
  if (!fs.existsSync(ptr.dataDir)) {
    // Drive unplugged or folder deleted: fall back to the default folder instead of failing to start.
    return { dir: defaultDir, pointer: { ...ptr, lastError: `The data folder "${ptr.dataDir}" was not found; using the default folder.` } };
  }
  return { dir: ptr.dataDir, pointer: ptr };
}

/** Folder size in bytes (best effort, stops after `limit` files). */
export function folderSize(dir: string, limit = 200_000): number {
  let total = 0;
  let n = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++n > limit) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) {
        try {
          total += fs.statSync(p).size;
        } catch {
          // ignore
        }
      }
    }
  };
  walk(dir);
  return total;
}
