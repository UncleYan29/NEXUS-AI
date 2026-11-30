import fs from 'node:fs';
import path from 'node:path';

/**
 * Split GGUF models ("name-00001-of-00003.gguf"). llama.cpp loads them from the first part and
 * expects every other part next to it with the same prefix.
 */
const SPLIT_RE = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;

export interface SplitGguf {
  prefix: string;
  index: number;
  total: number;
}

export function parseSplitGguf(fileName: string): SplitGguf | null {
  const m = SPLIT_RE.exec(path.basename(fileName));
  if (!m) return null;
  const index = Number(m[2]);
  const total = Number(m[3]);
  if (!(total >= 2 && total <= 999 && index >= 1 && index <= total)) return null;
  return { prefix: m[1], index, total };
}

const pad = (n: number) => String(n).padStart(5, '0');

export function splitPartName(split: SplitGguf, index: number): string {
  return `${split.prefix}-${pad(index)}-of-${pad(split.total)}.gguf`;
}

/** Same URL with the part number swapped (only the last path segment changes). */
export function splitPartUrl(url: string, index: number): string {
  const u = new URL(url);
  const segs = u.pathname.split('/');
  const last = decodeURIComponent(segs[segs.length - 1]);
  const split = parseSplitGguf(last);
  if (!split) throw new Error('Not a split GGUF URL.');
  segs[segs.length - 1] = encodeURIComponent(splitPartName(split, index));
  u.pathname = segs.join('/');
  return u.toString();
}

/** Problems that stop llama.cpp from loading this file, or null when it is fine. */
export function splitGgufProblem(filePath: string): string | null {
  const split = parseSplitGguf(filePath);
  if (!split) return null;
  const file = path.basename(filePath);
  if (split.index !== 1) {
    return `"${file}" is part ${split.index} of ${split.total} of a split model. Load part 1 ("${splitPartName(split, 1)}") instead.`;
  }
  const dir = path.dirname(filePath);
  const missing: string[] = [];
  for (let i = 2; i <= split.total; i += 1) {
    if (!fs.existsSync(path.join(dir, splitPartName(split, i)))) missing.push(splitPartName(split, i));
  }
  if (missing.length === 0) return null;
  return (
    `"${file}" is split into ${split.total} files, but ${missing.length === 1 ? 'this part is' : 'these parts are'} missing from its folder: ` +
    `${missing.join(', ')}. Open Models and click Download on this model again: NEXUS fetches only the missing parts. ` +
    `(If you imported it yourself, put all parts in the same folder.)`
  );
}

/** File names of the parts that are not next to part 1 (empty when complete or not split). */
export function missingSplitParts(filePath: string): string[] {
  const split = parseSplitGguf(filePath);
  if (!split || split.index !== 1) return [];
  const dir = path.dirname(filePath);
  const out: string[] = [];
  for (let i = 2; i <= split.total; i += 1) {
    if (!fs.existsSync(path.join(dir, splitPartName(split, i)))) out.push(splitPartName(split, i));
  }
  return out;
}
