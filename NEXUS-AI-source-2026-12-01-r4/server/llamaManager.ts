import { ChildProcess, execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { DEFAULT_LLAMA_CONFIG } from '../src/data/nexusSeed';
import { LlamaRuntimeConfig, LlamaServerStatus } from '../src/types/nexus';
import { parseSseLines, sanitizeLlamaConfig } from '../src/utils/nexusLogic';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CONFIG_DIR = path.resolve(__dirname, '..', '.nexus-models');
const LLAMA_CONFIG_FILE = path.join(CONFIG_DIR, 'llama-config.json');

export interface OpenAiToolDef {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface OpenAiChatMessage {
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

export interface LlamaStreamChunkResult {
  content: string;
  toolCalls: Array<{
    id: string;
    name: string;
    argumentsJson: string;
  }>;
  finishReason?: string | null;
}

interface HardwareSnapshot {
  cudaAvailable: boolean;
  gpuName: string | null;
  vramMb: number | null;
  cpuThreads: number;
  totalRamMb: number;
  checkedAt: number;
}

class LlamaManager {
  private config: LlamaRuntimeConfig = { ...DEFAULT_LLAMA_CONFIG };
  private proc: ChildProcess | null = null;
  private activeModelId: string | null = null;
  private activeModelPath: string | null = null;
  private activeModelName: string | null = null;
  private lastError: string | null = null;
  private stderrTail = '';
  private hardwareCache: HardwareSnapshot | null = null;

  constructor() {
    this.loadConfigFromDisk();
  }

  private loadConfigFromDisk(): void {
    try {
      if (fs.existsSync(LLAMA_CONFIG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(LLAMA_CONFIG_FILE, 'utf-8')) as Partial<LlamaRuntimeConfig>;
        this.config = sanitizeLlamaConfig(raw);
      }
    } catch {
      this.config = { ...DEFAULT_LLAMA_CONFIG };
    }
  }

  getConfig(): LlamaRuntimeConfig {
    return { ...this.config };
  }

  updateConfig(partial: Partial<LlamaRuntimeConfig>): LlamaRuntimeConfig {
    this.config = sanitizeLlamaConfig({ ...this.config, ...partial });
    try {
      if (!fs.existsSync(CONFIG_DIR)) {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
      }
      fs.writeFileSync(LLAMA_CONFIG_FILE, JSON.stringify(this.config, null, 2), 'utf-8');
    } catch {
      // ignore write errors
    }
    return this.getConfig();
  }

  getBaseUrl(): string {
    return `http://${this.config.host}:${this.config.port}`;
  }

  async detectHardware(force = false): Promise<Omit<HardwareSnapshot, 'checkedAt'>> {
    if (!force && this.hardwareCache && Date.now() - this.hardwareCache.checkedAt < 20000) {
      return {
        cudaAvailable: this.hardwareCache.cudaAvailable,
        gpuName: this.hardwareCache.gpuName,
        vramMb: this.hardwareCache.vramMb,
        cpuThreads: this.hardwareCache.cpuThreads,
        totalRamMb: this.hardwareCache.totalRamMb,
      };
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
        { timeout: 2500 },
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

    this.hardwareCache = {
      cudaAvailable,
      gpuName,
      vramMb,
      cpuThreads,
      totalRamMb,
      checkedAt: Date.now(),
    };

    return { cudaAvailable, gpuName, vramMb, cpuThreads, totalRamMb };
  }

  async resolveBinaryPath(): Promise<string | null> {
    const candidates: string[] = [];
    if (this.config.binaryPath) candidates.push(this.config.binaryPath);
    if (process.env.LLAMA_SERVER_BIN) candidates.push(process.env.LLAMA_SERVER_BIN);

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }

    const binNames = process.platform === 'win32'
      ? ['llama-server.exe', 'llama-server']
      : ['llama-server'];

    for (const bin of binNames) {
      try {
        const locator = process.platform === 'win32' ? 'where' : 'which';
        const { stdout } = await execFileAsync(locator, [bin], { timeout: 2000 });
        const found = stdout.trim().split(/\r?\n/)[0]?.trim();
        if (found && fs.existsSync(found)) {
          return found;
        }
      } catch {
        // continue checking
      }
    }

    return null;
  }

  async probeRunningServer(): Promise<{
    reachable: boolean;
    modelName: string | null;
    statusText?: string;
  }> {
    const baseUrl = this.getBaseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    try {
      const healthResp = await fetch(`${baseUrl}/health`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      if (!healthResp.ok && healthResp.status !== 503) {
        return { reachable: false, modelName: null };
      }

      const ct = (healthResp.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('application/json')) {
        return { reachable: false, modelName: null };
      }

      let healthJson: { status?: unknown; error?: unknown } | null = null;
      try {
        healthJson = (await healthResp.json()) as { status?: unknown; error?: unknown };
      } catch {
        return { reachable: false, modelName: null };
      }
      if (!healthJson || (typeof healthJson.status !== 'string' && !healthJson.error)) {
        return { reachable: false, modelName: null };
      }

      let modelName: string | null = this.activeModelName;
      try {
        const modelsResp = await fetch(`${baseUrl}/v1/models`, {
          signal: controller.signal,
          headers: { Accept: 'application/json' },
        });
        if (modelsResp.ok && (modelsResp.headers.get('content-type') || '').includes('application/json')) {
          const json = (await modelsResp.json()) as {
            data?: Array<{ id?: string }>;
            models?: Array<{ name?: string; model?: string }>;
          };
          modelName =
            json?.data?.[0]?.id ||
            json?.models?.[0]?.name ||
            json?.models?.[0]?.model ||
            modelName;
        }
      } catch {
        // fallback to activeModelName
      }

      return {
        reachable: true,
        modelName,
        statusText: typeof healthJson.status === 'string' ? healthJson.status : undefined,
      };
    } catch {
      return { reachable: false, modelName: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async getStatus(): Promise<LlamaServerStatus> {
    const [hw, binPath, probe] = await Promise.all([
      this.detectHardware(),
      this.resolveBinaryPath(),
      this.probeRunningServer(),
    ]);

    const managedRunning = Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null);

    return {
      running: probe.reachable || managedRunning,
      managedByNexus: managedRunning,
      detectedExternal: probe.reachable && !managedRunning,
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
      binaryFound: Boolean(binPath),
      binaryPath: binPath,
      lastError: this.lastError,
    };
  }

  async stopServer(): Promise<LlamaServerStatus> {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.activeModelId = null;
    this.activeModelPath = null;
    this.activeModelName = null;
    this.lastError = null;
    return this.getStatus();
  }

  async startServer(params: {
    modelPath: string;
    modelId?: string;
    modelName?: string;
    config?: Partial<LlamaRuntimeConfig>;
  }): Promise<LlamaServerStatus> {
    if (params.config) {
      this.updateConfig(params.config);
    }
    const resolvedModelPath = path.resolve(params.modelPath.trim());
    if (!fs.existsSync(resolvedModelPath)) {
      throw new Error(`GGUF model file not found: "${resolvedModelPath}"`);
    }

    const binPath = await this.resolveBinaryPath();
    if (!binPath) {
      throw new Error(
        'llama-server binary not found in PATH or configured path. Install llama.cpp (llama-server) or configure its executable path, or run llama-server externally and click Detect.',
      );
    }

    await this.stopServer();
    this.stderrTail = '';
    this.lastError = null;

    const hw = await this.detectHardware();
    const effectiveGpuLayers = hw.cudaAvailable ? this.config.gpuLayers : 0;

    const args = [
      '-m',
      resolvedModelPath,
      '--host',
      this.config.host,
      '--port',
      String(this.config.port),
      '-c',
      String(this.config.contextSize),
      '-ngl',
      String(effectiveGpuLayers),
      '-t',
      String(this.config.threads),
    ];

    if (this.config.flashAttention) {
      args.push('--flash-attn');
    }

    const proc = spawn(binPath, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    this.proc = proc;
    this.activeModelId = params.modelId || null;
    this.activeModelPath = resolvedModelPath;
    this.activeModelName = params.modelName || path.basename(resolvedModelPath);

    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf-8')).slice(-1600);
    });
    proc.stdout.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf-8')).slice(-1600);
    });
    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
        if (code && code !== 0) {
          this.lastError = `llama-server exited with code ${code}: ${this.stderrTail.slice(-220)}`;
        }
      }
    });

    // Wait for /health readiness up to 35s
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      if (this.proc !== proc) {
        throw new Error(this.lastError || 'llama-server terminated during startup.');
      }
      const probe = await this.probeRunningServer();
      if (probe.reachable) {
        return this.getStatus();
      }
      await new Promise((r) => setTimeout(r, 400));
    }

    throw new Error(
      `Timed out waiting for llama-server on ${this.getBaseUrl()}. ${this.stderrTail.slice(-180)}`,
    );
  }

  async streamLlamaCompletion(params: {
    messages: OpenAiChatMessage[];
    tools?: OpenAiToolDef[];
    model?: string;
    signal?: AbortSignal;
    onToken: (delta: string) => void;
  }): Promise<LlamaStreamChunkResult> {
    const baseUrl = this.getBaseUrl();
    const payload: Record<string, unknown> = {
      model: params.model || this.activeModelName || 'local-gguf',
      messages: params.messages,
      stream: true,
      temperature: this.config.temperature,
      top_p: this.config.topP,
      top_k: this.config.topK,
      repeat_penalty: this.config.repeatPenalty,
      max_tokens: this.config.maxTokens,
    };

    if (params.tools && params.tools.length > 0) {
      payload.tools = params.tools;
      payload.tool_choice = 'auto';
    }

    const resp = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal: params.signal,
    });

    if (!resp.ok || !resp.body) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(
        `llama-server returned HTTP ${resp.status}${errBody ? `: ${errBody.slice(0, 200)}` : ''}`,
      );
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let carry = '';
    let content = '';
    let finishReason: string | null = null;
    const toolAcc = new Map<number, { id: string; name: string; argumentsJson: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        const parsed = parseSseLines(carry, text);
        carry = parsed.rest;

        for (const ev of parsed.events) {
          const dataStr = ev.data.trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          let json: {
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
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

          const choice = json.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) {
            finishReason = choice.finish_reason;
          }

          const deltaText = choice.delta?.content;
          if (typeof deltaText === 'string' && deltaText.length > 0) {
            content += deltaText;
            params.onToken(deltaText);
          }

          if (Array.isArray(choice.delta?.tool_calls)) {
            for (const tc of choice.delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0;
              const existing = toolAcc.get(idx) || {
                id: tc.id || `call_${idx}_${Date.now()}`,
                name: '',
                argumentsJson: '',
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.argumentsJson += tc.function.arguments;
              toolAcc.set(idx, existing);
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    return {
      content,
      toolCalls: Array.from(toolAcc.values()).filter((t) => t.name.length > 0),
      finishReason,
    };
  }
}

export const llamaManager = new LlamaManager();
