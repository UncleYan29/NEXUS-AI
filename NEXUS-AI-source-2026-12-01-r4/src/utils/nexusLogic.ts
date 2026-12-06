import { AVAILABLE_MODELS, DEFAULT_LLAMA_CONFIG } from '../data/nexusSeed';
import {
  ActiveModelDescriptor,
  InstalledExternalModel,
  LiveActivityState,
  LiveActivityStep,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpTransport,
  NexusCapabilities,
  NexusMcpServer,
  NexusMessage,
  NexusThread,
} from '../types/nexus';

export function clampPercent(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function sanitizeCapabilities(caps: Partial<NexusCapabilities>): NexusCapabilities {
  return {
    creativity: clampPercent(caps.creativity ?? 82),
    reasoning: clampPercent(caps.reasoning ?? 90),
    context: clampPercent(caps.context ?? 88),
    multimodal: clampPercent(caps.multimodal ?? 79),
  };
}

export function computeOverlayCssVars(
  glassTransparency: number,
  glassBlurPx: number,
): Record<string, string> {
  // glassTransparency: 10 (ultra clear transparent overlay) -> 92 (deep matte opaque overlay)
  const pct = clampNumber(glassTransparency, 10, 92, 48);
  const t = (pct - 10) / 82; // 0..1
  const panelAlpha = Number((0.12 + t * 0.78).toFixed(3));
  const surfaceAlpha = Number((0.18 + t * 0.76).toFixed(3));
  const cardAlpha = Number((0.16 + t * 0.78).toFixed(3));
  const softAlpha = Number((0.1 + t * 0.68).toFixed(3));
  const blur = Math.round(clampNumber(glassBlurPx, 0, 24, 12));

  return {
    '--nexus-panel-alpha': String(panelAlpha),
    '--nexus-surface-alpha': String(surfaceAlpha),
    '--nexus-card-alpha': String(cardAlpha),
    '--nexus-soft-alpha': String(softAlpha),
    '--nexus-blur': `${blur}px`,
  };
}

export function sanitizeLlamaConfig(raw: Partial<LlamaRuntimeConfig>): LlamaRuntimeConfig {
  return {
    binaryPath: typeof raw.binaryPath === 'string' ? raw.binaryPath.trim() : DEFAULT_LLAMA_CONFIG.binaryPath,
    host: typeof raw.host === 'string' && raw.host.trim() ? raw.host.trim() : DEFAULT_LLAMA_CONFIG.host,
    port: Math.round(clampNumber(Number(raw.port), 1, 65535, DEFAULT_LLAMA_CONFIG.port)),
    gpuLayers: Math.round(clampNumber(Number(raw.gpuLayers), -1, 999, DEFAULT_LLAMA_CONFIG.gpuLayers)),
    contextSize: Math.round(clampNumber(Number(raw.contextSize), 256, 131072, DEFAULT_LLAMA_CONFIG.contextSize)),
    temperature: Number(clampNumber(Number(raw.temperature), 0, 2, DEFAULT_LLAMA_CONFIG.temperature).toFixed(2)),
    topP: Number(clampNumber(Number(raw.topP), 0.05, 1, DEFAULT_LLAMA_CONFIG.topP).toFixed(2)),
    topK: Math.round(clampNumber(Number(raw.topK), 0, 200, DEFAULT_LLAMA_CONFIG.topK)),
    repeatPenalty: Number(clampNumber(Number(raw.repeatPenalty), 0.5, 2.5, DEFAULT_LLAMA_CONFIG.repeatPenalty).toFixed(2)),
    maxTokens: Math.round(clampNumber(Number(raw.maxTokens), 16, 32768, DEFAULT_LLAMA_CONFIG.maxTokens)),
    threads: Math.round(clampNumber(Number(raw.threads), 1, 128, DEFAULT_LLAMA_CONFIG.threads)),
    flashAttention: typeof raw.flashAttention === 'boolean' ? raw.flashAttention : DEFAULT_LLAMA_CONFIG.flashAttention,
    thinking: raw.thinking === 'off' || raw.thinking === 'on' || raw.thinking === 'limited' ? raw.thinking : DEFAULT_LLAMA_CONFIG.thinking,
    thinkingBudget: Math.round(clampNumber(Number(raw.thinkingBudget), 128, 32768, DEFAULT_LLAMA_CONFIG.thinkingBudget)),
  };
}

export function parseGgufHeaderBuffer(
  bytes: Uint8Array,
): { valid: true; version: number; tensorCount: number; kvCount: number } | { valid: false; error: string } {
  if (!bytes || bytes.byteLength < 24) {
    return { valid: false, error: 'File too small to be a valid GGUF header (< 24 bytes).' };
  }
  // Magic bytes "GGUF" = 0x47, 0x47, 0x55, 0x46
  if (bytes[0] !== 0x47 || bytes[1] !== 0x47 || bytes[2] !== 0x55 || bytes[3] !== 0x46) {
    return { valid: false, error: 'Invalid magic bytes: expected GGUF header.' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version < 1 || version > 10) {
    return { valid: false, error: `Unsupported GGUF version (${version}).` };
  }
  const tensorLo = view.getUint32(8, true);
  const tensorHi = view.getUint32(12, true);
  const kvLo = view.getUint32(16, true);
  const kvHi = view.getUint32(20, true);
  const tensorCount = tensorHi * 2 ** 32 + tensorLo;
  const kvCount = kvHi * 2 ** 32 + kvLo;
  return { valid: true, version, tensorCount, kvCount };
}

export type GgufInspectionResult =
  | {
      valid: true;
      version: number;
      tensorCount: number;
      kvCount: number;
      arch: string | null;
      modelName: string | null;
      hasTokenizer: boolean;
    }
  | { valid: false; error: string };

const GGUF_SCALAR_SIZES: Record<number, number> = {
  0: 1, // UINT8
  1: 1, // INT8
  2: 2, // UINT16
  3: 2, // INT16
  4: 4, // UINT32
  5: 4, // INT32
  6: 4, // FLOAT32
  7: 1, // BOOL
  10: 8, // UINT64
  11: 8, // INT64
  12: 8, // FLOAT64
};

export function inspectGgufMetadata(bytes: Uint8Array): GgufInspectionResult {
  const base = parseGgufHeaderBuffer(bytes);
  if (!base.valid) return base;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let offset = 24;

  const readU32 = (): number | null => {
    if (offset + 4 > bytes.byteLength) return null;
    const val = view.getUint32(offset, true);
    offset += 4;
    return val;
  };

  const readU64 = (): number | null => {
    if (offset + 8 > bytes.byteLength) return null;
    const lo = view.getUint32(offset, true);
    const hi = view.getUint32(offset + 4, true);
    offset += 8;
    return hi * 2 ** 32 + lo;
  };

  const readString = (capture: boolean): string | null => {
    const len = readU64();
    if (len === null || len > 16 * 1024 * 1024 || offset + len > bytes.byteLength) {
      return null;
    }
    const str = capture ? decoder.decode(bytes.subarray(offset, offset + len)) : '';
    offset += len;
    return str;
  };

  const skipValue = (vType: number, captureString: boolean): string | null | undefined => {
    if (vType === 8) {
      // STRING
      const s = readString(captureString);
      return s === null ? undefined : s;
    }
    if (vType === 9) {
      // ARRAY
      const elemType = readU32();
      const count = readU64();
      if (elemType === null || count === null) return undefined;
      const fixedSize = GGUF_SCALAR_SIZES[elemType];
      if (fixedSize !== undefined) {
        const total = fixedSize * count;
        if (offset + total > bytes.byteLength) return undefined;
        offset += total;
        return null;
      }
      if (count > 2_000_000) return undefined;
      for (let i = 0; i < count; i++) {
        if (skipValue(elemType, false) === undefined) return undefined;
      }
      return null;
    }
    const scalarSize = GGUF_SCALAR_SIZES[vType];
    if (scalarSize === undefined || offset + scalarSize > bytes.byteLength) {
      return undefined;
    }
    offset += scalarSize;
    return null;
  };

  let arch: string | null = null;
  let modelName: string | null = null;
  let hasTokenizer = false;

  const limit = Math.min(base.kvCount, 4096);
  for (let i = 0; i < limit; i++) {
    const key = readString(true);
    if (key === null) break;
    const vType = readU32();
    if (vType === null) break;

    if (key.startsWith('tokenizer.')) {
      hasTokenizer = true;
    }
    const needString = key === 'general.architecture' || key === 'general.name';
    const val = skipValue(vType, needString);
    if (val === undefined) break;

    if (key === 'general.architecture' && typeof val === 'string') {
      arch = val;
    } else if (key === 'general.name' && typeof val === 'string') {
      modelName = val;
    }

    if (arch && modelName && hasTokenizer) break;
  }

  return {
    valid: true,
    version: base.version,
    tensorCount: base.tensorCount,
    kvCount: base.kvCount,
    arch,
    modelName,
    hasTokenizer,
  };
}

export function recommendLlamaOffload(params: {
  modelSizeBytes?: number | null;
  vramMb?: number | null;
  totalRamMb?: number | null;
  cudaAvailable: boolean;
  defaultGpuLayers?: number;
  defaultContextSize?: number;
}): {
  gpuLayers: number;
  contextSize: number;
  mode: 'full-gpu' | 'hybrid-offload' | 'cpu-only';
  note: string;
} {
  const defaultNgl = params.defaultGpuLayers ?? 35;
  const defaultCtx = params.defaultContextSize ?? 4096;

  if (!params.cudaAvailable || !params.vramMb || params.vramMb <= 0) {
    return {
      gpuLayers: 0,
      contextSize: Math.min(defaultCtx, 4096),
      mode: 'cpu-only',
      note: 'CPU fallback active (CUDA GPU not detected).',
    };
  }

  const sizeMb = params.modelSizeBytes && params.modelSizeBytes > 0
    ? params.modelSizeBytes / (1024 * 1024)
    : 4500;
  // Reserve ~1.4 GB VRAM for CUDA runtime + KV cache
  const usableVramMb = Math.max(512, params.vramMb - 1400);

  if (sizeMb <= usableVramMb) {
    const roomy = usableVramMb - sizeMb >= 2500;
    return {
      gpuLayers: 99,
      contextSize: roomy ? Math.max(defaultCtx, 8192) : Math.max(defaultCtx, 4096),
      mode: 'full-gpu',
      note: `Full GPU offload recommended (${Math.round(sizeMb)} MB weights fit in ${params.vramMb} MB VRAM).`,
    };
  }

  const ratio = Math.max(0.15, Math.min(0.92, usableVramMb / sizeMb));
  const estLayers = Math.max(6, Math.round(ratio * Math.max(32, defaultNgl)));
  return {
    gpuLayers: estLayers,
    contextSize: Math.min(defaultCtx, 4096),
    mode: 'hybrid-offload',
    note: `Partial hybrid offload (~${estLayers} GPU layers) prevents VRAM overflow on ${params.vramMb} MB GPU.`,
  };
}

export function validateMcpToolArgs(
  inputSchema: Record<string, unknown> | undefined,
  args: Record<string, unknown> | undefined,
): { valid: true } | { valid: false; errorText: string; missing: string[] } {
  const schema = inputSchema && typeof inputSchema === 'object' ? inputSchema : {};
  const required = Array.isArray(schema.required)
    ? schema.required.filter((r): r is string => typeof r === 'string')
    : [];
  if (required.length === 0) return { valid: true };

  const safeArgs = args && typeof args === 'object' ? args : {};
  const missing = required.filter((key) => {
    const val = safeArgs[key];
    return val === undefined || val === null || (typeof val === 'string' && val.trim() === '');
  });

  if (missing.length === 0) return { valid: true };

  const props =
    schema.properties && typeof schema.properties === 'object'
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  const paramDocs = Object.entries(props)
    .map(([name, info]) => {
      const reqMark = required.includes(name) ? ' (required)' : ' (optional)';
      const t = typeof info?.type === 'string' ? info.type : 'any';
      const desc = typeof info?.description === 'string' ? `: ${info.description}` : '';
      return `  - ${name}: ${t}${reqMark}${desc}`;
    })
    .join('\n');

  return {
    valid: false,
    missing,
    errorText: `Missing required parameter(s): ${missing.join(', ')}.\nExpected parameters:\n${paramDocs || `  - Required: ${required.join(', ')}`}`,
  };
}

/**
 * Split a command line into tokens. With `windowsPaths` (default on Windows) a backslash is
 * a normal path character, so "C:\\tools\\server.py" survives intact.
 */
export function parseShellArgsString(
  raw: string,
  windowsPaths = typeof process !== 'undefined' && process.platform === 'win32',
): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'" && !windowsPaths) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export interface NormalizableChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: unknown[];
  tool_call_id?: string;
  name?: string;
}

/**
 * Make a message list acceptable to strict chat templates (Gemma, Mistral, Llama...):
 * one leading system message, no empty turns, user/assistant alternating, conversation
 * starting with a user turn. Tool-call and tool-result messages are kept untouched.
 */
export function normalizeChatMessages<T extends NormalizableChatMessage>(messages: T[]): T[] {
  const systemParts: string[] = [];
  const rest: T[] = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system') {
      if (typeof m.content === 'string' && m.content.trim()) systemParts.push(m.content.trim());
      continue;
    }
    const hasTools = Array.isArray(m.tool_calls) && m.tool_calls.length > 0;
    const text = typeof m.content === 'string' ? m.content : '';
    if ((m.role === 'user' || m.role === 'assistant') && !hasTools && !text.trim()) continue;
    const prev = rest[rest.length - 1];
    const prevHasTools = prev && Array.isArray(prev.tool_calls) && prev.tool_calls.length > 0;
    if (
      prev &&
      prev.role === m.role &&
      (m.role === 'user' || m.role === 'assistant') &&
      !hasTools &&
      !prevHasTools
    ) {
      const merged = { ...prev, content: `${prev.content ?? ''}\n\n${text}`.trim() } as T;
      rest[rest.length - 1] = merged;
      continue;
    }
    rest.push({ ...m });
  }
  while (rest.length > 0 && rest[0].role !== 'user') rest.shift();
  const out: T[] = [];
  if (systemParts.length > 0) {
    out.push({ role: 'system', content: systemParts.join('\n\n') } as T);
  }
  return out.concat(rest);
}

/** Strip Electron's "Error invoking remote method 'x': Error: " wrapper from IPC errors. */
export function cleanIpcError(message: string): string {
  return String(message || '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(Error:\s*)+/i, '')
    .trim();
}

/** Parse the CONTEXT_OVERFLOW marker raised by the engine controller. */
export function parseContextOverflow(message: string): { needed: number; available: number } | null {
  const m = /CONTEXT_OVERFLOW (\d+) (\d+)/.exec(message || '');
  return m ? { needed: Number(m[1]), available: Number(m[2]) } : null;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

export function parseSseLines(
  carryBuffer: string,
  chunkText: string,
): { events: Array<{ event: string; data: string }>; rest: string } {
  const combined = carryBuffer + chunkText;
  const normalized = combined.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const rest = blocks.pop() ?? '';
  const events: Array<{ event: string; data: string }> = [];

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: dataLines.join('\n') });
    }
  }
  return { events, rest };
}

export function filterThreadsByQuery(threads: NexusThread[], query: string): NexusThread[] {
  const q = query.trim().toLowerCase();
  if (!q) return threads;
  return threads.filter(
    (thread) =>
      thread.title.toLowerCase().includes(q) ||
      thread.subtitle.toLowerCase().includes(q) ||
      thread.messages.some((m) => m.content.toLowerCase().includes(q)),
  );
}

export function deleteThreadById(
  threads: NexusThread[],
  threadId: string,
  currentActiveId: string | null,
): { threads: NexusThread[]; nextActiveThreadId: string | null } {
  const idx = threads.findIndex((t) => t.id === threadId);
  if (idx === -1) {
    return { threads, nextActiveThreadId: currentActiveId };
  }
  const remaining = threads.filter((t) => t.id !== threadId);
  if (remaining.length === 0) {
    return { threads: [], nextActiveThreadId: null };
  }
  if (currentActiveId && currentActiveId !== threadId && remaining.some((t) => t.id === currentActiveId)) {
    return { threads: remaining, nextActiveThreadId: currentActiveId };
  }
  const fallbackIndex = Math.min(idx, remaining.length - 1);
  return {
    threads: remaining,
    nextActiveThreadId: remaining[fallbackIndex].id,
  };
}

export function deleteMessageById(
  messages: NexusMessage[],
  messageId: string,
): NexusMessage[] {
  return messages.filter((m) => m.id !== messageId);
}

export function clearThreadMessages(
  threads: NexusThread[],
  threadId: string,
): NexusThread[] {
  return threads.map((t) => (t.id === threadId ? { ...t, messages: [] } : t));
}

export function validateMessageInput(raw: string): {
  valid: boolean;
  trimmed: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, trimmed: '', error: 'Please type a message before sending.' };
  }
  // No length cap: the model's context size is the real limit, and an over-long message
  // gets the context-overflow message with the option to raise the context.
  return { valid: true, trimmed };
}

export function toggleMessageFeedback(
  messages: NexusMessage[],
  messageId: string,
  vote: 'up' | 'down',
): NexusMessage[] {
  return messages.map((msg) => {
    if (msg.id !== messageId) return msg;
    const nextFeedback = msg.feedback === vote ? null : vote;
    return { ...msg, feedback: nextFeedback };
  });
}

function fmtSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  return ms < 1000 ? `${(ms / 1000).toFixed(2)}s` : `${(ms / 1000).toFixed(1)}s`;
}

/**
 * Live Activity rows built only from real engine data: prompt-processing time, tool calls,
 * generation time and speed as reported by llama-server, and the engine's actual state.
 */
export function deriveActivitySteps(
  activity: LiveActivityState,
  engine?: Pick<LlamaServerStatus, 'running' | 'phase' | 'binaryFound' | 'lastError'> | null,
): LiveActivityStep[] {
  const p = activity.phase;
  const busy = (phases: LiveActivityState['phase'][]) => phases.includes(p);

  const input: LiveActivityStep = {
    id: 'input',
    label: 'PROCESSING INPUT...',
    statusText: busy(['processing-prompt', 'starting-engine']) ? '…' : fmtSeconds(activity.promptMs),
    done: activity.promptMs !== null,
  };
  const tools: LiveActivityStep = {
    id: 'tools',
    label: p === 'tool' && activity.activeTool ? `RUNNING ${activity.activeTool.toUpperCase()}...` : 'CALLING TOOLS...',
    statusText:
      p === 'tool' ? '…' : activity.toolCalls > 0 ? `${activity.toolCalls}× ${fmtSeconds(activity.toolMs)}` : '—',
    done: activity.toolCalls > 0 && p !== 'tool',
  };
  const synth: LiveActivityStep = {
    id: 'synth',
    label: 'SYNTHESIZING RESPONSE...',
    statusText: p === 'generating' ? '…' : fmtSeconds(activity.generateMs),
    done: activity.generateMs !== null && p !== 'generating',
  };
  const speed: LiveActivityStep = {
    id: 'speed',
    label: 'GENERATION SPEED',
    statusText: activity.tokensPerSecond ? `${activity.tokensPerSecond.toFixed(1)} t/s` : '—',
    done: Boolean(activity.tokensPerSecond),
  };

  let ready: LiveActivityStep;
  if (p === 'error') {
    ready = { id: 'ready', label: 'ERROR', statusText: 'ERR', done: false };
  } else if (p === 'stopped') {
    ready = { id: 'ready', label: 'STOPPED BY USER', statusText: '■', done: false };
  } else if (p === 'starting-engine' || engine?.phase === 'loading' || engine?.phase === 'starting') {
    ready = { id: 'ready', label: 'LOADING MODEL...', statusText: '…', done: false };
  } else if (busy(['processing-prompt', 'generating', 'tool'])) {
    ready = { id: 'ready', label: 'WORKING', statusText: '…', done: false };
  } else if (engine && !engine.binaryFound) {
    ready = { id: 'ready', label: 'ENGINE NOT INSTALLED', statusText: '!', done: false };
  } else if (engine?.running) {
    ready = { id: 'ready', label: 'READY', statusText: '✓', done: true };
  } else {
    ready = { id: 'ready', label: 'NO MODEL LOADED', statusText: '—', done: false };
  }
  return [input, tools, synth, speed, ready];
}

const ALLOWED_DOWNLOAD_HOSTS = ['huggingface.co', 'civitai.com', 'civitai.red'];

export function validateExternalDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_DOWNLOAD_HOSTS.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`),
    );
  } catch {
    return false;
  }
}

export function validateMcpServerInput(
  name: string,
  transport: McpTransport,
  endpoint: string,
): { valid: boolean; error?: string } {
  const cleanName = name.trim();
  const cleanEndpoint = endpoint.trim();
  if (!cleanName) {
    return { valid: false, error: 'Server name is required.' };
  }
  if (!cleanEndpoint) {
    return { valid: false, error: 'Command or URL endpoint is required.' };
  }
  if (transport === 'sse' || transport === 'http') {
    try {
      const url = new URL(cleanEndpoint);
      const host = url.hostname.toLowerCase();
      const isLocal =
        host === 'localhost' ||
        host === '127.0.0.1' ||
        host === '::1' ||
        host.startsWith('192.168.') ||
        host.startsWith('10.');
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
        return {
          valid: false,
          error: 'Remote MCP endpoints must use HTTPS (or http://localhost / local LAN).',
        };
      }
    } catch {
      return { valid: false, error: 'Enter a valid MCP URL (e.g. https://... or http://127.0.0.1:8080/mcp).' };
    }
  }
  return { valid: true };
}

export function toggleMcpServerById(servers: NexusMcpServer[], id: string): NexusMcpServer[] {
  return servers.map((srv) => {
    if (srv.id !== id) return srv;
    const nextEnabled = !srv.enabled;
    return {
      ...srv,
      enabled: nextEnabled,
      status: nextEnabled ? 'connected' : 'standby',
    };
  });
}

export function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count < 0) return '0';
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(Math.round(count));
}

export function resolveActiveModelDescriptor(
  activeModelId: string,
  installedModels: InstalledExternalModel[],
): ActiveModelDescriptor {
  if (activeModelId.startsWith('cloud:')) {
    const rest = activeModelId.slice(6);
    const model = rest.slice(rest.indexOf(':') + 1);
    return { id: activeModelId, name: model || 'Cloud model', provider: 'cloud', version: 'CLOUD API' };
  }
  if (activeModelId === 'llamacpp:active') {
    return {
      id: 'llamacpp:active',
      name: 'Local model',
      provider: 'llamacpp',
      version: 'LLAMA.CPP · LOCAL',
      modelType: 'GGUF',
      isGguf: true,
    };
  }
  const builtIn = AVAILABLE_MODELS.find((m) => m.id === activeModelId);
  if (builtIn) {
    return {
      id: builtIn.id,
      name: builtIn.name,
      provider: 'nexus',
      version: builtIn.version,
    };
  }
  const external = installedModels.find((m) => m.id === activeModelId);
  if (external) {
    const isGguf = Boolean(external.isLocalGguf || external.format === 'gguf' || external.fileName.toLowerCase().endsWith('.gguf'));
    const providerTag =
      isGguf
        ? 'GGUF'
        : external.provider === 'huggingface'
          ? 'HF'
          : external.provider === 'civitai_red'
            ? 'CIVIT.RED'
            : 'CIVITAI';
    return {
      id: external.id,
      name: external.name,
      provider: isGguf ? 'llamacpp' : external.provider,
      version: `${providerTag} · ${external.modelType}`,
      modelType: external.modelType,
      baseModel: external.baseModel,
      repoUrl: external.repoUrl,
      isGguf,
      localFilePath: external.localFilePath,
    };
  }
  return {
    id: 'llamacpp:active',
    name: 'Local model',
    provider: 'llamacpp',
    version: 'LLAMA.CPP · LOCAL',
    modelType: 'GGUF',
    isGguf: true,
  };
}

export function formatShortTime(date = new Date()): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function formatCoordinates(lat: number, lon: number): { latText: string; lonText: string } {
  const safeLat = Number.isFinite(lat) ? Math.max(-90, Math.min(90, lat)) : 0;
  const safeLon = Number.isFinite(lon) ? Math.max(-180, Math.min(180, lon)) : 0;
  const latDir = safeLat >= 0 ? 'N' : 'S';
  const lonDir = safeLon >= 0 ? 'E' : 'W';
  return {
    latText: `${Math.abs(safeLat).toFixed(3)}° ${latDir}`,
    lonText: `${Math.abs(safeLon).toFixed(3)}° ${lonDir}`,
  };
}

export function parseCoordinatePair(
  latRaw: string,
  lonRaw: string,
): { valid: boolean; lat?: number; lon?: number; error?: string } {
  const lat = Number(latRaw.trim());
  const lon = Number(lonRaw.trim());
  if (!latRaw.trim() || !lonRaw.trim() || Number.isNaN(lat) || Number.isNaN(lon)) {
    return { valid: false, error: 'Enter numeric latitude and longitude coordinates.' };
  }
  if (lat < -90 || lat > 90) {
    return { valid: false, error: 'Latitude must be between -90 and 90.' };
  }
  if (lon < -180 || lon > 180) {
    return { valid: false, error: 'Longitude must be between -180 and 180.' };
  }
  return { valid: true, lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) };
}

export function describeWeatherCode(code: number): string {
  if (code === 0) return 'Clear Sky';
  if (code >= 1 && code <= 3) return 'Partly Cloudy';
  if (code === 45 || code === 48) return 'Atmospheric Mist';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'Rain';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow';
  if (code >= 95) return 'Thunderstorm';
  return 'Nominal';
}

/**
 * Why a local model file can't be used for text chat, or null when it can.
 * Uses the GGUF `general.architecture` when known and falls back to the file name.
 */
const NON_CHAT_ARCH = /(asr|whisper|tts|vocoder|wavtokenizer|clip|mmproj|bert|t5encoder|yue|xcodec|snac)/i;
const NON_CHAT_NAME = /(\basr\b|[-_.]asr[-_.]|whisper|\btts\b|[-_.]tts[-_.]|mmproj|vocoder|embed|reranker|\byue\b|[-_]yue[-_])/i;

export function chatModelBlockReason(model: {
  fileName?: string;
  name?: string;
  ggufMeta?: { arch?: string | null } | null;
  splitMissing?: string[];
}): string | null {
  if (model.splitMissing && model.splitMissing.length > 0) {
    return `${model.splitMissing.length} of its split parts are missing (${model.splitMissing.join(', ')}); open Models and click "Download missing parts"`;
  }
  const arch = model.ggufMeta?.arch?.trim() || '';
  if (arch && NON_CHAT_ARCH.test(arch)) return `model type "${arch}" is not a chat model`;
  const label = `${model.fileName ?? ''} ${model.name ?? ''}`;
  if (!arch && NON_CHAT_NAME.test(label)) return 'looks like a speech, vision-projector or embedding model, not a chat model';
  return null;
}

export function isLocalGgufFile(model: { isLocalGguf?: boolean; format?: string; fileName?: string; localFilePath?: string }): boolean {
  return Boolean(
    model.isLocalGguf ||
      model.format === 'gguf' ||
      (model.fileName ?? '').toLowerCase().endsWith('.gguf') ||
      (model.localFilePath ?? '').toLowerCase().endsWith('.gguf'),
  );
}

export interface TextToolCall {
  name: string;
  argumentsJson: string;
  /** The text span the call was written in, so it can be removed from the reply. */
  raw: string;
}

/**
 * Some models (or chat templates without tool support) write a tool call as plain text instead of
 * a real tool call, e.g. a ```json block with {"name": ..., "arguments": {...}} or <tool_call>…</tool_call>.
 * Returns the calls found, in order. Only objects shaped like a tool call are returned.
 */
export function extractTextToolCalls(content: string): TextToolCall[] {
  if (!content || content.indexOf('{') < 0) return [];
  const out: TextToolCall[] = [];
  const seen = new Set<string>();
  const consider = (raw: string, jsonText: string) => {
    let obj: unknown;
    try {
      obj = JSON.parse(jsonText.trim());
    } catch {
      return;
    }
    // llama.cpp "generic" format: {"tool_call": {...}} or {"tool_calls": [...]}.
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      const o = obj as Record<string, unknown>;
      if (o.tool_call && typeof o.tool_call === 'object') obj = o.tool_call;
      else if (Array.isArray(o.tool_calls)) obj = o.tool_calls;
    }
    const list = Array.isArray(obj) ? obj : [obj];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const fn = (rec.function && typeof rec.function === 'object' ? rec.function : rec) as Record<string, unknown>;
      const name = typeof fn.name === 'string' ? fn.name.trim() : typeof rec.tool === 'string' ? (rec.tool as string).trim() : '';
      const args = fn.arguments ?? fn.parameters ?? rec.args ?? rec.input;
      if (!name || !/^[A-Za-z0-9_.:-]{1,80}$/.test(name)) continue;
      if (args === undefined || (typeof args !== 'object' && typeof args !== 'string')) continue;
      const argumentsJson = typeof args === 'string' ? args : JSON.stringify(args);
      const key = `${name}|${argumentsJson}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name, argumentsJson, raw });
    }
  };
  // 1) <tool_call> … </tool_call> (Qwen/Hermes style)
  for (const m of content.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi)) consider(m[0], m[1]);
  // 2) fenced code blocks
  for (const m of content.matchAll(/```(?:json|tool_call|tool)?\s*\n([\s\S]*?)```/gi)) consider(m[0], m[1]);
  // 3) a reply that is only a JSON object
  if (out.length === 0) {
    const t = content.trim();
    if (t.startsWith('{') && t.endsWith('}')) consider(content, t);
  }
  return out;
}
