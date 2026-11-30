/**
 * NEXUS built-in inference runtime manager.
 *
 * NEXUS installs and owns its own copy of llama.cpp (llama-server), so the user never has to
 * install LM Studio, Ollama or any other AI app. Official ggml-org Windows builds are fetched
 * from GitHub releases, verified against the SHA-256 digest GitHub publishes for each asset,
 * extracted into %APPDATA%/NEXUS AI/runtimes/<id>/ and smoke-tested with `--version`.
 *
 * Asset names are matched by pattern (e.g. "llama-b12380-bin-win-cuda-12.4-x64.zip" plus
 * "cudart-llama-bin-win-cuda-12.4-x64.zip") instead of hard-coding a build number, so
 * updating the engine is just "install latest".
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { rebaseLegacyPath } from './paths';
import type {
  LlamaRuntimeCandidate,
  LlamaRuntimeInfo,
  LlamaRuntimeInstallProgress,
} from '../../src/types/nexus';

const execFileAsync = promisify(execFile);

export const LLAMA_RELEASES_API =
  'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=12';

export interface GhReleaseAsset {
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string | null;
}

export interface GhRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: GhReleaseAsset[];
}

const MAIN_ASSET_RE = /^llama-(b\d+)-bin-win-(cuda-(\d+(?:\.\d+)?)|vulkan|cpu)-x64\.zip$/i;
const CUDART_ASSET_RE = /^cudart-llama-bin-win-cuda-(\d+(?:\.\d+)?)-x64\.zip$/i;

/** Tags from the public releases feed (fallback when the GitHub API is rate-limited or blocked). */
export function parseReleaseFeedTags(atom: string): string[] {
  const tags: string[] = [];
  const re = /\/releases\/tag\/([^"<>\s]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(atom))) {
    const t = decodeURIComponent(m[1]);
    if (!tags.includes(t)) tags.push(t);
  }
  return tags;
}

/** Asset names from a release's public "expanded_assets" HTML. */
export function parseExpandedAssetsHtml(html: string, repo: string, tag: string): GhReleaseAsset[] {
  const out: GhReleaseAsset[] = [];
  const re = new RegExp(`/${repo.replace('/', '\\/')}/releases/download/${tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([^"<>\s]+)`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const name = decodeURIComponent(m[1]);
    if (!out.some((a) => a.name === name)) {
      out.push({ name, size: 0, browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`, digest: null });
    }
  }
  return out;
}

/** Compare dotted versions numerically ("12.4" < "13.0"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0);
  const pb = b.split('.').map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Turn GitHub release JSON into installable Windows x64 runtime candidates (newest release first). */
export function parseReleaseAssets(releases: GhRelease[]): LlamaRuntimeCandidate[] {
  const out: LlamaRuntimeCandidate[] = [];
  for (const rel of releases) {
    if (!rel || rel.draft || !Array.isArray(rel.assets)) continue;
    const cudarts = new Map<string, GhReleaseAsset>();
    for (const a of rel.assets) {
      const m = CUDART_ASSET_RE.exec(a.name);
      if (m) cudarts.set(m[1], a);
    }
    const found: LlamaRuntimeCandidate[] = [];
    for (const a of rel.assets) {
      const m = MAIN_ASSET_RE.exec(a.name);
      if (!m) continue;
      const kind = m[2].toLowerCase();
      const cudaVersion = m[3] ?? null;
      const variant: LlamaRuntimeCandidate['variant'] = kind.startsWith('cuda')
        ? 'cuda'
        : kind === 'vulkan'
          ? 'vulkan'
          : 'cpu';
      const cudart = cudaVersion ? cudarts.get(cudaVersion) : undefined;
      if (variant === 'cuda' && !cudart) continue; // a CUDA build without its runtime DLLs cannot start
      found.push({
        tag: rel.tag_name || m[1],
        variant,
        cudaVersion,
        assetName: a.name,
        assetUrl: a.browser_download_url,
        assetSize: Number(a.size) || 0,
        assetDigest: a.digest || null,
        cudartName: cudart?.name ?? null,
        cudartUrl: cudart?.browser_download_url ?? null,
        cudartSize: cudart ? Number(cudart.size) || 0 : null,
        cudartDigest: cudart?.digest ?? null,
      });
    }
    if (found.length > 0) {
      out.push(...found);
      break; // newest release that ships Windows builds is enough
    }
  }
  return out;
}

/** Highest CUDA version the installed NVIDIA driver supports, from plain `nvidia-smi` output. */
export function parseNvidiaSmiCudaVersion(text: string): string | null {
  const m = /CUDA Version:\s*([\d.]+)/i.exec(text || '');
  return m ? m[1] : null;
}

/**
 * Pick the best build for this PC: newest CUDA build the driver can run (NVIDIA),
 * otherwise Vulkan when a GPU is present, otherwise CPU.
 */
export function pickRecommendedRuntime(
  candidates: LlamaRuntimeCandidate[],
  hw: { hasNvidia: boolean; driverCudaVersion: string | null },
): LlamaRuntimeCandidate | null {
  if (candidates.length === 0) return null;
  if (hw.hasNvidia) {
    const cuda = candidates
      .filter(
        (c) =>
          c.variant === 'cuda' &&
          c.cudaVersion &&
          (!hw.driverCudaVersion || compareVersions(c.cudaVersion, hw.driverCudaVersion) <= 0),
      )
      .sort((a, b) => compareVersions(b.cudaVersion || '0', a.cudaVersion || '0'));
    if (cuda[0]) return cuda[0];
    const vk = candidates.find((c) => c.variant === 'vulkan');
    if (vk) return vk;
  }
  return candidates.find((c) => c.variant === 'cpu') || candidates[0];
}

export function runtimeIdFor(c: Pick<LlamaRuntimeCandidate, 'tag' | 'variant' | 'cudaVersion'>): string {
  return `${c.tag}-${c.variant}${c.cudaVersion ? `-${c.cudaVersion}` : ''}`.replace(/[^a-zA-Z0-9._-]/g, '_');
}

function isTrustedDownloadHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'github.com' || h === 'api.github.com' || h.endsWith('.githubusercontent.com');
  } catch {
    return false;
  }
}

/** Recursively find a file by exact (case-insensitive) name. */
export function findFileRecursive(dir: string, fileName: string, depth = 4): string | null {
  if (depth < 0 || !fs.existsSync(dir)) return null;
  const want = fileName.toLowerCase();
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isFile() && e.name.toLowerCase() === want) return path.join(dir, e.name);
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const hit = findFileRecursive(path.join(dir, e.name), fileName, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

export interface RuntimeManagerDeps {
  fetchImpl?: typeof fetch;
  /** Extract a .zip into destDir. Default uses Windows' built-in tar.exe, then PowerShell. */
  extractZip?: (zipPath: string, destDir: string) => Promise<void>;
  /** Run `<serverPath> --version` and return its combined output. */
  probeVersion?: (serverPath: string) => Promise<string>;
  /** Plain `nvidia-smi` output, or null when no NVIDIA driver is present. */
  readNvidiaSmi?: () => Promise<string | null>;
  platform?: NodeJS.Platform;
}

interface RuntimeState {
  active: string | null;
  installed: LlamaRuntimeInfo[];
}

export async function defaultExtractZip(zipPath: string, destDir: string): Promise<void> {
  fs.mkdirSync(destDir, { recursive: true });
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const tarExe = path.join(sysRoot, 'System32', 'tar.exe');
    if (fs.existsSync(tarExe)) {
      try {
        await execFileAsync(tarExe, ['-xf', zipPath, '-C', destDir], { timeout: 10 * 60_000, windowsHide: true });
        return;
      } catch {
        // fall through to PowerShell
      }
    }
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `Expand-Archive -LiteralPath ${q(zipPath)} -DestinationPath ${q(destDir)} -Force`,
      ],
      { timeout: 10 * 60_000, windowsHide: true },
    );
    return;
  }
  await execFileAsync('unzip', ['-o', '-q', zipPath, '-d', destDir], { timeout: 10 * 60_000 });
}

async function defaultProbeVersion(serverPath: string): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync(serverPath, ['--version'], {
      timeout: 20_000,
      windowsHide: true,
      cwd: path.dirname(serverPath),
    });
    return `${stdout}\n${stderr}`;
  } catch (err: unknown) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout || ''}\n${e.stderr || ''}`;
    // Some builds print the version and exit non-zero; accept when a version line is present.
    if (/version\s*:/i.test(combined)) return combined;
    if (e.code === 3221225781 || e.code === -1073741515) {
      throw new Error(
        'llama-server could not start: a required DLL is missing (CUDA runtime or Visual C++ runtime). ' +
          'Reinstall the runtime, or update the NVIDIA driver.',
      );
    }
    throw new Error(`llama-server --version failed: ${e.message || String(err)}`);
  }
}

export async function defaultReadNvidiaSmi(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('nvidia-smi', [], { timeout: 4000, windowsHide: true });
    return stdout;
  } catch {
    return null;
  }
}

export class RuntimeManager {
  readonly baseDir: string;
  private stateFile: string;
  private fetchImpl: typeof fetch;
  private extractZip: (zipPath: string, destDir: string) => Promise<void>;
  private probeVersion: (serverPath: string) => Promise<string>;
  private readNvidiaSmi: () => Promise<string | null>;
  private platform: NodeJS.Platform;
  private installAbort: AbortController | null = null;
  private candidatesCache: { at: number; list: LlamaRuntimeCandidate[] } | null = null;

  constructor(userDataDir: string, deps: RuntimeManagerDeps = {}) {
    this.baseDir = path.join(userDataDir, 'runtimes');
    this.stateFile = path.join(this.baseDir, 'state.json');
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.extractZip = deps.extractZip ?? defaultExtractZip;
    this.probeVersion = deps.probeVersion ?? defaultProbeVersion;
    this.readNvidiaSmi = deps.readNvidiaSmi ?? defaultReadNvidiaSmi;
    this.platform = deps.platform ?? process.platform;
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  private readState(): RuntimeState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf-8')) as Partial<RuntimeState>;
      return {
        active: typeof raw.active === 'string' ? raw.active : null,
        installed: Array.isArray(raw.installed)
          ? raw.installed.map((r) => ({ ...r, serverPath: rebaseLegacyPath(r.serverPath) }))
          : [],
      };
    } catch {
      return { active: null, installed: [] };
    }
  }

  private writeState(state: RuntimeState): void {
    fs.mkdirSync(this.baseDir, { recursive: true });
    const tmp = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
    fs.renameSync(tmp, this.stateFile);
  }

  listInstalled(): LlamaRuntimeInfo[] {
    return this.readState().installed.filter((r) => fs.existsSync(r.serverPath));
  }

  getActive(): LlamaRuntimeInfo | null {
    const st = this.readState();
    const hit = st.installed.find((r) => r.id === st.active);
    return hit && fs.existsSync(hit.serverPath) ? hit : null;
  }

  setActive(id: string): LlamaRuntimeInfo {
    const st = this.readState();
    const hit = st.installed.find((r) => r.id === id);
    if (!hit) throw new Error(`Runtime "${id}" is not installed.`);
    st.active = id;
    this.writeState(st);
    return hit;
  }

  async detectHardware(): Promise<{ hasNvidia: boolean; driverCudaVersion: string | null }> {
    const smi = await this.readNvidiaSmi();
    return { hasNvidia: Boolean(smi), driverCudaVersion: smi ? parseNvidiaSmiCudaVersion(smi) : null };
  }

  /** Fetch installable builds from GitHub and mark the one recommended for this PC. */
  async listCandidates(force = false): Promise<LlamaRuntimeCandidate[]> {
    if (this.platform !== 'win32') {
      throw new Error('Automatic runtime install currently supports Windows x64 builds only.');
    }
    if (!force && this.candidatesCache && Date.now() - this.candidatesCache.at < 10 * 60_000) {
      return this.candidatesCache.list;
    }
    let releases: GhRelease[] = [];
    let apiError: string | null = null;
    try {
      const resp = await this.fetchImpl(LLAMA_RELEASES_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'NEXUS-AI-RuntimeManager',
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as unknown;
        releases = Array.isArray(json) ? (json as GhRelease[]) : [];
      } else {
        apiError =
          resp.status === 403 || resp.status === 429
            ? 'GitHub API rate limit reached'
            : `GitHub API returned HTTP ${resp.status}`;
      }
    } catch (err: unknown) {
      apiError = `GitHub API unreachable (${err instanceof Error ? err.message : String(err)})`;
    }
    let list = parseReleaseAssets(releases);
    if (list.length === 0) {
      // Fallback: the public release pages (no checksums there, so downloads are size-checked only).
      try {
        list = await this.listCandidatesFromPages();
      } catch (err: unknown) {
        throw new Error(
          `${apiError ?? 'No Windows builds in the GitHub API answer'}; the release pages failed too: ${
            err instanceof Error ? err.message : String(err)
          }. Check the internet connection, then try again.`,
        );
      }
    }
    if (list.length === 0) throw new Error('No Windows x64 llama.cpp builds found in the latest releases.');
    const hw = await this.detectHardware();
    const rec = pickRecommendedRuntime(list, hw);
    const marked = list.map((c) => ({ ...c, recommended: c === rec }));
    this.candidatesCache = { at: Date.now(), list: marked };
    return marked;
  }

  private async listCandidatesFromPages(): Promise<LlamaRuntimeCandidate[]> {
    const repo = 'ggml-org/llama.cpp';
    const get = async (url: string) => {
      const r = await this.fetchImpl(url, { headers: { 'User-Agent': 'NEXUS-AI-RuntimeManager' }, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return r.text();
    };
    const tags = parseReleaseFeedTags(await get(`https://github.com/${repo}/releases.atom`)).slice(0, 6);
    for (const tag of tags) {
      const assets = parseExpandedAssetsHtml(await get(`https://github.com/${repo}/releases/expanded_assets/${encodeURIComponent(tag)}`), repo, tag);
      const list = parseReleaseAssets([{ tag_name: tag, assets }]);
      if (list.length > 0) return list;
    }
    return [];
  }

  cancelInstall(): boolean {
    if (!this.installAbort) return false;
    this.installAbort.abort();
    return true;
  }

  private async downloadVerified(
    url: string,
    destPath: string,
    expectedSize: number,
    digest: string | null,
    signal: AbortSignal,
    onProgress: (p: LlamaRuntimeInstallProgress) => void,
  ): Promise<void> {
    if (!isTrustedDownloadHost(url)) throw new Error(`Refusing to download runtime from untrusted URL: ${url}`);
    const resp = await this.fetchImpl(url, {
      headers: { 'User-Agent': 'NEXUS-AI-RuntimeManager' },
      signal,
    });
    if (!resp.ok || !resp.body) throw new Error(`Runtime download failed: HTTP ${resp.status}`);
    if (resp.url && !isTrustedDownloadHost(resp.url)) {
      throw new Error(`Runtime download redirected to an untrusted host: ${resp.url}`);
    }
    const total = Number(resp.headers.get('content-length')) || expectedSize || 0;
    const partPath = `${destPath}.part`;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(partPath);
    const reader = resp.body.getReader();
    const file = path.basename(destPath);
    let done = 0;
    let lastEmit = 0;
    try {
      while (true) {
        const { done: finished, value } = await reader.read();
        if (finished) break;
        if (!value) continue;
        hash.update(value);
        done += value.byteLength;
        if (!out.write(value)) await new Promise<void>((r) => out.once('drain', r));
        const now = Date.now();
        if (now - lastEmit > 250) {
          lastEmit = now;
          onProgress({
            stage: 'downloading',
            file,
            downloadedBytes: done,
            totalBytes: total,
            percent: total > 0 ? Math.min(99, Math.round((done / total) * 100)) : 0,
          });
        }
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
    }
    if (total > 0 && done !== total) {
      fs.rmSync(partPath, { force: true });
      throw new Error(`Download of ${file} was incomplete (${done} of ${total} bytes).`);
    }
    onProgress({ stage: 'verifying', file, downloadedBytes: done, totalBytes: total, percent: 100 });
    if (digest && /^sha256:/i.test(digest)) {
      const want = digest.slice(7).toLowerCase();
      const got = hash.digest('hex');
      if (want !== got) {
        fs.rmSync(partPath, { force: true });
        throw new Error(`Checksum mismatch for ${file}; the download was discarded.`);
      }
    }
    fs.renameSync(partPath, destPath);
  }

  /** Download, verify, extract and smoke-test a runtime, then make it the active engine. */
  async install(
    candidate: LlamaRuntimeCandidate,
    onProgress: (p: LlamaRuntimeInstallProgress) => void,
  ): Promise<LlamaRuntimeInfo> {
    if (this.installAbort) throw new Error('A runtime installation is already in progress.');
    const abort = new AbortController();
    this.installAbort = abort;
    const id = runtimeIdFor(candidate);
    const destDir = path.join(this.baseDir, id);
    const tmpDir = path.join(this.baseDir, `.${id}.downloading`);
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.mkdirSync(tmpDir, { recursive: true });

      const mainZip = path.join(tmpDir, candidate.assetName);
      await this.downloadVerified(
        candidate.assetUrl,
        mainZip,
        candidate.assetSize,
        candidate.assetDigest,
        abort.signal,
        onProgress,
      );
      let cudartZip: string | null = null;
      if (candidate.variant === 'cuda' && candidate.cudartUrl && candidate.cudartName) {
        cudartZip = path.join(tmpDir, candidate.cudartName);
        await this.downloadVerified(
          candidate.cudartUrl,
          cudartZip,
          candidate.cudartSize || 0,
          candidate.cudartDigest || null,
          abort.signal,
          onProgress,
        );
      }

      onProgress({ stage: 'extracting', downloadedBytes: 0, totalBytes: 0, percent: 100 });
      fs.rmSync(destDir, { recursive: true, force: true });
      await this.extractZip(mainZip, destDir);
      const exeName = this.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
      const serverPath = findFileRecursive(destDir, exeName);
      if (!serverPath) throw new Error(`${exeName} was not found inside ${candidate.assetName}.`);
      if (cudartZip) {
        // CUDA runtime DLLs must sit next to llama-server.exe.
        await this.extractZip(cudartZip, path.dirname(serverPath));
      }

      onProgress({ stage: 'checking', downloadedBytes: 0, totalBytes: 0, percent: 100 });
      const versionText = await this.probeVersion(serverPath);
      const version = /version\s*:\s*([^\n\r]+)/i.exec(versionText)?.[1]?.trim() ?? null;

      const info: LlamaRuntimeInfo = {
        id,
        tag: candidate.tag,
        variant: candidate.variant,
        cudaVersion: candidate.cudaVersion,
        serverPath,
        installedAt: new Date().toISOString(),
        version,
      };
      const st = this.readState();
      st.installed = [info, ...st.installed.filter((r) => r.id !== id)];
      st.active = id;
      this.writeState(st);
      onProgress({ stage: 'ready', downloadedBytes: 0, totalBytes: 0, percent: 100 });
      return info;
    } catch (err: unknown) {
      const msg = abort.signal.aborted
        ? 'Runtime installation cancelled.'
        : err instanceof Error
          ? err.message
          : String(err);
      onProgress({ stage: 'error', downloadedBytes: 0, totalBytes: 0, percent: 0, error: msg });
      throw new Error(msg);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      this.installAbort = null;
    }
  }

  /** Use a llama-server binary the user already has (advanced / offline installs). */
  async registerCustom(serverPath: string): Promise<LlamaRuntimeInfo> {
    const resolved = path.resolve(serverPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`File not found: ${resolved}`);
    }
    if (!/^llama-server(\.exe)?$/i.test(path.basename(resolved))) {
      throw new Error('Select the llama-server executable (llama-server.exe).');
    }
    const versionText = await this.probeVersion(resolved);
    const version = /version\s*:\s*([^\n\r]+)/i.exec(versionText)?.[1]?.trim() ?? null;
    const id = `custom-${crypto.createHash('sha1').update(resolved.toLowerCase()).digest('hex').slice(0, 10)}`;
    const info: LlamaRuntimeInfo = {
      id,
      tag: version ? `custom ${version.split(' ')[0]}` : 'custom',
      variant: 'custom',
      cudaVersion: null,
      serverPath: resolved,
      installedAt: new Date().toISOString(),
      version,
    };
    const st = this.readState();
    st.installed = [info, ...st.installed.filter((r) => r.id !== id)];
    st.active = id;
    this.writeState(st);
    return info;
  }

  /** Remove an installed runtime. Custom (user-owned) binaries are only unregistered, never deleted. */
  remove(id: string): LlamaRuntimeInfo[] {
    const st = this.readState();
    const hit = st.installed.find((r) => r.id === id);
    if (!hit) return this.listInstalled();
    if (hit.variant !== 'custom') {
      const dir = path.join(this.baseDir, id);
      const rel = path.relative(this.baseDir, dir);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    st.installed = st.installed.filter((r) => r.id !== id);
    if (st.active === id) st.active = st.installed[0]?.id ?? null;
    this.writeState(st);
    return this.listInstalled();
  }

  static describeHost(): string {
    return `${os.platform()}-${os.arch()}`;
  }
}
