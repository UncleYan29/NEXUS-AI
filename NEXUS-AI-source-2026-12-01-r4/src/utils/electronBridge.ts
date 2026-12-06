import type { NexusElectronApi } from '../../electron/preload';
import {
  LensToken,
  BuildReadinessInfo,
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LlamaGenerationTimings,
  LlamaRuntimeCandidate,
  LlamaRuntimeConfig,
  LlamaRuntimeInfo,
  LlamaRuntimeInstallProgress,
  LlamaServerStatus,
  LensForkParams,
  LocalChatLoopParams,
  LocalChatLoopResult,
  McpToolCallTrace,
  McpToolSchema,
  ModelDownloadProgress,
  NexusMcpServer,
  MindSliderInfo,
  MindSliderProgress,
  MindSlidersState,
  CloudApi,
  PluginsApi,
  StorageApi,
  CivitaiApi,
  MediaStudioApi,
  NexusSkill,
} from '../types/nexus';
import { skillPromptBlock } from './skills';
import { cleanIpcError, extractTextToolCalls, formatBytes, parseContextOverflow, validateMcpToolArgs } from './nexusLogic';

declare global {
  interface Window {
    nexusElectron?: NexusElectronApi;
  }
}

export interface DesktopSystemTelemetry {
  runtime: string;
  os: string;
  arch: string;
  tauriVersion: string;
  electronVersion?: string;
  appVersion: string;
  modelsDir: string;
}

function getElectronApi(): NexusElectronApi {
  if (typeof window === 'undefined' || !window.nexusElectron) {
    throw new Error('Electron preload bridge is unavailable.');
  }
  return window.nexusElectron;
}

export function isDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.nexusElectron?.isElectron);
}

export function getDesktopRuntimeName(): 'electron' | 'tauri' | 'web' {
  return isDesktopRuntime() ? 'electron' : 'web';
}

export async function getDesktopTelemetry(): Promise<DesktopSystemTelemetry | null> {
  if (!isDesktopRuntime()) return null;
  try {
    return await getElectronApi().system.getTelemetry();
  } catch {
    return null;
  }
}

export async function getBuildReadinessInfo(): Promise<BuildReadinessInfo | null> {
  if (isDesktopRuntime()) {
    try {
      return await getElectronApi().system.getBuildInfo();
    } catch {
      return null;
    }
  }
  try {
    const r = await fetch('/api/system/build-info');
    return (await r.json()) as BuildReadinessInfo;
  } catch {
    return null;
  }
}

export async function desktopGetApprovalMode(): Promise<'restricted' | 'full'> {
  if (!isDesktopRuntime()) return 'restricted';
  return await getElectronApi().mcp.getApprovalMode();
}

export async function desktopSetApprovalMode(mode: 'restricted' | 'full'): Promise<'restricted' | 'full'> {
  return await getElectronApi().mcp.setApprovalMode(mode);
}

// ---------------------------------------------------------------- Cloud models
export async function desktopOpenExternal(url: string): Promise<void> {
  if (isDesktopRuntime()) await getElectronApi().system.openExternal(url);
  else window.open(url, '_blank', 'noopener');
}

export function desktopCloud(): CloudApi | null {
  return isDesktopRuntime() ? getElectronApi().cloud : null;
}

/** Plugin bundle API, or null outside the desktop app. */
export function desktopPlugins(): PluginsApi | null {
  return isDesktopRuntime() ? getElectronApi().plugins : null;
}

// ---------------------------------------------------------------- Create Studio
/** The Create Studio API, or null outside the desktop app. */
export function desktopMedia(): MediaStudioApi | null {
  return isDesktopRuntime() ? getElectronApi().media : null;
}
export function mediaUrl(file: string): string {
  return `nexus-media://out/${encodeURIComponent(file)}`;
}

// ---------------------------------------------------------------- Dream Mode
/** One plain completion on the loaded model (no tools, no long thinking). */
export async function desktopDreamComplete(
  requestId: string,
  messages: Array<{ role: 'system' | 'user'; content: string }>,
  onToken?: () => void,
): Promise<string> {
  const api = getElectronApi();
  const off = api.llama.onToken((ev) => {
    if (ev?.requestId === requestId) onToken?.();
  });
  try {
    const r = await api.llama.streamChat({ requestId, messages, tools: null, thinkingOverride: 'off' });
    return r.content || '';
  } finally {
    off();
  }
}

// ---------------------------------------------------------------- Mind Sliders
export async function desktopMindList(): Promise<MindSlidersState | null> {
  if (!isDesktopRuntime()) return null;
  return await getElectronApi().mind.list();
}
export async function desktopMindCreate(payload: { name: string; positive: string; negative: string }): Promise<MindSliderInfo> {
  return await getElectronApi().mind.create(payload);
}
export async function desktopMindSetScale(id: string, scale: number): Promise<MindSliderInfo | null> {
  return await getElectronApi().mind.setScale(id, scale);
}
export async function desktopMindRemove(id: string): Promise<boolean> {
  return await getElectronApi().mind.remove(id);
}
export async function desktopMindReload(): Promise<LlamaServerStatus> {
  return await getElectronApi().mind.reload();
}
export function desktopOnMindProgress(cb: (p: MindSliderProgress) => void): () => void {
  if (!isDesktopRuntime()) return () => {};
  return getElectronApi().mind.onProgress(cb);
}

export async function desktopEngineLogTail(): Promise<string> {
  if (!isDesktopRuntime()) return '';
  try {
    return await getElectronApi().llama.logTail();
  } catch {
    return '';
  }
}

export async function desktopOpenDataFolder(): Promise<void> {
  if (!isDesktopRuntime()) return;
  await getElectronApi().system.openDataFolder();
}

export async function desktopGetModelsStorageDir(): Promise<string> {
  return await getElectronApi().models.getStorageDir();
}

export async function desktopSetModelsStorageDir(dirPath: string): Promise<string> {
  return await getElectronApi().models.setStorageDir(dirPath);
}

export async function desktopListInstalledModels(): Promise<InstalledExternalModel[]> {
  return await getElectronApi().models.listInstalled();
}

export async function syncInstalledModelToDesktop(
  model: InstalledExternalModel,
): Promise<InstalledExternalModel[]> {
  if (!isDesktopRuntime()) return [];
  try {
    return await getElectronApi().models.saveManifest(model);
  } catch {
    return [];
  }
}

export async function removeInstalledModelFromDesktop(
  id: string,
): Promise<InstalledExternalModel[]> {
  if (!isDesktopRuntime()) return [];
  try {
    return await getElectronApi().models.deleteModel(id);
  } catch {
    return [];
  }
}

export async function desktopPickGgufPath(): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  return await getElectronApi().models.pickGgufFile();
}

export async function desktopImportGgufPath(
  filePath: string,
  customName?: string,
): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
  return await getElectronApi().models.importGguf({ filePath, customName });
}

export async function desktopDownloadModel(
  item: ExternalModelCatalogItem,
  onProgress: (p: ModelDownloadProgress) => void,
): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
  const api = getElectronApi();
  const unlisten = api.models.onDownloadProgress((ev) => {
    if (ev?.id === item.id) {
      onProgress(ev);
    }
  });
  try {
    return await api.models.download(item as unknown as Record<string, unknown>);
  } finally {
    unlisten();
  }
}

export async function desktopCancelModelDownload(id: string): Promise<boolean> {
  if (!isDesktopRuntime()) return false;
  return await getElectronApi().models.cancelDownload(id);
}

export async function desktopSearchModelsCatalog(
  provider: 'huggingface' | 'civitai' | 'civitai_red',
  query: string,
  ggufOnly: boolean,
): Promise<ExternalModelCatalogItem[]> {
  const api = getElectronApi();

  if (provider === 'huggingface') {
    const searchParam = query.trim() ? `&search=${encodeURIComponent(query.trim())}` : '';
    const filterParam = ggufOnly ? '&filter=gguf' : '';
    const url = `https://huggingface.co/api/models?sort=downloads&direction=-1&limit=14&full=true${filterParam}${searchParam}`;
    const data = (await api.models.fetchCatalog(url)) as Array<{
      id?: string;
      author?: string;
      pipeline_tag?: string;
      downloads?: number;
      likes?: number;
      tags?: string[];
      siblings?: Array<{ rfilename?: string; size?: number }>;
    }>;
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => typeof item.id === 'string' && item.id.length > 0)
      .map((item) => {
        const repoId = item.id as string;
        const parts = repoId.split('/');
        const author = item.author || (parts.length > 1 ? parts[0] : 'huggingface');
        const shortName = parts.length > 1 ? parts.slice(1).join('/') : repoId;
        const siblings = Array.isArray(item.siblings) ? item.siblings : [];
        // Split models: list only part 1 (the downloader fetches the rest); its size is the sum of all parts.
        const splitRe = /-(\d{5})-of-(\d{5})\.gguf$/i;
        const ggufFiles = siblings
          .filter((s) => /\.gguf$/i.test(s.rfilename || ''))
          .filter((s) => !/mmproj/i.test(s.rfilename || ''))
          .filter((s) => {
            const m = splitRe.exec(s.rfilename || '');
            return !m || Number(m[1]) === 1;
          })
          .map((s) => {
            const m = splitRe.exec(s.rfilename || '');
            if (!m) return s;
            const prefix = (s.rfilename || '').slice(0, -m[0].length);
            const total = siblings
              .filter((o) => (o.rfilename || '').startsWith(prefix) && splitRe.test(o.rfilename || ''))
              .reduce((a, o) => a + (Number(o.size) || 0), 0);
            return { ...s, size: total || s.size };
          });
        const preferredFile =
          ggufFiles.find((s) => /q4_k_m/i.test(s.rfilename || '')) ||
          ggufFiles.find((s) => /q4_k_s|q5_k_m|q4_0/i.test(s.rfilename || '')) ||
          ggufFiles[0] ||
          (!ggufOnly
            ? siblings.find((s) => /\.(safetensors|bin)$/i.test(s.rfilename || '')) || siblings[0]
            : undefined);
        const fileName =
          preferredFile?.rfilename ||
          (ggufOnly ? `${shortName.replace(/[^a-zA-Z0-9._-]/g, '_')}.gguf` : 'config.json');
        const isGguf = /\.gguf$/i.test(fileName) || (item.tags || []).includes('gguf');
        return {
          id: `hf:${repoId}`,
          provider: 'huggingface' as const,
          name: shortName,
          author,
          modelType: isGguf ? 'GGUF' : item.pipeline_tag || 'text-generation',
          baseModel: item.tags?.find((t) => t.startsWith('base_model:'))?.replace('base_model:', ''),
          downloads: Number(item.downloads) || 0,
          likes: Number(item.likes) || 0,
          tags: (item.tags || []).slice(0, 5),
          description: `Hugging Face repository ${repoId} (${isGguf ? 'llama.cpp GGUF' : item.pipeline_tag || 'AI model'}).`,
          downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${encodeURIComponent(fileName)}`,
          repoUrl: `https://huggingface.co/${repoId}`,
          fileName,
          sizeLabel:
            preferredFile?.size && preferredFile.size > 0
              ? formatBytes(preferredFile.size)
              : isGguf
                ? 'GGUF Weights'
                : 'Open Weights',
          previewImage: null,
          sourceHost: 'huggingface.co',
        };
      });
  }

  const hostDomain = provider === 'civitai_red' ? 'civitai.red' : 'civitai.com';
  const qParam = query.trim() ? `&query=${encodeURIComponent(query.trim())}` : '';
  const primaryUrl = `https://${hostDomain}/api/v1/models?sort=Most%20Downloaded&limit=12${
    provider === 'civitai' ? '&nsfw=false' : ''
  }${qParam}`;

  let payload: { items?: Array<Record<string, unknown>> } | null = null;
  try {
    payload = (await api.models.fetchCatalog(primaryUrl)) as {
      items?: Array<Record<string, unknown>>;
    };
  } catch {
    if (provider === 'civitai_red') {
      payload = (await api.models.fetchCatalog(
        `https://civitai.com/api/v1/models?sort=Most%20Downloaded&limit=12&nsfw=false${qParam}`,
      )) as { items?: Array<Record<string, unknown>> };
    } else {
      throw new Error(`Unable to fetch ${hostDomain} catalog.`);
    }
  }

  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items
    .filter((i) => i.id && i.name)
    .map((i) => {
      const versions = Array.isArray(i.modelVersions)
        ? (i.modelVersions as Array<Record<string, unknown>>)
        : [];
      const version = versions[0];
      const files = Array.isArray(version?.files)
        ? (version.files as Array<Record<string, unknown>>)
        : [];
      const primaryFile = files.find((f) => f.primary) || files[0];
      const stats = (i.stats as Record<string, number>) || {};
      const creator = (i.creator as Record<string, string>) || {};
      const vId = version?.id;
      const downloadUrl =
        provider === 'civitai_red' && vId
          ? `https://civitai.red/api/download/models/${vId}`
          : String(
              primaryFile?.downloadUrl ||
                version?.downloadUrl ||
                `https://${hostDomain}/api/download/models/${vId || i.id}`,
            );
      const sizeKb = Number(primaryFile?.sizeKB || 0);
      return {
        id: `${provider}:${i.id}`,
        provider,
        name: String(i.name),
        author: creator.username || 'community',
        modelType: String(i.type || 'Checkpoint'),
        baseModel: String(version?.baseModel || 'SDXL / Flux'),
        downloads: Number(stats.downloadCount) || 0,
        likes: Number(stats.thumbsUpCount ?? stats.favoriteCount) || 0,
        tags: Array.isArray(i.tags) ? (i.tags as string[]).slice(0, 4) : [],
        description: String(i.description || '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 160),
        downloadUrl,
        repoUrl: `https://${hostDomain}/models/${i.id}`,
        fileName: String(
          primaryFile?.name || `${String(i.name).replace(/[^a-zA-Z0-9._-]/g, '_')}.safetensors`,
        ),
        sizeLabel: sizeKb > 0 ? formatBytes(sizeKb * 1024) : 'Safetensors',
        previewImage: null,
        sourceHost: hostDomain,
      };
    });
}

export async function desktopLlamaGetConfig(): Promise<LlamaRuntimeConfig | null> {
  if (!isDesktopRuntime()) return null;
  try {
    return await getElectronApi().llama.getConfig();
  } catch {
    return null;
  }
}

export async function desktopLlamaUpdateConfig(
  config: LlamaRuntimeConfig,
): Promise<LlamaRuntimeConfig> {
  return await getElectronApi().llama.updateConfig(config);
}

export async function desktopLlamaServerStatus(): Promise<LlamaServerStatus | null> {
  if (!isDesktopRuntime()) return null;
  try {
    return await getElectronApi().llama.serverStatus();
  } catch {
    return null;
  }
}

export async function desktopLlamaDetectHardware(): Promise<void> {
  if (!isDesktopRuntime()) return;
  await getElectronApi().llama.detectHardware();
}

export async function desktopLlamaStartServer(
  modelPath: string,
  modelId: string | null,
  modelName: string | null,
  config: LlamaRuntimeConfig,
): Promise<LlamaServerStatus> {
  return await getElectronApi().llama.startServer({
    modelPath,
    modelId,
    modelName,
    config,
  });
}

export async function desktopLlamaStopServer(): Promise<LlamaServerStatus> {
  return await getElectronApi().llama.stopServer();
}

export async function desktopLlamaStopGeneration(requestId: string): Promise<boolean> {
  return await getElectronApi().llama.stopGeneration(requestId);
}

export async function desktopMcpConnect(server: NexusMcpServer): Promise<{
  id: string;
  status: string;
  pid?: number | null;
  latencyMs?: number;
  tools: McpToolSchema[];
  lastError?: string | null;
}> {
  return await getElectronApi().mcp.connect({
    id: server.id,
    name: server.name,
    transport: server.transport,
    endpoint: server.endpoint,
    args: server.args,
    cwd: server.cwd,
    env: server.env,
    headers: server.headers,
    timeoutMs: server.timeoutMs,
  });
}

export async function desktopMcpDisconnect(id: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  await getElectronApi().mcp.disconnect(id);
}

export async function desktopMcpCancelCalls(id?: string): Promise<number> {
  return await getElectronApi().mcp.cancelCalls(id);
}

export async function desktopMcpExecuteTool(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  source: 'chat' | 'manual' = 'manual',
  timeoutMs?: number,
): Promise<{ contentText: string; isError: boolean }> {
  const res = await getElectronApi().mcp.executeTool({ id, toolName, args, source, timeoutMs });
  return {
    contentText: res.contentText,
    isError: Boolean(res.isError),
  };
}

export async function desktopGeocodeSector(query: string): Promise<{
  results: Array<{ id: string; name: string; label: string; lat: number; lon: number }>;
}> {
  return await getElectronApi().telemetry.geocode(query);
}

export async function desktopWeatherTelemetry(
  lat: number,
  lon: number,
  resolveName: boolean,
): Promise<{
  lat: number;
  lon: number;
  temperatureC: number;
  weatherCode: number;
  windKmh: number;
  resolvedPlace: string | null;
  updatedAt: string;
}> {
  return await getElectronApi().telemetry.weather({ lat, lon, resolveName });
}

// ---------------------------------------------------------------------------
// Built-in engine (llama.cpp runtime) management
// ---------------------------------------------------------------------------

export async function desktopRuntimeList(): Promise<{
  installed: LlamaRuntimeInfo[];
  active: LlamaRuntimeInfo | null;
}> {
  if (!isDesktopRuntime()) return { installed: [], active: null };
  return await getElectronApi().runtime.list();
}

export async function desktopRuntimeCandidates(force = false): Promise<LlamaRuntimeCandidate[]> {
  return await getElectronApi().runtime.candidates(force);
}

export async function desktopRuntimeInstall(
  assetName: string,
  onProgress: (p: LlamaRuntimeInstallProgress) => void,
): Promise<LlamaRuntimeInfo> {
  const api = getElectronApi();
  const off = api.runtime.onProgress(onProgress);
  try {
    return await api.runtime.install(assetName);
  } finally {
    off();
  }
}

export async function desktopRuntimeCancelInstall(): Promise<boolean> {
  return await getElectronApi().runtime.cancelInstall();
}

export async function desktopRuntimeSetActive(id: string): Promise<LlamaRuntimeInfo> {
  return await getElectronApi().runtime.setActive(id);
}

export async function desktopRuntimeRemove(id: string): Promise<LlamaRuntimeInfo[]> {
  return await getElectronApi().runtime.remove(id);
}

export async function desktopRuntimePickCustom(): Promise<LlamaRuntimeInfo | null> {
  return await getElectronApi().runtime.pickCustom();
}

/** Subscribe to MCP server state changes pushed by the main process (crash, reconnect, tools changed). */
export function desktopOnMcpState(
  cb: (state: { id: string; status: string; pid: number | null; tools: McpToolSchema[]; lastError: string | null }) => void,
): () => void {
  if (!isDesktopRuntime()) return () => {};
  return getElectronApi().mcp.onStateChange(cb);
}

// ---------------------------------------------------------------------------
// Local chat loop: llama.cpp + MCP tools, with real progress reporting
// ---------------------------------------------------------------------------

const MAX_TOOL_STEPS = 16;
const WEB_SERVER_ID = '__nexus_web__';
const SKILL_SERVER_ID = '__nexus_skills__';
const LOAD_SKILL_TOOL: McpToolSchema = {
  name: 'load_skill',
  description:
    'Load the full instructions of one of the user\'s skills before doing a task it covers. Call it once, then follow the returned instructions.',
  inputSchema: {
    type: 'object',
    properties: { name: { type: 'string', description: 'Skill command name (slug) from the skills list.' } },
    required: ['name'],
  },
};

/** Built-in internet tools, offered to the model only when the user turns Internet access on. */
const WEB_TOOLS: McpToolSchema[] = [
  {
    name: 'web_search',
    description:
      'Search the internet. Use for current events, facts you are unsure about, prices, releases, documentation. Returns titles, URLs and snippets.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search terms' },
        max_results: { type: 'integer', description: 'How many results (1-10, default 6)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'fetch_webpage',
    description: 'Open a web page and read its text. Use on URLs from web_search results to get details.',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'Full http(s) URL' } },
      required: ['url'],
    },
  },
];

/** Per-answer web state: which addresses are real (seen in search results or the chat) and whether search is down. */
export interface WebTurnState {
  knownUrls: Set<string>;
  searchDown: string | null;
}

const URL_RE = /https?:\/\/[^\s<>()"'`\]]+/gi;
/** Comparable form of a URL: no hash, no trailing slash or punctuation, host lowercased. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.replace(/[.,;:!?)\]]+$/, ''));
    u.hash = '';
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
  } catch {
    return raw.trim();
  }
}
export function collectUrls(text: string, into: Set<string>): void {
  for (const m of text.matchAll(URL_RE)) into.add(normalizeUrl(m[0]));
}

/**
 * Run web_search / fetch_webpage for the model. Problems come back as plain instructions to the model
 * (status 'skipped') rather than errors: a blocked search is reported once, and addresses the model
 * made up are not opened, because guessed URLs are almost always 404s.
 */
export async function runWebTool(
  name: string,
  args: Record<string, unknown>,
  state: WebTurnState,
  api: Pick<NexusElectronApi['web'], 'search' | 'fetch'> = getElectronApi().web,
): Promise<{ contentText: string; isError: boolean; skipped?: boolean }> {
  const noGuess =
    'Do not guess or construct web addresses. Answer from what you already know, and tell the user in one short sentence that you could not check the web.';
  if (name === 'web_search') {
    if (state.searchDown) {
      return { skipped: true, isError: false, contentText: `Web search is still unavailable (${state.searchDown}). Do not call web_search or fetch_webpage again in this answer. ${noGuess}` };
    }
    try {
      const r = await api.search(String(args.query ?? ''), Number(args.max_results) || 6);
      for (const x of r.results) state.knownUrls.add(normalizeUrl(x.url));
      if (r.results.length === 0) return { contentText: `No results (${r.provider}). Try different search terms, or answer without the web.`, isError: false };
      return {
        contentText:
          `Results from ${r.provider}:\n` +
          r.results.map((x, i) => `${i + 1}. ${x.title}\n   ${x.url}\n   ${x.snippet}`).join('\n'),
        isError: false,
      };
    } catch (err) {
      const why = cleanIpcError(err instanceof Error ? err.message : String(err)).split(/\. (For reliable|Add a)/)[0];
      state.searchDown = why;
      return {
        skipped: true,
        isError: false,
        contentText: `WEB SEARCH UNAVAILABLE right now: ${why}. Do not call web_search or fetch_webpage again in this answer. ${noGuess}`,
      };
    }
  }
  const url = String(args.url ?? '');
  if (!state.knownUrls.has(normalizeUrl(url))) {
    return {
      skipped: true,
      isError: false,
      contentText:
        `Not opened: ${url} did not come from web_search results or from the conversation, so it is probably a guessed address. ` +
        (state.searchDown ? `Web search is unavailable. ${noGuess}` : 'Use web_search first and open one of the URLs it returns, or answer without it.'),
    };
  }
  try {
    const page = await api.fetch(url);
    collectUrls(page.text, state.knownUrls);
    return { contentText: `${page.title ? `# ${page.title}\n` : ''}Source: ${page.url}\n\n${page.text}`, isError: false };
  } catch (err) {
    const why = cleanIpcError(err instanceof Error ? err.message : String(err));
    return {
      skipped: true,
      isError: false,
      contentText: `Could not open ${url}: ${why} Do not guess other addresses; open another URL from the search results, or answer without this page.`,
    };
  }
}

/** Shared system prompt for normal turns and Thought Lens forks. */
function buildSystemPrompt(params: Pick<LocalChatLoopParams, 'systemPrompt' | 'styleInstructions' | 'knowledgeNotes' | 'sectorContext'>, extra: string[] = []): string {
  return [
    params.systemPrompt.trim(),
    `Today's date: ${new Date().toISOString().slice(0, 10)}.`,
    params.styleInstructions.length > 0 ? `Response style:\n- ${params.styleInstructions.join('\n- ')}` : '',
    params.knowledgeNotes.length > 0 ? `Reference notes:\n- ${params.knowledgeNotes.join('\n- ')}` : '',
    params.sectorContext?.syncToChat
      ? `User location context: ${params.sectorContext.sectorName} (${params.sectorContext.lat}, ${params.sectorContext.lon}), ${params.sectorContext.temperatureC}°C, ${params.sectorContext.weatherLabel}.`
      : '',
    ...extra,
  ]
    .filter(Boolean)
    .join('\n\n');
}
const MAX_TOOL_RESULT_CHARS = 12_000;

function clipToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n…[tool output truncated: ${text.length - MAX_TOOL_RESULT_CHARS} more characters]`;
}

/** load_skill: hand the model a skill's full instructions (local, read-only, no approval needed). */
function runLoadSkill(args: Record<string, unknown>, skills: NexusSkill[]): { contentText: string; isError: boolean } {
  const want = String(args.name ?? '').toLowerCase().replace(/^\//, '').trim();
  const sk = skills.find((x) => x.slug === want) ?? skills.find((x) => x.name.toLowerCase() === want);
  if (!sk) {
    return { contentText: `No skill named "${want}". Available: ${skills.map((x) => x.slug).join(', ')}`, isError: true };
  }
  return { contentText: skillPromptBlock(sk), isError: false };
}

export async function runDesktopLlamaMcpChatLoop(params: LocalChatLoopParams): Promise<LocalChatLoopResult> {
  const api = getElectronApi();
  const activity = params.onActivity ?? (() => {});

  // 1) Make sure the engine is running with the model the user selected (cloud models need no engine).
  const cloud = params.cloud ?? null;
  let status = cloud ? null : await desktopLlamaServerStatus();
  const wantedPath = params.installedMatch?.localFilePath || null;
  const wrongModel =
    Boolean(status?.running && status.managedByNexus && wantedPath && status.activeModelPath !== wantedPath);
  // Restart when the user changed the context size since the engine was loaded.
  const ctxChanged = Boolean(
    status?.running &&
      status.managedByNexus &&
      status.requestedContextSize &&
      params.llamaConfig?.contextSize &&
      status.requestedContextSize !== params.llamaConfig.contextSize,
  );
  // Only fall back to the last engine model when no specific model was picked, and never to one
  // that already failed because it isn't a chat model (that would repeat the same error forever).
  const lastFailedAsNonChat = /can't be used for chat/i.test(status?.lastError ?? '');
  const reloadPath = wantedPath || (lastFailedAsNonChat ? null : status?.activeModelPath) || null;
  if (!cloud && !wantedPath && !status?.running && lastFailedAsNonChat) {
    throw new Error(
      `${status?.lastError} Open the model menu above the message box and choose a different model.`,
    );
  }
  if (!cloud && (!status?.running || wrongModel || ctxChanged) && reloadPath) {
    activity({ phase: 'starting-engine' });
    status = await desktopLlamaStartServer(
      reloadPath,
      params.installedMatch?.id ?? status?.activeModelId ?? null,
      params.installedMatch?.name ?? status?.activeModelName ?? null,
      params.llamaConfig,
    );
  }
  if (!cloud && !status?.running) {
    throw new Error(
      status?.lastError ||
        'No local model is loaded. Open Models, then import or download a GGUF model and click "Load".',
    );
  }
  if (params.signal.aborted) throw new Error('Generation stopped by user.');

  const modelLabel = cloud ? `${cloud.model} · ${cloud.providerName}` : status?.activeModelName || params.installedMatch?.name || 'Local model';
  params.onMeta({ providerUsed: cloud ? 'cloud' : 'local-llamacpp', modelLabel });

  // 2) Collect tools from enabled MCP servers (connecting them if needed).
  const boundTools: Array<{
    alias: string;
    serverId: string;
    serverName: string;
    toolName: string;
    schema: McpToolSchema;
  }> = [];
  const usedAliases = new Set<string>();
  const toolIssues: string[] = [];
  // Addresses the model may open: those the user wrote, earlier messages, and search results.
  const webState: WebTurnState = { knownUrls: new Set(), searchDown: null };
  collectUrls(params.prompt, webState.knownUrls);
  for (const h of params.history ?? []) if (typeof h.content === 'string') collectUrls(h.content, webState.knownUrls);
  // A skill may limit which MCP servers are used (fewer tool descriptions = more room for the chat).
  const allowed = params.activeSkill?.allowedServerIds?.length ? new Set(params.activeSkill.allowedServerIds) : null;
  for (const srv of params.mcpServers) {
    if (!srv.enabled) continue;
    if (allowed && !allowed.has(srv.id)) continue;
    let tools = srv.status === 'connected' ? srv.discoveredTools || [] : [];
    if (srv.status !== 'connected' || tools.length === 0) {
      try {
        const res = await desktopMcpConnect(srv);
        tools = res.status === 'connected' ? res.tools || [] : [];
        if (res.status !== 'connected') toolIssues.push(`${srv.name}: ${res.lastError || 'not connected'}`);
        else if (tools.length === 0) toolIssues.push(`${srv.name}: connected but offers no tools`);
      } catch (err) {
        tools = [];
        toolIssues.push(`${srv.name}: ${err instanceof Error ? err.message : 'could not connect'}`);
      }
    }
    for (const t of tools) {
      const safeBase = t.name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48) || 'mcp_tool';
      const alias = !usedAliases.has(safeBase)
        ? safeBase
        : `${srv.id.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 14)}__${safeBase}`.slice(0, 62);
      usedAliases.add(alias);
      boundTools.push({ alias, serverId: srv.id, serverName: srv.name, toolName: t.name, schema: t });
    }
  }

  if (params.webAccess) {
    for (const t of WEB_TOOLS) {
      usedAliases.add(t.name);
      boundTools.push({ alias: t.name, serverId: WEB_SERVER_ID, serverName: 'Internet', toolName: t.name, schema: t });
    }
  }

  // Skills: an active one is applied directly; otherwise the model sees a one-line list and can
  // load a skill itself (only when it already works with tools, so Thought Lens stays usable in plain chats).
  const loadable = params.activeSkill ? [] : (params.availableSkills ?? []).filter((sk) => sk.enabled);
  if (loadable.length > 0 && boundTools.length > 0 && !usedAliases.has(LOAD_SKILL_TOOL.name)) {
    usedAliases.add(LOAD_SKILL_TOOL.name);
    boundTools.push({ alias: LOAD_SKILL_TOOL.name, serverId: SKILL_SERVER_ID, serverName: 'Skills', toolName: LOAD_SKILL_TOOL.name, schema: LOAD_SKILL_TOOL });
  }
  const skillParts = params.activeSkill
    ? [skillPromptBlock(params.activeSkill)]
    : loadable.length > 0 && boundTools.some((b) => b.serverId === SKILL_SERVER_ID)
      ? [
          'The user has saved skills (expert instructions for specific tasks). When a task matches one, call load_skill first:\n' +
            loadable.map((sk) => `- ${sk.slug}: ${sk.description || sk.name}`).join('\n'),
        ]
      : [];

  // 3) Build the conversation. The new prompt is appended exactly once.
  const systemParts = [
    buildSystemPrompt(params, skillParts),
    params.webAccess
      ? 'You have internet access through web_search and fetch_webpage. Use them for anything recent or uncertain, ' +
        'then cite the pages you used as Markdown links. Only open URLs that web_search returned or that appear in the ' +
        'conversation; never make up an address. If search is unavailable, answer from what you know and say so briefly.'
      : '',
    boundTools.length > 0
      ? 'You can use tools to act on the user\'s applications. When the user asks you to do something, do it with the tools ' +
        'right away and keep calling tools until the task is actually finished; do not stop after only describing what you ' +
        'will do. Inspect only what you need, then act. When done, briefly say what you changed.'
      : '',
  ].filter(Boolean);

  const historyMsgs = params.history.slice(-24).map((h) => ({ role: h.role, content: h.content }));
  let historyCount = historyMsgs.length;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemParts.join('\n\n') },
    ...historyMsgs,
    { role: 'user', content: params.prompt },
  ];

  /**
   * Send one step. If the engine reports the request is larger than its context window,
   * drop the oldest earlier turns and retry, so long chats keep working.
   */
  const streamWithFit = async (cont?: { prefill: string }) => {
    for (;;) {
      try {
        if (cloud) {
          return await api.cloud.streamChat({
            requestId: params.requestId,
            providerId: cloud.providerId,
            model: cloud.model,
            messages,
            tools: openAiTools,
            temperature: params.llamaConfig?.temperature,
            maxTokens: params.llamaConfig?.maxTokens,
          });
        }
        return await api.llama.streamChat({
          requestId: params.requestId,
          messages,
          tools: openAiTools,
          ...(cont ? { prefill: cont.prefill, thinkingOverride: 'off' as const } : {}),
          // The engine can report token probabilities only on steps without tools.
          logprobs: Boolean(params.lens) && !openAiTools,
        });
      } catch (err: unknown) {
        const msg = cleanIpcError(err instanceof Error ? err.message : String(err));
        const over = parseContextOverflow(msg);
        if (!over) throw new Error(msg);
        if (historyCount > 0) {
          const drop = Math.max(1, Math.ceil(historyCount / 2));
          messages.splice(1, drop);
          historyCount -= drop;
          continue;
        }
        const suggested = [8192, 16384, 32768, 65536].find((n) => n >= over.needed * 1.25) ?? 65536;
        throw new Error(
          `This message needs ${over.needed} tokens but the model's context window is ${over.available}. ` +
            `Use the context button next to the message box (or Models → Engine settings) to set Context Size to ${suggested} or more; the model reloads automatically.` +
            (boundTools.length > 0
              ? ` Most of that space is used by ${boundTools.length} MCP tool descriptions; turning off MCP servers you are not using also helps.`
              : ''),
        );
      }
    }
  };

  const openAiTools =
    boundTools.length > 0
      ? boundTools.map((b) => ({
          type: 'function',
          function: {
            name: b.alias,
            description: b.schema.description || `Tool ${b.toolName} from ${b.serverName}`,
            parameters: b.schema.inputSchema || { type: 'object', properties: {} },
          },
        }))
      : null;

  const abortListener = () => {
    void desktopLlamaStopGeneration(params.requestId).catch(() => {});
    // Stop also cancels running/queued app tool calls (a hung Blender call must not block Stop).
    void desktopMcpCancelCalls().catch(() => {});
  };
  // Resolves/rejects as soon as the user presses Stop, even if the awaited call is still hanging.
  const untilAbort = <T,>(p: Promise<T>): Promise<T> =>
    params.signal.aborted
      ? Promise.reject(new Error('Generation stopped by user.'))
      : new Promise<T>((resolve, reject) => {
          const onAbort = () => reject(new Error('Generation stopped by user.'));
          params.signal.addEventListener('abort', onAbort, { once: true });
          p.then(
            (v) => {
              params.signal.removeEventListener('abort', onAbort);
              resolve(v);
            },
            (e) => {
              params.signal.removeEventListener('abort', onAbort);
              reject(e);
            },
          );
        });
  params.signal.addEventListener('abort', abortListener, { once: true });

  const traces: McpToolCallTrace[] = [];
  let finalReply = '';
  let reasoningAll = '';
  let lastTimings: LlamaGenerationTimings | null = null;
  let sawFirstToken = false;
  const unlisten = api.llama.onToken((ev) => {
    if (ev?.requestId !== params.requestId || !ev.delta) return;
    if (!sawFirstToken) {
      sawFirstToken = true;
      activity({ phase: 'generating' });
    }
    if (ev.kind === 'reasoning') params.onReasoning?.(ev.delta);
    else {
      params.onToken(ev.delta);
      if (ev.lens) params.onLens?.(ev.lens);
    }
  });
  const lensAll: LensToken[] = [];

  let toolMsTotal = 0;
  let replyIsFinal = false;
  let retriedBadTextCall = false;
  try {
    for (let step = 0; step < MAX_TOOL_STEPS; step++) {
      if (params.signal.aborted) throw new Error('Generation stopped by user.');
      sawFirstToken = false;
      activity({ phase: 'processing-prompt', activeTool: null });

      let done = await streamWithFit();
      // Cut off without finishing (no tool call): resume the same reply where it stopped,
      // with thinking off, instead of leaving the task half done.
      let resumes = 0;
      while (!cloud && done.finishReason === 'length' && (!done.toolCalls || done.toolCalls.length === 0) && resumes < 3) {
        resumes++;
        activity({ phase: 'generating' });
        const sofar = done.content || '';
        const next = await streamWithFit({ prefill: sofar });
        done = {
          ...next,
          content: sofar + (next.content || ''),
          reasoning: (done.reasoning || '') + (next.reasoning || ''),
          lens: [...(done.lens ?? []), ...(next.lens ?? [])],
        };
      }
      if (done.timings) {
        lastTimings = done.timings;
        activity({
          promptMs: done.timings.promptMs,
          generateMs: done.timings.predictedMs,
          tokensPerSecond: done.timings.tokensPerSecond,
          promptTokens: done.timings.promptTokens,
          totalTokens: done.timings.promptTokens + done.timings.predictedTokens,
        });
      }
      if (done.reasoning) reasoningAll += done.reasoning;
      if (Array.isArray(done.lens)) lensAll.push(...done.lens);

      // A tool call written as text (model or chat template without native tool calls).
      if ((!done.toolCalls || done.toolCalls.length === 0) && done.content) {
        const textCalls = extractTextToolCalls(done.content);
        if (textCalls.length > 0) {
          const isKnown = (n: string) => boundTools.some((b) => b.alias === n || b.toolName === n);
          const known = textCalls.filter((c) => isKnown(c.name));
          replyIsFinal = true;
          if (known.length > 0) {
            // Run them for real. Text after the call is usually an invented result, so it is dropped.
            const cut = done.content.indexOf(known[0].raw);
            done = {
              ...done,
              content: cut > 0 ? done.content.slice(0, cut) : '',
              toolCalls: known.map((c, i) => ({ id: `textcall-${step}-${i}`, name: c.name, argumentsJson: c.argumentsJson })),
            };
          } else if (boundTools.length > 0 && !retriedBadTextCall) {
            // Give the model one chance to use a real tool before reporting the problem.
            retriedBadTextCall = true;
            const real = boundTools.filter((b) => b.serverId !== SKILL_SERVER_ID).map((b) => b.alias);
            messages.push({ role: 'assistant', content: done.content });
            messages.push({
              role: 'user',
              content:
                `(NEXUS note) Nothing happened: "${textCalls[0].name}" is not a real tool, and writing JSON in the reply does not run anything. ` +
                `Call one of the real tools instead (${real.slice(0, 30).join(', ')}). Do not describe results you have not received.`,
            });
            continue;
          } else {
            const names = Array.from(new Set(textCalls.map((c) => c.name))).join(', ');
            const cut = done.content.indexOf(textCalls[0].raw);
            const kept = cut > 0 ? done.content.slice(0, cut).trim() : '';
            const why =
              boundTools.length === 0
                ? toolIssues.length > 0
                  ? `No app tools were available for this message:\n${toolIssues.map((t) => `- ${t}`).join('\n')}`
                  : 'No app tools were available for this message (no MCP server or plugin is enabled).'
                : `This model invented a tool that doesn't exist. Available tools: ${boundTools
                    .filter((b) => b.serverId !== SKILL_SERVER_ID)
                    .map((b) => b.alias)
                    .slice(0, 20)
                    .join(', ')}.`;
            finalReply +=
              (kept ? `${kept}\n\n` : '') +
              `> ⚠️ **Nothing was changed.** The model wrote a tool call as text (\`${names}\`) instead of running a real tool, ` +
              `so its description of the result isn't real.\n>\n> ${why.replace(/\n/g, '\n> ')}\n>\n> ` +
              (boundTools.length === 0
                ? 'Open Plugins (or Tools), connect the server, and try again.'
                : 'Try again, or use a model with tool-calling support (for example Qwen2.5/Qwen3 Instruct, Llama 3.1+ Instruct).');
            break;
          }
        }
      }

      if (!done.toolCalls || done.toolCalls.length === 0) {
        finalReply += done.content || '';
        if (done.finishReason === 'length') {
          const made = done.timings?.predictedTokens ?? 0;
          finalReply +=
            made > 0 && made < params.llamaConfig.maxTokens * 0.9
              ? `\n\n_The engine stopped this reply early (after ${made} tokens; your limit is ${params.llamaConfig.maxTokens}), even after resuming it. Open Settings → System & Engine → Copy diagnostics and send it to get this looked at._`
              : `\n\n_The reply was cut off at the ${params.llamaConfig.maxTokens}-token limit. Raise "Max Tokens" in Models → Engine settings._`;
        }
        break;
      }

      messages.push({
        role: 'assistant',
        content: done.content || null,
        tool_calls: done.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.argumentsJson || '{}' },
        })),
      });
      if (done.content?.trim()) finalReply += `${done.content}\n`;

      for (const tc of done.toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        let argsError: string | null = null;
        try {
          parsedArgs = tc.argumentsJson ? (JSON.parse(tc.argumentsJson) as Record<string, unknown>) : {};
        } catch {
          argsError = `The arguments for ${tc.name} were not valid JSON: ${tc.argumentsJson.slice(0, 200)}`;
        }
        const match =
          boundTools.find((b) => b.alias === tc.name) || boundTools.find((b) => b.toolName === tc.name);
        const traceId = `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

        const fail = (errText: string, base?: Partial<McpToolCallTrace>) => {
          const errTrace: McpToolCallTrace = {
            id: traceId,
            serverId: match?.serverId ?? 'unknown',
            serverName: match?.serverName ?? 'MCP',
            toolName: match?.toolName ?? tc.name,
            args: parsedArgs,
            ...base,
            status: 'error',
            error: errText,
            resultPreview: errText.slice(0, 260),
            fullResult: errText,
          };
          traces.push(errTrace);
          params.onToolResult(errTrace);
          messages.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: errText });
        };

        if (!match) {
          fail(`Tool "${tc.name}" does not exist. Available tools: ${boundTools.map((b) => b.alias).join(', ')}`);
          continue;
        }
        if (argsError) {
          fail(argsError);
          continue;
        }

        const runningTrace: McpToolCallTrace = {
          id: traceId,
          serverId: match.serverId,
          serverName: match.serverName,
          toolName: match.toolName,
          args: parsedArgs,
          status: 'running',
        };
        params.onToolStart(runningTrace);
        activity({ phase: 'tool', activeTool: match.toolName });

        const argCheck = validateMcpToolArgs(match.schema.inputSchema, parsedArgs);
        if (!argCheck.valid) {
          fail(argCheck.errorText, { durationMs: 1 });
          continue;
        }

        const started = Date.now();
        try {
          const res =
            match.serverId === WEB_SERVER_ID
              ? await runWebTool(match.toolName, parsedArgs, webState)
              : match.serverId === SKILL_SERVER_ID
                ? runLoadSkill(parsedArgs, loadable)
                : await untilAbort(desktopMcpExecuteTool(match.serverId, match.toolName, parsedArgs, 'chat'));
          const durationMs = Math.max(1, Date.now() - started);
          toolMsTotal += durationMs;
          const doneTrace: McpToolCallTrace = {
            ...runningTrace,
            status: res.isError ? 'error' : 'skipped' in res && res.skipped ? 'skipped' : 'success',
            durationMs,
            resultPreview: res.contentText.slice(0, 260),
            fullResult: res.contentText,
            error: res.isError ? res.contentText : undefined,
          };
          traces.push(doneTrace);
          params.onToolResult(doneTrace);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: clipToolResult(res.contentText),
          });
        } catch (err: unknown) {
          if (params.signal.aborted) {
            fail(`Stopped by you while ${match.toolName} was running.`, { durationMs: Math.max(1, Date.now() - started) });
            throw new Error('Generation stopped by user.');
          }
          const msg = cleanIpcError(err instanceof Error ? err.message : 'Tool execution error');
          toolMsTotal += Math.max(1, Date.now() - started);
          fail(`Error executing ${match.toolName}: ${msg}`, { durationMs: Math.max(1, Date.now() - started) });
        }
        activity({ toolCalls: traces.length, toolMs: toolMsTotal });
      }

      if (step === MAX_TOOL_STEPS - 1) {
        finalReply += `\n\n_Stopped after ${MAX_TOOL_STEPS} tool rounds._`;
      }
    }
  } finally {
    params.signal.removeEventListener('abort', abortListener);
    unlisten();
  }

  // Say plainly when an enabled app server couldn't be used, so a reply that claims it did something isn't trusted.
  // Only for servers the message is about (e.g. "…in Blender"), so plain chats stay clean.
  const promptLower = params.prompt.toLowerCase();
  const relevantIssues = toolIssues.filter((t) => {
    const word = t.split(/[\s:(]/)[0].toLowerCase();
    return word.length >= 3 && (promptLower.includes(word) || Boolean(params.activeSkill));
  });
  if (relevantIssues.length > 0 && traces.length === 0 && !finalReply.includes('Nothing was changed')) {
    finalReply +=
      `\n\n> ⚠️ Not connected, so no actions ran in these apps:\n${relevantIssues.map((t) => `> - ${t}`).join('\n')}`;
    replyIsFinal = true;
  }

  return {
    reply: finalReply.trim(),
    reasoning: reasoningAll,
    toolCalls: traces,
    modelLabel,
    timings: lastTimings,
    lens: lensAll,
    replyIsFinal,
  };
}

/**
 * Thought Lens fork: continue the reply as if the model had picked a different word.
 * `prefix` is the original reply up to that point plus the alternative word.
 */
export async function runDesktopLensFork(params: LensForkParams): Promise<{ continuation: string; lens: LensToken[] }> {
  const api = getElectronApi();
  const status = await desktopLlamaServerStatus();
  if (!status?.running) throw new Error('Load the model first: send any message to start it.');
  const off = api.llama.onToken((ev) => {
    if (ev?.requestId !== params.requestId || ev.kind !== 'content' || !ev.delta) return;
    params.onToken(ev.delta);
    if (ev.lens) params.onLens(ev.lens);
  });
  const stop = () => void desktopLlamaStopGeneration(params.requestId).catch(() => {});
  params.signal.addEventListener('abort', stop, { once: true });
  try {
    const done = await api.llama.streamChat({
      requestId: params.requestId,
      messages: [
        { role: 'system', content: buildSystemPrompt(params) },
        ...params.history.slice(-24),
        { role: 'user', content: params.prompt },
      ],
      prefill: params.prefix,
      logprobs: true,
      thinkingOverride: 'off',
    });
    return { continuation: done.content, lens: done.lens ?? [] };
  } catch (err: unknown) {
    throw new Error(cleanIpcError(err instanceof Error ? err.message : String(err)));
  } finally {
    params.signal.removeEventListener('abort', stop);
    off();
  }
}

export async function desktopWebSettings(): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  if (!isDesktopRuntime()) return { hasBraveKey: false };
  return await getElectronApi().web.getSettings();
}

export async function desktopSetBraveKey(key: string): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  return await getElectronApi().web.setBraveKey(key);
}

export async function desktopSetTavilyKey(key: string): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  return await getElectronApi().web.setTavilyKey(key);
}

/** Storage locations API, or null outside the desktop app. */
export function desktopStorage(): StorageApi | null {
  return isDesktopRuntime() ? getElectronApi().storage : null;
}

export function desktopCivitai(): CivitaiApi | null {
  return isDesktopRuntime() ? getElectronApi().civitai : null;
}
