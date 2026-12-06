export type NexusNavSection =
  | 'chat'
  | 'explore'
  | 'projects'
  | 'models'
  | 'knowledge'
  | 'tools'
  | 'plugins'
  | 'skills'
  | 'settings';

export type ModelProviderId = 'nexus' | 'llamacpp' | 'huggingface' | 'civitai' | 'civitai_red' | 'cloud';

export type NexusModelId = string;

export interface NexusCapabilities {
  creativity: number;
  reasoning: number;
  context: number;
  multimodal: number;
}

export interface McpToolSchema {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpToolCallTrace {
  id: string;
  serverId: string;
  serverName: string;
  toolName: string;
  args: Record<string, unknown>;
  /** 'skipped': NEXUS declined or couldn't run it and told the model why (not a failure of the app). */
  status: 'running' | 'success' | 'error' | 'skipped';
  resultPreview?: string;
  fullResult?: string;
  durationMs?: number;
  error?: string;
}

/** Thought Lens: one streamed piece of the reply and how sure the model was about it. */
export interface LensToken {
  /** Exact text added to the reply by this step (pieces join to the full reply). */
  t: string;
  /** Probability (0..1) of the token the model actually chose. */
  p: number;
  /** Other tokens it considered at this point, most likely first. */
  alts: Array<{ t: string; p: number }>;
}

export interface MessagePath {
  id: string;
  label: string;
  content: string;
  lens?: LensToken[];
}

export interface NexusMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  feedback?: 'up' | 'down' | null;
  isError?: boolean;
  attachedKnowledge?: string[];
  modelLabel?: string;
  providerUsed?: 'local-llamacpp' | 'gemini-cloud' | 'cloud';
  /** Model's visible thinking (reasoning_content), kept separate from the answer. */
  reasoning?: string;
  timings?: LlamaGenerationTimings;
  /** Thought Lens data for the reply (kept in memory only, not saved to disk). */
  lens?: LensToken[];
  /** Alternative replies forked from a word the model almost chose. Index 0 = original. */
  paths?: MessagePath[];
  activePath?: number;
  toolCalls?: McpToolCallTrace[];
  isStreaming?: boolean;
}

export interface NexusThread {
  id: string;
  title: string;
  subtitle: string;
  dateLabel: string;
  messages: NexusMessage[];
  /** Skill active in this conversation (set with /name in the composer). */
  skillId?: string | null;
}

/**
 * A skill: named, reusable know-how for one kind of task. The model sees only name +
 * description until the skill is used, so many skills cost almost no context.
 */
export interface NexusSkill {
  id: string;
  /** Command name used as /slug in the composer. */
  slug: string;
  name: string;
  /** One line: when to use it (shown to the model for automatic use). */
  description: string;
  /** Full instructions, loaded only when the skill is used. */
  instructions: string;
  /** MCP server ids this skill may use; empty = all enabled servers. */
  allowedServerIds: string[];
  enabled: boolean;
  builtIn?: boolean;
  /** Set when the skill was added by a plugin (removed with it). */
  pluginId?: string;
}

export interface NexusProject {
  id: string;
  name: string;
  domain: string;
  summary: string;
  threadId: string;
}

export interface NexusKnowledgeItem {
  id: string;
  title: string;
  snippet: string;
  enabled: boolean;
}

export interface NexusToolToggle {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
}

export type McpTransport = 'stdio' | 'sse' | 'http';

export interface NexusMcpServer {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  description: string;
  capabilities: string[];
  discoveredTools?: McpToolSchema[];
  enabled: boolean;
  status: 'connected' | 'connecting' | 'standby' | 'error';
  latencyMs?: number;
  pid?: number | null;
  lastError?: string | null;
  isCustom?: boolean;
  /** Per-server tool-call timeout (ms). Long Blender/Unreal jobs need more than the default. */
  timeoutMs?: number;
  /** Set when the server was added by a plugin (managed from the Plugins page). */
  pluginId?: string;
}

export interface NexusAccountProfile {
  displayName: string;
  handle: string;
  role: string;
  sector: string;
  tier: string;
  sessionStatus: 'active' | 'locked';
  customAvatarUrl?: string | null;
}

export interface NexusAppearanceSettings {
  animationsEnabled: boolean;
  glassTransparency: number; // 10 (clear crystal glass) -> 92 (deep matte overlay)
  glassBlurPx: number; // 0 -> 24 px backdrop blur
  streamTelemetry: boolean;
}

export interface LiveActivityStep {
  id: string;
  label: string;
  statusText: string;
  done: boolean;
}

export interface ExternalModelCatalogItem {
  id: string;
  provider: 'huggingface' | 'civitai' | 'civitai_red';
  name: string;
  author: string;
  modelType: string;
  baseModel?: string;
  downloads: number;
  likes: number;
  tags: string[];
  description: string;
  downloadUrl: string;
  repoUrl: string;
  fileName: string;
  sizeLabel: string;
  previewImage?: string | null;
  sourceHost?: string;
}

export interface InstalledExternalModel extends ExternalModelCatalogItem {
  installedAt: string;
  localPath: string;
  localFilePath?: string;
  verifiedBytes?: number;
  sizeBytes?: number;
  format?: 'gguf' | 'safetensors' | 'bin' | 'manifest';
  isLocalGguf?: boolean;
  /** Parts of a split GGUF missing next to part 1 (computed when the library is listed). */
  splitMissing?: string[];
  ggufMeta?: {
    version: number;
    tensorCount: number;
    kvCount: number;
    arch?: string | null;
    modelName?: string | null;
    hasTokenizer?: boolean;
  } | null;
  status: 'ready';
}

export interface ModelDownloadProgress {
  id: string;
  name: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'downloading' | 'verifying' | 'ready' | 'error';
  error?: string;
}

export interface LlamaRuntimeConfig {
  binaryPath: string;
  host: string;
  port: number;
  gpuLayers: number;
  contextSize: number;
  temperature: number;
  topP: number;
  topK: number;
  repeatPenalty: number;
  maxTokens: number;
  threads: number;
  flashAttention: boolean;
  /**
   * Reasoning ("thinking") models: 'limited' caps thinking at thinkingBudget tokens,
   * 'off' asks the model to answer directly, 'on' lets it think without limit.
   */
  thinking: 'limited' | 'off' | 'on';
  thinkingBudget: number;
}

export interface LlamaServerStatus {
  running: boolean;
  managedByNexus: boolean;
  detectedExternal: boolean;
  pid?: number | null;
  url: string;
  activeModelId?: string | null;
  activeModelPath?: string | null;
  activeModelName?: string | null;
  cudaAvailable: boolean;
  gpuName?: string | null;
  vramMb?: number | null;
  cpuThreads: number;
  totalRamMb: number;
  binaryFound: boolean;
  binaryPath?: string | null;
  lastError?: string | null;
  /** Real engine lifecycle phase (stopped -> loading -> ready). */
  phase?: 'stopped' | 'starting' | 'loading' | 'ready' | 'error';
  /** Layers actually offloaded to GPU, parsed from llama-server's own log. */
  gpuLayersOffloaded?: number | null;
  gpuLayersTotal?: number | null;
  /** Context window the server actually allocated (n_ctx). */
  contextSize?: number | null;
  /** Context size the server was started with; differs from config after the user changes it. */
  requestedContextSize?: number | null;
  /** Built-in runtime info (null when using a manually configured binary). */
  runtime?: LlamaRuntimeInfo | null;
}

export type LlamaRuntimeVariant = 'cuda' | 'vulkan' | 'cpu' | 'custom';

export interface LlamaRuntimeInfo {
  id: string;
  tag: string;
  variant: LlamaRuntimeVariant;
  cudaVersion?: string | null;
  serverPath: string;
  installedAt: string;
  version?: string | null;
}

export interface LlamaRuntimeCandidate {
  tag: string;
  variant: Exclude<LlamaRuntimeVariant, 'custom'>;
  cudaVersion: string | null;
  assetName: string;
  assetUrl: string;
  assetSize: number;
  assetDigest: string | null;
  cudartName?: string | null;
  cudartUrl?: string | null;
  cudartSize?: number | null;
  cudartDigest?: string | null;
  recommended?: boolean;
}

export interface LlamaRuntimeInstallProgress {
  stage: 'downloading' | 'verifying' | 'extracting' | 'checking' | 'ready' | 'error';
  file?: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  error?: string;
}

/** Real per-request generation metrics reported by llama-server. */
export interface LlamaGenerationTimings {
  promptTokens: number;
  promptMs: number;
  predictedTokens: number;
  predictedMs: number;
  tokensPerSecond: number;
}

export interface LiveActivityState {
  phase: 'idle' | 'starting-engine' | 'processing-prompt' | 'generating' | 'tool' | 'done' | 'error' | 'stopped';
  startedAt: number | null;
  promptMs: number | null;
  generateMs: number | null;
  tokensPerSecond: number | null;
  promptTokens: number | null;
  totalTokens: number | null;
  toolCalls: number;
  toolMs: number;
  activeTool: string | null;
  error: string | null;
}

export interface ActiveModelDescriptor {
  id: string;
  name: string;
  provider: ModelProviderId;
  version: string;
  modelType?: string;
  baseModel?: string;
  repoUrl?: string;
  isGguf?: boolean;
  localFilePath?: string;
}

export interface BuildReadinessInfo {
  rustConfigured: boolean;
  tauriVersion: string;
  viteConfigured: boolean;
  productName: string;
  identifier: string;
  hasRustToolchain: boolean;
  installedModelsCount: number;
  commands: {
    dev: string;
    buildWeb: string;
    tauriDev: string;
    tauriBuild: string;
  };
}

export interface SectorTelemetryState {
  sectorName: string;
  lat: number;
  lon: number;
  temperatureC: number;
  weatherLabel: string;
  windKmh?: number;
  isLiveSynced: boolean;
  syncToChat: boolean;
  updatedAt?: string;
}

/** Parameters for the local llama.cpp + MCP chat loop (shared by every desktop bridge). */
export interface LocalChatLoopParams {
  requestId: string;
  prompt: string;
  /** Earlier turns only: the new prompt is passed separately and must not be repeated here. */
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  systemPrompt: string;
  knowledgeNotes: string[];
  styleInstructions: string[];
  mcpServers: NexusMcpServer[];
  installedMatch?: InstalledExternalModel;
  llamaConfig: LlamaRuntimeConfig;
  sectorContext?: SectorTelemetryState;
  signal: AbortSignal;
  onMeta: (meta: { providerUsed: 'local-llamacpp' | 'cloud'; modelLabel: string }) => void;
  /** Use a cloud model instead of the local engine. */
  cloud?: { providerId: string; providerName: string; model: string } | null;
  onToken: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  onToolStart: (trace: McpToolCallTrace) => void;
  onToolResult: (trace: McpToolCallTrace) => void;
  onActivity?: (patch: Partial<LiveActivityState>) => void;
  /** Give the model web_search / fetch_webpage tools. */
  webAccess?: boolean;
  /** Skill chosen for this conversation (instructions + allowed MCP servers). */
  activeSkill?: NexusSkill | null;
  /** Enabled skills the model may load by itself with the load_skill tool. */
  availableSkills?: NexusSkill[];
  /** Request per-token probabilities (only possible on steps without tools). */
  lens?: boolean;
  onLens?: (piece: LensToken) => void;
}

export interface LocalChatLoopResult {
  reply: string;
  reasoning: string;
  toolCalls: McpToolCallTrace[];
  modelLabel: string;
  timings: LlamaGenerationTimings | null;
  lens: LensToken[];
  /** True when `reply` must replace the streamed text (e.g. a tool call the model wrote as text was removed). */
  replyIsFinal?: boolean;
}

/** Thought Lens fork request: continue a reply from `prefix` (original text up to a word + the alternative). */
// ---------------------------------------------------------------- Cloud models
export interface CloudProviderInfo {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  hasKey: boolean;
  presetId: string | null;
}

export interface CloudPresetInfo {
  id: string;
  name: string;
  baseUrl: string;
  keyUrl: string;
  suggested: string[];
  note?: string;
}

export interface CloudApi {
  presets: () => Promise<CloudPresetInfo[]>;
  list: () => Promise<{ providers: CloudProviderInfo[]; keystore: boolean }>;
  save: (input: { id?: string; name: string; baseUrl: string; apiKey?: string; models?: string[]; presetId?: string | null }) => Promise<CloudProviderInfo>;
  remove: (id: string) => Promise<boolean>;
  models: (id: string) => Promise<string[]>;
  stop: (requestId: string) => Promise<boolean>;
  streamChat: (payload: {
    requestId: string;
    providerId: string;
    model: string;
    messages: Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>> | null;
    temperature?: number;
    maxTokens?: number;
  }) => Promise<{
    content: string;
    reasoning: string;
    toolCalls: Array<{ id: string; name: string; argumentsJson: string }>;
    finishReason?: string | null;
    timings: LlamaGenerationTimings | null;
    firstTokenMs: number | null;
    lens?: LensToken[];
  }>;
}

/** "cloud:<providerId>:<model>" ids in the model picker. */
export function parseCloudModelId(id: string): { providerId: string; model: string } | null {
  if (!id.startsWith('cloud:')) return null;
  const rest = id.slice(6);
  const i = rest.indexOf(':');
  if (i <= 0 || i === rest.length - 1) return null;
  return { providerId: rest.slice(0, i), model: rest.slice(i + 1) };
}

// ---------------------------------------------------------------- Create Studio
export type MediaKind = 'image' | 'video' | 'music';

export interface MediaPresetInfo {
  id: string;
  kind: MediaKind;
  engine: 'sd' | 'ace';
  name: string;
  description: string;
  totalBytes: number;
  ready: boolean;
  missingBytes: number;
}

export interface MediaStudioStatus {
  engines: {
    sd: { installed: boolean; tag?: string; variant?: string };
    ace: { installed: boolean; variant?: string };
  };
  presets: MediaPresetInfo[];
  aux?: Array<{ id: string; name: string; description: string; totalBytes: number; ready: boolean; missingBytes: number }>;
  busy: string | null;
  outputsDir: string;
  platformSupported: boolean;
}

export interface MediaItem {
  id: string;
  kind: MediaKind;
  file: string;
  prompt: string;
  presetId: string;
  createdAt: string;
  params: Record<string, unknown>;
  durationMs: number;
}

export interface MediaProgress {
  stage: 'engine' | 'models' | 'preparing' | 'unloading-chat' | 'loading' | 'generating' | 'saving' | 'reloading-chat';
  label: string;
  percent: number | null;
  file?: string;
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface MediaGenerateRequest {
  kind: MediaKind;
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  steps?: number;
  seed?: number;
  frames?: number;
  lyrics?: string;
  instrumental?: boolean;
  durationSec?: number;
  bpm?: number;
  /** Image model: 'z-image-turbo' or an id from the image model library. */
  modelId?: string;
  loraId?: string;
  loraWeight?: number;
  cfgScale?: number;
}

export type ImageModelFamily = 'sd1' | 'sd2' | 'sdxl' | 'flux' | 'sd3' | 'video' | 'unknown';
export interface ImageModelInfo {
  id: string;
  name: string;
  file: string;
  sizeBytes: number;
  role: 'checkpoint' | 'lora' | 'vae' | 'embedding' | 'unknown';
  family: ImageModelFamily;
  baseModel: string | null;
  source: 'civitai' | 'civitai_red' | 'huggingface' | 'imported';
  unsupported: string | null;
  missing: boolean;
}

export interface MediaStudioApi {
  status: () => Promise<MediaStudioStatus>;
  list: () => Promise<MediaItem[]>;
  installEngine: (engine: 'sd' | 'ace') => Promise<MediaStudioStatus>;
  downloadPreset: (id: string) => Promise<MediaStudioStatus>;
  generate: (req: MediaGenerateRequest) => Promise<MediaItem>;
  cancel: () => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  openFolder: () => Promise<boolean>;
  reveal: (file: string) => Promise<boolean>;
  imageModels: () => Promise<ImageModelInfo[]>;
  readImage: (file: string) => Promise<{ mime: string; base64: string }>;
  importModels: () => Promise<{ added: number; models: ImageModelInfo[] }>;
  removeImported: (id: string) => Promise<ImageModelInfo[]>;
  onProgress: (cb: (p: MediaProgress) => void) => () => void;
}

/** Mind Sliders: a control vector the user created for the loaded model. */
export interface MindSliderInfo {
  id: string;
  name: string;
  positive: string;
  negative: string;
  modelPath: string;
  scale: number;
  createdAt: string;
}

export interface MindSlidersState {
  supported: boolean;
  modelPath: string | null;
  modelName: string | null;
  sliders: MindSliderInfo[];
  busy: boolean;
}

export interface MindSliderProgress {
  stage: 'formatting' | 'computing' | 'reloading';
  done?: number;
  total?: number;
}

export interface LensForkParams {
  requestId: string;
  systemPrompt: string;
  styleInstructions: string[];
  knowledgeNotes: string[];
  sectorContext?: SectorTelemetryState;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  prompt: string;
  prefix: string;
  signal: AbortSignal;
  onToken: (delta: string) => void;
  onLens: (piece: LensToken) => void;
}

// ---- Plugins (.mcpb bundles and the built-in catalog) ----
export interface PluginConfigField {
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file';
  title: string;
  description?: string;
  required?: boolean;
  default?: string | number | boolean | string[];
  sensitive?: boolean;
  min?: number;
  max?: number;
}

export interface McpbManifestInfo {
  name: string;
  displayName: string;
  version: string;
  description: string;
  longDescription: string;
  author: string;
  homepage: string | null;
  serverType: 'node' | 'python' | 'binary' | 'uv';
  entryPoint: string;
  mcpConfig: { command: string; args: string[]; env: Record<string, string> };
  userConfig: Record<string, PluginConfigField>;
  tools: Array<{ name: string; description: string }>;
  iconPath: string | null;
}

export interface InstalledPlugin {
  id: string;
  /** Catalog entry id, or null for a bundle installed from a .mcpb file. */
  catalogId: string | null;
  name: string;
  author: string;
  version: string;
  description: string;
  enabled: boolean;
  installedAt: string;
  config: Record<string, string>;
  mcpServerId: string;
  skillIds: string[];
  bundle?: { dir: string; manifest: McpbManifestInfo; iconDataUrl: string | null } | null;
}

export interface PluginsApi {
  installBundle: () => Promise<{ dir: string; manifest: McpbManifestInfo; iconDataUrl: string | null } | null>;
  resolve: (payload: { dir: string; userConfig: Record<string, string> }) => Promise<{
    command: string;
    args: string[];
    env: Record<string, string>;
    cwd: string;
  }>;
  removeBundle: (dir: string) => Promise<boolean>;
  checkCommand: (name: string) => Promise<{ found: boolean; path: string | null }>;
}

// ---- Storage locations (Settings → Models) ----
export interface StorageInfo {
  dataDir: string;
  defaultDataDir: string;
  modelsDir: string;
  mediaDir: string;
  oldDataDir: string | null;
  movedFrom: string | null;
  lastError: string | null;
}
export interface StorageProgress {
  kind: 'models';
  file: string;
  doneBytes: number;
  totalBytes: number;
}
export interface StorageApi {
  info: () => Promise<StorageInfo>;
  sizes: () => Promise<{ dataBytes: number; modelsBytes: number }>;
  pickFolder: (title?: string) => Promise<string | null>;
  open: (which: 'data' | 'models' | 'media' | 'old') => Promise<boolean>;
  moveModels: (dir: string) => Promise<{ dir: string; moved: number; info: StorageInfo }>;
  moveData: (dir: string) => Promise<{ target: string }>;
  deleteOldData: () => Promise<StorageInfo>;
  ackMoved: () => Promise<boolean>;
  onProgress: (cb: (p: StorageProgress) => void) => () => void;
}

export interface CivitaiKeyStatus {
  hasKey: boolean;
  hint: string | null;
  user: string | null;
}
export interface CivitaiApi {
  status: () => Promise<CivitaiKeyStatus>;
  setKey: (key: string) => Promise<CivitaiKeyStatus>;
  clearKey: () => Promise<CivitaiKeyStatus>;
}
