import { ChildProcess, execFile, spawn, spawnSync } from 'child_process';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { splitGgufProblem } from '../core/ggufSplit';
import path from 'path';
import { promisify } from 'util';
import { DEFAULT_LLAMA_CONFIG } from '../../src/data/nexusSeed';
import type {
  LensToken,
  LlamaGenerationTimings,
  LlamaRuntimeInstallProgress,
  LlamaRuntimeConfig,
  LlamaServerStatus,
} from '../../src/types/nexus';
import { normalizeChatMessages, parseSseLines, sanitizeLlamaConfig } from '../../src/utils/nexusLogic';
import type { RuntimeManager } from '../core/runtimeManager';
import {
  buildContrastPairs,
  chatMlPrompt,
  clampScale,
  controlVectorArgs,
  escapeForPromptFile,
  MindSliderStore,
  parseGeneratorProgress,
  type MindSlider,
} from '../core/mindSliders';
import { assertNonEmptyString } from '../security';

const execFileAsync = promisify(execFile);

export interface LlamaChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface LlamaStreamDoneResult {
  requestId: string;
  content: string;
  reasoning: string;
  toolCalls: Array<{
    id: string;
    name: string;
    argumentsJson: string;
  }>;
  finishReason?: string | null;
  timings: LlamaGenerationTimings | null;
  firstTokenMs: number | null;
  lens: LensToken[];
}

export type LlamaTokenKind = 'content' | 'reasoning';

interface HardwareSnapshot {
  cudaAvailable: boolean;
  gpuName: string | null;
  vramMb: number | null;
  cpuThreads: number;
  totalRamMb: number;
  binaryFound: boolean;
  binaryPath: string | null;
  checkedAt: number;
}

/** What a given llama-server build accepts, read once from its own `--help`. */
export interface LlamaServerCaps {
  flashAttn: 'value' | 'bare' | 'none';
  jinja: boolean;
  /** Build accepts `-ngl auto` (fits layers to free VRAM). */
  nglAuto: boolean;
  /** `--control-vector-scaled` takes `FNAME:SCALE,...` (newer) instead of `FNAME SCALE` (older). */
  cvecColon?: boolean;
}

export function parseLlamaServerHelp(helpText: string): LlamaServerCaps {
  const t = helpText || '';
  let flashAttn: LlamaServerCaps['flashAttn'] = 'none';
  if (/--flash-attn\s*(\[|\{|<|FA\b)[^\n]*\b(on|auto)\b/i.test(t)) flashAttn = 'value';
  else if (/--flash-attn\b/i.test(t)) flashAttn = 'bare';
  return {
    flashAttn,
    jinja: /--jinja\b/.test(t),
    nglAuto: /n-gpu-layers\s+N[\s\S]{0,240}'auto'/.test(t),
    cvecColon: /--control-vector-scaled\s+FNAME:SCALE/.test(t),
  };
}

/** Build the llama-server command line from config + what this binary supports. */
export function buildLlamaServerArgs(params: {
  modelPath: string;
  host: string;
  port: number;
  config: LlamaRuntimeConfig;
  gpuLayers: number;
  caps: LlamaServerCaps;
  /** Mind Sliders: control vectors to load with the model. */
  controlVectors?: Array<{ file: string; scale: number }>;
}): string[] {
  const { config, caps } = params;
  const args = [
    '-m',
    params.modelPath,
    '--host',
    params.host,
    '--port',
    String(params.port),
    '-c',
    String(config.contextSize),
    '-t',
    String(config.threads),
  ];
  if (params.gpuLayers >= 0) {
    args.push('-ngl', String(params.gpuLayers));
  } else if (!caps.nglAuto) {
    // Older builds default to CPU only; "all layers" is the closest match to auto.
    args.push('-ngl', '999');
  }
  if (caps.flashAttn === 'value') {
    args.push('--flash-attn', config.flashAttention ? 'auto' : 'off');
  } else if (caps.flashAttn === 'bare' && config.flashAttention) {
    args.push('--flash-attn');
  }
  if (caps.jinja) {
    // Required for OpenAI-style tool calling (MCP tools) and correct chat templates.
    args.push('--jinja');
  }
  if (params.controlVectors?.length) {
    args.push(...controlVectorArgs(params.controlVectors, caps.cvecColon !== false));
  }
  return args;
}

async function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, host);
  });
}

function killProcessTreeSync(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // already gone
  }
}

export class ElectronLlamaController {
  private configFile: string;
  private config: LlamaRuntimeConfig = { ...DEFAULT_LLAMA_CONFIG };
  private proc: ChildProcess | null = null;
  private activePort: number | null = null;
  private phase: NonNullable<LlamaServerStatus['phase']> = 'stopped';
  private activeModelId: string | null = null;
  private activeModelPath: string | null = null;
  private activeModelName: string | null = null;
  private lastError: string | null = null;
  private logTail = '';
  private gpuLayersOffloaded: number | null = null;
  private gpuLayersTotal: number | null = null;
  private allocatedContext: number | null = null;
  /** Context size the running server was started with (what the user asked for). */
  private startedContextSize: number | null = null;
  private lastStart: { modelPath: string; modelId: string | null; modelName: string | null } | null = null;
  readonly mind: MindSliderStore;
  private lastArgs: string[] = [];
  /** Command-line arguments of the last engine start (diagnostics). */
  getLastArgs(): string[] {
    return [...this.lastArgs];
  }
  private hardwareCache: HardwareSnapshot | null = null;
  private capsCache = new Map<string, LlamaServerCaps>();
  private abortMap = new Map<string, AbortController>();
  private runtime: RuntimeManager | null;

  constructor(userDataDir: string, runtime: RuntimeManager | null = null) {
    this.mind = new MindSliderStore(userDataDir);
    fs.mkdirSync(userDataDir, { recursive: true });
    this.configFile = path.join(userDataDir, 'llama-config.json');
    try {
      fs.mkdirSync(path.join(userDataDir, 'logs'), { recursive: true });
      this.logFile = path.join(userDataDir, 'logs', 'llama-server.log');
    } catch {
      this.logFile = null;
    }
    this.runtime = runtime;
    this.loadConfigFromDisk();
  }

  getRuntimeManager(): RuntimeManager | null {
    return this.runtime;
  }

  private loadConfigFromDisk(): void {
    try {
      if (fs.existsSync(this.configFile)) {
        const raw = JSON.parse(fs.readFileSync(this.configFile, 'utf-8')) as Partial<LlamaRuntimeConfig> & {
          _v?: number;
        };
        const cfg = sanitizeLlamaConfig(raw);
        // One-time upgrade of settings saved by older NEXUS versions: their defaults
        // (4096 context, 35 fixed GPU layers) are too small for tool use on current engines.
        const v = raw._v ?? 1;
        if (v < 3) {
          if (v < 2 && cfg.contextSize <= 4096) cfg.contextSize = DEFAULT_LLAMA_CONFIG.contextSize;
          if (v < 2 && cfg.gpuLayers === 35) cfg.gpuLayers = DEFAULT_LLAMA_CONFIG.gpuLayers;
          // Old default reply cap (1024) cut reasoning models off before they could act.
          if (cfg.maxTokens <= 1024) cfg.maxTokens = DEFAULT_LLAMA_CONFIG.maxTokens;
          this.config = cfg;
          this.saveConfig();
          return;
        }
        this.config = cfg;
      }
    } catch {
      this.config = { ...DEFAULT_LLAMA_CONFIG };
    }
  }

  private saveConfig(): void {
    try {
      fs.writeFileSync(this.configFile, JSON.stringify({ ...this.config, _v: 3 }, null, 2), 'utf-8');
    } catch {
      // ignore write errors
    }
  }

  getConfig(): LlamaRuntimeConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<LlamaRuntimeConfig>): LlamaRuntimeConfig {
    this.config = sanitizeLlamaConfig({ ...this.config, ...partial });
    this.saveConfig();
    return this.getConfig();
  }

  getBaseUrl(): string {
    return `http://${this.config.host}:${this.activePort ?? this.config.port}`;
  }

  async resolveBinaryPath(): Promise<string | null> {
    if (this.config.binaryPath && fs.existsSync(this.config.binaryPath)) return this.config.binaryPath;
    const managed = this.runtime?.getActive();
    if (managed && fs.existsSync(managed.serverPath)) return managed.serverPath;
    if (process.env.LLAMA_SERVER_BIN && fs.existsSync(process.env.LLAMA_SERVER_BIN)) {
      return process.env.LLAMA_SERVER_BIN;
    }
    const binNames =
      process.platform === 'win32' ? ['llama-server.exe', 'llama-server'] : ['llama-server'];
    const locator = process.platform === 'win32' ? 'where' : 'which';
    for (const bin of binNames) {
      try {
        const { stdout } = await execFileAsync(locator, [bin], { timeout: 2000, windowsHide: true });
        const found = stdout.trim().split(/\r?\n/)[0]?.trim();
        if (found && fs.existsSync(found)) return found;
      } catch {
        // continue checking
      }
    }
    return null;
  }

  async getServerCaps(binPath: string): Promise<LlamaServerCaps> {
    let key = binPath;
    try {
      key = `${binPath}:${fs.statSync(binPath).mtimeMs}`;
    } catch {
      // keep path-only key
    }
    const cached = this.capsCache.get(key);
    if (cached) return cached;
    let text = '';
    try {
      const { stdout, stderr } = await execFileAsync(binPath, ['--help'], {
        timeout: 20_000,
        windowsHide: true,
        cwd: path.dirname(binPath),
        maxBuffer: 8 * 1024 * 1024,
      });
      text = `${stdout}\n${stderr}`;
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string };
      text = `${e.stdout || ''}\n${e.stderr || ''}`;
    }
    // Unknown help output: assume a current build (value-style -fa, --jinja available).
    const caps = text.trim() ? parseLlamaServerHelp(text) : { flashAttn: 'value' as const, jinja: true, nglAuto: true };
    this.capsCache.set(key, caps);
    return caps;
  }

  async detectHardware(force = false): Promise<Omit<HardwareSnapshot, 'checkedAt'>> {
    if (!force && this.hardwareCache && Date.now() - this.hardwareCache.checkedAt < 20000) {
      const { checkedAt: _ignore, ...rest } = this.hardwareCache;
      return rest;
    }

    const cpuThreads = Math.max(1, os.cpus().length);
    const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));
    let cudaAvailable = false;
    let gpuName: string | null = null;
    let vramMb: number | null = null;

    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
        { timeout: 2500, windowsHide: true },
      );
      const firstLine = stdout.trim().split('\n')[0];
      if (firstLine) {
        const [namePart, memPart] = firstLine.split(',').map((s) => s.trim());
        if (namePart) {
          cudaAvailable = true;
          gpuName = namePart;
          const parsedMem = Number(memPart);
          vramMb = Number.isFinite(parsedMem) ? parsedMem : null;
        }
      }
    } catch {
      cudaAvailable = false;
    }

    const binaryPath = await this.resolveBinaryPath();
    this.hardwareCache = {
      cudaAvailable,
      gpuName,
      vramMb,
      cpuThreads,
      totalRamMb,
      binaryFound: Boolean(binaryPath),
      binaryPath,
      checkedAt: Date.now(),
    };
    const { checkedAt: _c, ...snapshot } = this.hardwareCache;
    return snapshot;
  }

  /**
   * Probe /health. Returns `ready` only when the model is fully loaded (HTTP 200).
   * While loading, llama-server answers 503 with a JSON error, which is `reachable` but not ready.
   */
  async probeServer(baseUrl = this.getBaseUrl()): Promise<{
    reachable: boolean;
    ready: boolean;
    modelName: string | null;
  }> {
    try {
      const healthResp = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(1500),
        headers: { Accept: 'application/json' },
      });
      const ct = (healthResp.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) return { reachable: false, ready: false, modelName: null };
      const json = (await healthResp.json().catch(() => null)) as { status?: unknown; error?: unknown } | null;
      if (!json || (typeof json.status !== 'string' && !json.error)) {
        return { reachable: false, ready: false, modelName: null };
      }
      const ready = healthResp.status === 200 && (json.status === 'ok' || json.status === 'no slot available');
      let modelName = this.activeModelName;
      if (ready) {
        try {
          const mResp = await fetch(`${baseUrl}/v1/models`, {
            signal: AbortSignal.timeout(1500),
            headers: { Accept: 'application/json' },
          });
          if (mResp.ok) {
            const mj = (await mResp.json()) as { data?: Array<{ id?: string }> };
            modelName = this.activeModelName || mj?.data?.[0]?.id || null;
          }
        } catch {
          // keep activeModelName
        }
      }
      return { reachable: true, ready, modelName };
    } catch {
      return { reachable: false, ready: false, modelName: null };
    }
  }

  /** Back-compat for older callers/tests. */
  async probeRunningServer(): Promise<{ reachable: boolean; modelName: string | null }> {
    const p = await this.probeServer();
    return { reachable: p.ready, modelName: p.modelName };
  }

  private isManagedRunning(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && !this.proc.killed);
  }

  async getStatus(forceDetect = false): Promise<LlamaServerStatus> {
    const [hw, probe] = await Promise.all([this.detectHardware(forceDetect), this.probeServer()]);
    const managedRunning = this.isManagedRunning();
    let phase = this.phase;
    if (managedRunning) phase = probe.ready ? 'ready' : 'loading';
    else if (probe.ready) phase = 'ready';
    else if (phase !== 'error') phase = 'stopped';
    return {
      running: probe.ready,
      managedByNexus: managedRunning,
      detectedExternal: probe.ready && !managedRunning,
      pid: this.proc?.pid ?? null,
      url: this.getBaseUrl(),
      activeModelId: this.activeModelId,
      activeModelPath: this.activeModelPath,
      activeModelName: probe.modelName || this.activeModelName,
      cudaAvailable: hw.cudaAvailable,
      gpuName: hw.gpuName,
      vramMb: hw.vramMb,
      cpuThreads: hw.cpuThreads,
      totalRamMb: hw.totalRamMb,
      binaryFound: hw.binaryFound,
      binaryPath: hw.binaryPath,
      lastError: this.lastError,
      phase,
      gpuLayersOffloaded: this.gpuLayersOffloaded,
      gpuLayersTotal: this.gpuLayersTotal,
      contextSize: this.allocatedContext ?? this.config.contextSize,
      requestedContextSize: this.startedContextSize,
      runtime: this.runtime?.getActive() ?? null,
    };
  }

  stopServerSync(): void {
    for (const ctrl of this.abortMap.values()) ctrl.abort();
    this.abortMap.clear();
    if (this.proc) {
      const pid = this.proc.pid;
      if (this.proc.exitCode === null) killProcessTreeSync(pid);
      this.proc = null;
    }
    this.activePort = null;
    this.phase = 'stopped';
    this.activeModelId = null;
    this.activeModelPath = null;
    this.activeModelName = null;
    this.gpuLayersOffloaded = null;
    this.gpuLayersTotal = null;
    this.allocatedContext = null;
    this.lastError = null;
  }

  async stopServer(): Promise<LlamaServerStatus> {
    this.stopServerSync();
    return this.getStatus();
  }

  private logFile: string | null = null;

  getLogTail(maxChars = 3000): string {
    return this.logTail.slice(-maxChars);
  }

  private parseLog(chunk: string): void {
    this.logTail = (this.logTail + chunk).slice(-4000);
    // Keep the engine's own output on disk (logs/llama-server.log) for diagnosing problems.
    if (this.logFile) {
      try {
        if (fs.existsSync(this.logFile) && fs.statSync(this.logFile).size > 5 * 1024 * 1024) {
          fs.renameSync(this.logFile, `${this.logFile}.old`);
        }
        fs.appendFileSync(this.logFile, chunk);
      } catch {
        // logging must never break the engine
      }
    }
    const off = /offloaded\s+(\d+)\s*\/\s*(\d+)\s+layers to GPU/i.exec(chunk);
    if (off) {
      this.gpuLayersOffloaded = Number(off[1]);
      this.gpuLayersTotal = Number(off[2]);
    }
    const ctx = /\bn_ctx(?:_slot)?\s*=\s*(\d+)/.exec(chunk);
    if (ctx) this.allocatedContext = Number(ctx[1]);
  }

  async startServer(params: {
    modelPath: string;
    modelId?: string | null;
    modelName?: string | null;
    config?: Partial<LlamaRuntimeConfig>;
  }): Promise<LlamaServerStatus> {
    if (params.config) this.updateConfig(params.config);
    const resolvedModelPath = path.resolve(assertNonEmptyString(params.modelPath, 'modelPath', 1024));
    const splitProblem = splitGgufProblem(resolvedModelPath);
    if (splitProblem) {
      this.lastError = splitProblem;
      throw new Error(splitProblem);
    }
    if (!fs.existsSync(resolvedModelPath) || !fs.statSync(resolvedModelPath).isFile()) {
      throw new Error(`GGUF model file not found: "${resolvedModelPath}"`);
    }

    const binPath = await this.resolveBinaryPath();
    if (!binPath) {
      throw new Error(
        'The NEXUS AI engine is not installed yet. Open Models → Runtime and click "Install engine".',
      );
    }

    this.stopServerSync();
    this.logTail = '';
    this.phase = 'starting';

    // Never talk to some other program that happens to own the configured port.
    let port = this.config.port;
    if (!(await isPortFree(this.config.host, port))) {
      port = 0;
      for (let p = this.config.port + 1; p <= this.config.port + 40; p++) {
        if (await isPortFree(this.config.host, p)) {
          port = p;
          break;
        }
      }
      if (!port) throw new Error(`No free port near ${this.config.port} to start the engine.`);
    }

    const caps = await this.getServerCaps(binPath);
    const variant = this.runtime?.getActive()?.serverPath === binPath ? this.runtime?.getActive()?.variant : null;
    const gpuLayers = variant === 'cpu' ? 0 : this.config.gpuLayers;
    this.startedContextSize = this.config.contextSize;
    const args = buildLlamaServerArgs({
      modelPath: resolvedModelPath,
      host: this.config.host,
      port,
      config: this.config,
      gpuLayers,
      caps,
      controlVectors: this.mind.activeVectors(resolvedModelPath).filter((v) => fs.existsSync(v.file)),
    });
    this.lastStart = { modelPath: resolvedModelPath, modelId: params.modelId ?? null, modelName: params.modelName ?? null };
    this.lastArgs = args;
    this.parseLog(`[nexus] starting engine: ${path.basename(binPath)} ${args.join(' ')}\n`);

    const proc = spawn(binPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      cwd: path.dirname(binPath),
    });
    this.proc = proc;
    this.activePort = port;
    this.phase = 'loading';
    this.activeModelId = params.modelId || null;
    this.activeModelPath = resolvedModelPath;
    this.activeModelName = params.modelName || path.basename(resolvedModelPath);

    proc.stderr?.on('data', (chunk: Buffer) => this.parseLog(chunk.toString('utf-8')));
    proc.stdout?.on('data', (chunk: Buffer) => this.parseLog(chunk.toString('utf-8')));
    proc.on('error', (err) => {
      if (this.proc === proc) this.lastError = `Failed to start llama-server: ${err.message}`;
    });
    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
        this.phase = 'error';
        const tail = this.logTail
          .split(/\r?\n/)
          .filter((l) => /error|fail|unable|invalid|out of memory/i.test(l))
          .slice(-3)
          .join(' | ');
        const dll = code === 3221225781 || code === -1073741515;
        const arch = /unknown model architecture:\s*'([^']+)'/i.exec(this.logTail)?.[1];
        const oom = /out of memory|cudaMalloc failed|failed to allocate|unable to allocate/i.test(this.logTail);
        const loadFail = /failed to load model/i.test(this.logTail);
        const file = this.activeModelPath ? path.basename(this.activeModelPath) : 'this model';
        this.lastError = dll
          ? 'Engine could not start: a required DLL is missing (CUDA or Visual C++ runtime). Reinstall the engine or update the NVIDIA driver.'
          : arch
            ? `"${file}" can't be used for chat: its model type "${arch}" isn't supported by the llama.cpp engine. It may be a non-text model (for example YuE is a music model). Pick a chat/instruct GGUF instead.`
            : oom
              ? `Not enough memory to load "${file}". In Models → Engine settings lower Context Size, or choose a smaller quantization (e.g. Q4_K_M).`
              : loadFail
                ? `The engine couldn't load "${file}". The file may be incomplete, not a text-chat model, or need a newer engine (Models → Check for builds).`
                : `llama-server exited with code ${code}${tail ? `: ${tail}` : ''}`;
      }
    });

    // Large models can take minutes to load from disk; wait for /health = 200.
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      if (this.proc !== proc) {
        throw new Error(this.lastError || 'llama-server terminated during startup.');
      }
      const probe = await this.probeServer(`http://${this.config.host}:${port}`);
      if (probe.ready) {
        this.phase = 'ready';
        return this.getStatus();
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    this.stopServerSync();
    throw new Error(`Timed out waiting for the model to load on port ${port}.`);
  }

  // ---------------------------------------------------------------- Mind Sliders
  /** Path of llama-cvector-generator next to the engine binary, if this build ships it. */
  async resolveCvectorGenerator(): Promise<string | null> {
    const bin = await this.resolveBinaryPath();
    if (!bin) return null;
    const name = process.platform === 'win32' ? 'llama-cvector-generator.exe' : 'llama-cvector-generator';
    const p = path.join(path.dirname(bin), name);
    if (fs.existsSync(p)) return p;
    // Official Windows engine packages don't include it (built with GGML_BACKEND_DL), so NEXUS ships
    // its own CPU build: <app>/resources/bin when packaged, ./resources/bin in development.
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    for (const dir of [resources ? path.join(resources, 'bin') : '', path.join(process.cwd(), 'resources', 'bin')]) {
      if (dir && fs.existsSync(path.join(dir, name))) return path.join(dir, name);
    }
    return null;
  }

  /**
   * Free the GPU for another engine (image/video/music). Returns a function that loads the same
   * model again, or null when no model was running.
   */
  async suspendForMedia(): Promise<(() => Promise<void>) | null> {
    if (!this.proc || !this.lastStart) return null;
    const again = { ...this.lastStart };
    this.stopServerSync();
    return async () => {
      await this.startServer(again);
    };
  }

  /** Reload the current model so changed slider strengths take effect. */
  async reloadWithSliders(): Promise<LlamaServerStatus> {
    if (!this.lastStart) return this.getStatus();
    if (!this.proc) return this.getStatus();
    return this.startServer({ ...this.lastStart });
  }

  /**
   * Compute a new slider for the loaded model: format contrast prompts with the model's own chat
   * template (via the running server), free the GPU, run cvector-generator, reload with the vector.
   */
  async createMindSlider(
    input: { name: string; positive: string; negative: string },
    onProgress: (p: { stage: 'formatting' | 'computing' | 'reloading'; done?: number; total?: number }) => void,
  ): Promise<MindSlider> {
    const name = assertNonEmptyString(input.name, 'name', 60);
    const positive = assertNonEmptyString(input.positive, 'positive', 300);
    const negative = assertNonEmptyString(input.negative, 'negative', 300);
    if (!this.proc || !this.lastStart || this.phase !== 'ready') {
      throw new Error('Load a model first: a slider is computed for the model that is running.');
    }
    const generator = await this.resolveCvectorGenerator();
    if (!generator) {
      throw new Error(
        'The control-vector generator is missing from this NEXUS installation. Reinstall NEXUS AI.',
      );
    }
    const model = this.lastStart;
    const base = this.getBaseUrl();
    onProgress({ stage: 'formatting' });
    const pairs = buildContrastPairs(positive, negative);
    const fmt = async (system: string, user: string, prefix: string): Promise<string> => {
      try {
        const r = await fetch(`${base}/apply-template`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
          signal: AbortSignal.timeout(15_000),
        });
        const j = (await r.json()) as { prompt?: string };
        if (r.ok && typeof j.prompt === 'string' && j.prompt) return j.prompt + prefix;
      } catch {
        // fall through
      }
      return chatMlPrompt(system, user, prefix);
    };
    const posLines: string[] = [];
    const negLines: string[] = [];
    for (const pr of pairs) {
      posLines.push(escapeForPromptFile(await fmt(pr.positive.system, pr.positive.user, pr.positive.prefix)));
      negLines.push(escapeForPromptFile(await fmt(pr.negative.system, pr.negative.user, pr.negative.prefix)));
    }
    const { id, file } = this.mind.newVectorPath();
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cvec-'));
    const posFile = path.join(work, 'positive.txt');
    const negFile = path.join(work, 'negative.txt');
    fs.writeFileSync(posFile, posLines.join('\n') + '\n', 'utf-8');
    fs.writeFileSync(negFile, negLines.join('\n') + '\n', 'utf-8');

    // Free VRAM: the generator loads its own copy of the model.
    this.stopServerSync();
    onProgress({ stage: 'computing', done: 0, total: pairs.length });
    const gpu = this.config.gpuLayers < 0 ? 999 : this.config.gpuLayers;
    const args = [
      '-m', model.modelPath,
      '--positive-file', posFile,
      '--negative-file', negFile,
      '-o', file,
      '--method', 'mean',
      '-c', '1024',
      '-ngl', String(gpu),
      // The bundled generator is CPU-only: use every core but one.
      '-t', String(Math.max(1, os.cpus().length - 1)),
    ];
    let log = '';
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(generator, args, { cwd: path.dirname(generator), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => {
          killProcessTreeSync(proc.pid);
          reject(new Error('Computing the slider took too long (15 min).'));
        }, 15 * 60_000);
        const onData = (b: Buffer) => {
          const t = b.toString('utf-8');
          log = (log + t).slice(-8000);
          for (const line of t.split(/\r?\n/)) {
            const pg = parseGeneratorProgress(line);
            if (pg) onProgress({ stage: 'computing', done: pg.done, total: pg.total });
          }
        };
        proc.stdout?.on('data', onData);
        proc.stderr?.on('data', onData);
        proc.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        proc.on('exit', (code) => {
          clearTimeout(timer);
          if (code === 0 && fs.existsSync(file)) resolve();
          else {
            const why = log.split(/\r?\n/).filter((l) => /error|fail|unable/i.test(l)).slice(-2).join(' | ');
            reject(new Error(`Slider computation failed (code ${code})${why ? `: ${why}` : ''}`));
          }
        });
      });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }

    const slider: MindSlider = {
      id,
      name,
      positive,
      negative,
      modelPath: model.modelPath,
      file,
      scale: 0.5,
      createdAt: new Date().toISOString(),
    };
    this.mind.add(slider);
    onProgress({ stage: 'reloading' });
    await this.startServer({ ...model });
    return slider;
  }

  setMindSliderScale(id: string, scale: unknown): MindSlider | null {
    return this.mind.setScale(assertNonEmptyString(id, 'id', 64), clampScale(scale));
  }

  stopGeneration(requestId: string): boolean {
    const cleanId = assertNonEmptyString(requestId, 'requestId', 128);
    const ctrl = this.abortMap.get(cleanId);
    if (!ctrl) return false;
    ctrl.abort();
    this.abortMap.delete(cleanId);
    return true;
  }

  async streamChat(params: {
    requestId: string;
    messages: LlamaChatMessage[];
    tools?: Array<Record<string, unknown>> | null;
    onToken: (delta: string, kind: LlamaTokenKind, lens?: LensToken) => void;
    /** Thought Lens: ask for per-token probabilities (the engine allows it only without tools). */
    logprobs?: boolean;
    /** Continue an assistant reply that starts with this text (used to fork from a word). */
    prefill?: string;
    thinkingOverride?: 'off';
  }): Promise<LlamaStreamDoneResult> {
    const cleanRequestId = assertNonEmptyString(params.requestId, 'requestId', 128);
    const existing = this.abortMap.get(cleanRequestId);
    if (existing) existing.abort();
    const abort = new AbortController();
    this.abortMap.set(cleanRequestId, abort);

    const baseMessages = normalizeChatMessages(params.messages);
    const payload: Record<string, unknown> = {
      model: this.activeModelName || 'local-gguf',
      messages:
        typeof params.prefill === 'string' && params.prefill.length > 0
          ? [...baseMessages, { role: 'assistant', content: params.prefill }]
          : baseMessages,
      stream: true,
      cache_prompt: true,
      temperature: this.config.temperature,
      top_p: this.config.topP,
      top_k: this.config.topK,
      repeat_penalty: this.config.repeatPenalty,
      max_tokens: this.config.maxTokens,
    };

    // Thinking control (ignored by models without a thinking phase and by older engines).
    if (this.config.thinking === 'off' || params.thinkingOverride === 'off') {
      payload.chat_template_kwargs = { enable_thinking: false };
      payload.thinking_budget_tokens = 0;
    } else if (this.config.thinking === 'limited') {
      payload.thinking_budget_tokens = this.config.thinkingBudget;
      payload.reasoning_budget_message = 'Enough thinking; I will act now.';
    }

    if (Array.isArray(params.tools) && params.tools.length > 0) {
      payload.tools = params.tools;
      payload.tool_choice = 'auto';
      payload.parallel_tool_calls = true;
    } else if (params.logprobs) {
      payload.logprobs = true;
      payload.top_logprobs = 4;
    }
    const lens: LensToken[] = [];

    const started = Date.now();
    let firstTokenMs: number | null = null;
    let content = '';
    let reasoning = '';
    let finishReason: string | null = null;
    let timings: LlamaGenerationTimings | null = null;
    const toolAcc = new Map<number, { id: string; name: string; argumentsJson: string }>();

    try {
      const resp = await fetch(`${this.getBaseUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify(payload),
        signal: abort.signal,
      });

      if (!resp.ok || !resp.body) {
        const errBody = await resp.text().catch(() => '');
        let msg = errBody.slice(0, 300);
        try {
          const j = JSON.parse(errBody) as { error?: { message?: string } };
          if (j?.error?.message) msg = j.error.message;
        } catch {
          // keep raw text
        }
        if (resp.status === 503) msg = 'The model is still loading. Try again in a moment.';
        const over = /request \((\d+) tokens\) exceeds the available context size \((\d+) tokens\)/i.exec(msg);
        if (over) {
          // Stable, parseable marker so the chat loop can trim history and retry.
          throw new Error(`CONTEXT_OVERFLOW ${over[1]} ${over[2]}`);
        }
        throw new Error(`Engine error (HTTP ${resp.status})${msg ? `: ${msg}` : ''}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let carry = '';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const parsed = parseSseLines(carry, decoder.decode(value, { stream: true }));
          carry = parsed.rest;

          for (const ev of parsed.events) {
            const dataStr = ev.data.trim();
            if (!dataStr || dataStr === '[DONE]') continue;
            let json: {
              error?: { message?: string } | string;
              timings?: {
                prompt_n?: number;
                prompt_ms?: number;
                predicted_n?: number;
                predicted_ms?: number;
                predicted_per_second?: number;
              };
              choices?: Array<{
                finish_reason?: string | null;
                logprobs?: {
                  content?: Array<{
                    token?: string;
                    logprob?: number;
                    top_logprobs?: Array<{ token?: string; logprob?: number }>;
                  }>;
                } | null;
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  tool_calls?: Array<{
                    index?: number;
                    id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
              }>;
            };
            try {
              json = JSON.parse(dataStr);
            } catch {
              continue;
            }
            if (json.error) {
              const m = typeof json.error === 'string' ? json.error : json.error.message;
              throw new Error(`Engine error: ${m || 'unknown error during generation'}`);
            }
            if (json.timings) {
              const t = json.timings;
              timings = {
                promptTokens: Number(t.prompt_n) || 0,
                promptMs: Number(t.prompt_ms) || 0,
                predictedTokens: Number(t.predicted_n) || 0,
                predictedMs: Number(t.predicted_ms) || 0,
                tokensPerSecond: Number(t.predicted_per_second) || 0,
              };
            }
            const choice = json.choices?.[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;

            const r = choice.delta?.reasoning_content;
            if (typeof r === 'string' && r.length > 0) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - started;
              reasoning += r;
              params.onToken(r, 'reasoning');
            }
            const deltaText = choice.delta?.content;
            if (typeof deltaText === 'string' && deltaText.length > 0) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - started;
              content += deltaText;
              let piece: LensToken | undefined;
              const lp = choice.logprobs?.content?.[0];
              if (lp && typeof lp.logprob === 'number') {
                const chosen = (lp.token ?? '').trim();
                piece = {
                  t: deltaText,
                  p: Math.exp(lp.logprob),
                  alts: (lp.top_logprobs ?? [])
                    .filter((a) => typeof a.token === 'string' && typeof a.logprob === 'number' && a.token.trim() !== chosen)
                    .slice(0, 3)
                    .map((a) => ({ t: a.token as string, p: Math.exp(a.logprob as number) })),
                };
                lens.push(piece);
              }
              params.onToken(deltaText, 'content', piece);
            }
            if (Array.isArray(choice.delta?.tool_calls)) {
              if (firstTokenMs === null) firstTokenMs = Date.now() - started;
              for (const tc of choice.delta.tool_calls) {
                const idx = typeof tc.index === 'number' ? tc.index : 0;
                const entry = toolAcc.get(idx) || {
                  id: tc.id || `call_${idx}_${Date.now()}`,
                  name: '',
                  argumentsJson: '',
                };
                if (tc.id) entry.id = tc.id;
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.argumentsJson += tc.function.arguments;
                toolAcc.set(idx, entry);
              }
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
    } catch (err: unknown) {
      if (abort.signal.aborted) throw new Error('Generation stopped by user.');
      throw err;
    } finally {
      this.abortMap.delete(cleanRequestId);
    }

    return {
      requestId: cleanRequestId,
      content,
      reasoning,
      toolCalls: Array.from(toolAcc.values()).filter((t) => t.name.length > 0),
      finishReason,
      timings,
      firstTokenMs,
      lens,
    };
  }
}

export function registerLlamaIpc(
  ipcMain: IpcMain,
  controller: ElectronLlamaController,
  getMainWindow: () => BrowserWindow | null,
  dialog?: Dialog,
): void {
  const send = (channel: string, data: unknown) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  };

  ipcMain.handle('llama:getConfig', () => controller.getConfig());
  ipcMain.handle('llama:updateConfig', (_ev, partial: unknown) => {
    if (!partial || typeof partial !== 'object') {
      throw new Error('Invalid llama.cpp config payload.');
    }
    return controller.updateConfig(partial as Partial<LlamaRuntimeConfig>);
  });
  ipcMain.handle('llama:detectHardware', () => controller.detectHardware(true));
  ipcMain.handle('llama:serverStatus', () => controller.getStatus(false));
  ipcMain.handle('llama:logTail', () => controller.getLogTail());

  // Mind Sliders
  let mindBusy = false;
  ipcMain.handle('mind:list', async () => {
    const st = await controller.getStatus();
    return {
      supported: Boolean(await controller.resolveCvectorGenerator()),
      modelPath: st.activeModelPath ?? null,
      modelName: st.activeModelName ?? null,
      sliders: st.activeModelPath ? controller.mind.list(st.activeModelPath) : [],
      busy: mindBusy,
    };
  });
  ipcMain.handle('mind:create', async (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid slider.');
    if (mindBusy) throw new Error('A slider is already being computed.');
    mindBusy = true;
    try {
      const p = payload as { name?: unknown; positive?: unknown; negative?: unknown };
      return await controller.createMindSlider(
        { name: String(p.name ?? ''), positive: String(p.positive ?? ''), negative: String(p.negative ?? '') },
        (progress) => send('mind-progress', progress),
      );
    } finally {
      mindBusy = false;
    }
  });
  ipcMain.handle('mind:setScale', (_ev, id: unknown, scale: unknown) => controller.setMindSliderScale(String(id), scale));
  ipcMain.handle('mind:remove', (_ev, id: unknown) => controller.mind.remove(String(id)));
  ipcMain.handle('mind:reload', async () => {
    if (mindBusy) throw new Error('A slider is being computed.');
    return controller.reloadWithSliders();
  });
  ipcMain.handle('llama:startServer', async (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid llama:startServer payload.');
    }
    const p = payload as {
      modelPath?: unknown;
      modelId?: string | null;
      modelName?: string | null;
      config?: Partial<LlamaRuntimeConfig>;
    };
    return await controller.startServer({
      modelPath: assertNonEmptyString(p.modelPath, 'modelPath', 1024),
      modelId: typeof p.modelId === 'string' ? p.modelId : null,
      modelName: typeof p.modelName === 'string' ? p.modelName : null,
      config: p.config && typeof p.config === 'object' ? p.config : undefined,
    });
  });
  ipcMain.handle('llama:stopServer', () => controller.stopServer());
  ipcMain.handle('llama:stopGeneration', (_ev, requestId: unknown) =>
    controller.stopGeneration(assertNonEmptyString(requestId, 'requestId', 128)),
  );
  ipcMain.handle('llama:streamChat', async (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid llama:streamChat payload.');
    }
    const p = payload as {
      requestId?: unknown;
      messages?: unknown;
      tools?: unknown;
      logprobs?: unknown;
      prefill?: unknown;
      thinkingOverride?: unknown;
    };
    const requestId = assertNonEmptyString(p.requestId, 'requestId', 128);
    if (!Array.isArray(p.messages)) {
      throw new Error('Invalid llama:streamChat payload: messages must be an array.');
    }
    const messages = (p.messages as unknown[]).filter(
      (m): m is LlamaChatMessage =>
        Boolean(m) &&
        typeof m === 'object' &&
        ['system', 'user', 'assistant', 'tool'].includes(String((m as { role?: unknown }).role)),
    );
    return await controller.streamChat({
      requestId,
      messages,
      tools: Array.isArray(p.tools) ? (p.tools as Array<Record<string, unknown>>) : null,
      logprobs: p.logprobs === true,
      prefill: typeof p.prefill === 'string' ? p.prefill.slice(0, 200_000) : undefined,
      thinkingOverride: p.thinkingOverride === 'off' ? 'off' : undefined,
      onToken: (delta, kind, lens) => send('llama-token', { requestId, delta, kind, lens }),
    });
  });

  // ---- Built-in runtime (engine) management ----
  ipcMain.handle('runtime:list', () => {
    const rm = controller.getRuntimeManager();
    return { installed: rm?.listInstalled() ?? [], active: rm?.getActive() ?? null };
  });
  ipcMain.handle('runtime:candidates', async (_ev, force: unknown) => {
    const rm = controller.getRuntimeManager();
    if (!rm) throw new Error('Runtime manager unavailable.');
    return await rm.listCandidates(Boolean(force));
  });
  ipcMain.handle('runtime:install', async (_ev, assetName: unknown) => {
    const rm = controller.getRuntimeManager();
    if (!rm) throw new Error('Runtime manager unavailable.');
    const name = assertNonEmptyString(assetName, 'assetName', 256);
    const candidates = await rm.listCandidates(false);
    const cand = candidates.find((c) => c.assetName === name);
    if (!cand) throw new Error(`Unknown engine build "${name}". Refresh the list and try again.`);
    controller.stopServerSync();
    return await rm.install(cand, (p: LlamaRuntimeInstallProgress) => send('runtime-progress', p));
  });
  ipcMain.handle('runtime:cancelInstall', () => controller.getRuntimeManager()?.cancelInstall() ?? false);
  ipcMain.handle('runtime:setActive', (_ev, id: unknown) => {
    const rm = controller.getRuntimeManager();
    if (!rm) throw new Error('Runtime manager unavailable.');
    controller.stopServerSync();
    return rm.setActive(assertNonEmptyString(id, 'id', 128));
  });
  ipcMain.handle('runtime:remove', (_ev, id: unknown) => {
    const rm = controller.getRuntimeManager();
    if (!rm) throw new Error('Runtime manager unavailable.');
    controller.stopServerSync();
    return rm.remove(assertNonEmptyString(id, 'id', 128));
  });
  ipcMain.handle('runtime:pickCustom', async () => {
    const rm = controller.getRuntimeManager();
    if (!rm || !dialog) throw new Error('Runtime manager unavailable.');
    const win = getMainWindow();
    const opts: Electron.OpenDialogOptions = {
      title: 'Select llama-server executable',
      properties: ['openFile'],
      filters:
        process.platform === 'win32'
          ? [{ name: 'llama-server', extensions: ['exe'] }]
          : [{ name: 'All files', extensions: ['*'] }],
    };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (res.canceled || res.filePaths.length === 0) return null;
    controller.stopServerSync();
    return await rm.registerCustom(res.filePaths[0]);
  });
}
