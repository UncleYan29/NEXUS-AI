import {
  LensForkParams,
  LensToken,
  LlamaRuntimeCandidate,
  LlamaRuntimeInfo,
  LlamaRuntimeInstallProgress,
  LocalChatLoopParams,
  LocalChatLoopResult,
  BuildReadinessInfo,
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpToolSchema,
  NexusMcpServer,
  CloudApi,
  PluginsApi,
  StorageApi,
  CivitaiApi,
  MediaStudioApi,
  MindSliderInfo,
  MindSliderProgress,
  MindSlidersState,
} from '../types/nexus';
import { parseSseLines } from './nexusLogic';
import {
  getDesktopTelemetry as getTauriTelemetry,
  isTauriDesktopRuntime,
  removeInstalledModelFromDesktop,
  runDesktopLlamaMcpChatLoop as tauriRunChatLoop,
  syncInstalledModelToDesktop,
  tauriDownloadModel,
  tauriGetModelsStorageDir,
  tauriImportGgufPath,
  tauriListInstalledModels,
  tauriLlamaGetConfig,
  tauriLlamaServerStatus,
  tauriLlamaStartServer,
  tauriLlamaStopGeneration,
  tauriLlamaStopServer,
  tauriLlamaUpdateConfig,
  tauriMcpConnect,
  tauriMcpDisconnect,
  tauriMcpExecuteTool,
  tauriSearchModelsCatalog,
  tauriSetModelsStorageDir,
  TauriSystemTelemetry,
} from './tauriBridge';

export type DesktopSystemTelemetry = TauriSystemTelemetry & {
  electronVersion?: string;
};

export function isDesktopRuntime(): boolean {
  return isTauriDesktopRuntime();
}

export function getDesktopRuntimeName(): 'electron' | 'tauri' | 'web' {
  return isTauriDesktopRuntime() ? 'tauri' : 'web';
}

export async function getDesktopTelemetry(): Promise<DesktopSystemTelemetry | null> {
  return await getTauriTelemetry();
}

export async function desktopGetApprovalMode(): Promise<'restricted' | 'full'> {
  return 'restricted';
}
export async function desktopSetApprovalMode(mode: 'restricted' | 'full'): Promise<'restricted' | 'full'> {
  return mode;
}

export async function desktopOpenExternal(url: string): Promise<void> {
  window.open(url, '_blank', 'noopener');
}

export function desktopCloud(): CloudApi | null {
  return null;
}

export function desktopPlugins(): PluginsApi | null {
  return null;
}

export function desktopMedia(): MediaStudioApi | null {
  return null;
}
export function mediaUrl(file: string): string {
  return file;
}

export async function desktopDreamComplete(
  _requestId: string,
  _messages: Array<{ role: 'system' | 'user'; content: string }>,
  _onToken?: () => void,
): Promise<string> {
  throw new Error('Dream Mode needs the desktop app.');
}

export async function desktopMindList(): Promise<MindSlidersState | null> {
  return null;
}
export async function desktopMindCreate(_payload: { name: string; positive: string; negative: string }): Promise<MindSliderInfo> {
  throw new Error('Mind Sliders need the desktop app.');
}
export async function desktopMindSetScale(_id: string, _scale: number): Promise<MindSliderInfo | null> {
  return null;
}
export async function desktopMindRemove(_id: string): Promise<boolean> {
  return false;
}
export async function desktopMindReload(): Promise<LlamaServerStatus | null> {
  return null;
}
export function desktopOnMindProgress(_cb: (p: MindSliderProgress) => void): () => void {
  return () => {};
}

export async function desktopEngineLogTail(): Promise<string> {
  return '';
}

export async function desktopOpenDataFolder(): Promise<void> {
  // Not available in the legacy Tauri/web build.
}

export async function desktopCancelModelDownload(_id: string): Promise<boolean> {
  return false;
}

export async function runDesktopLensFork(_params: LensForkParams): Promise<{ continuation: string; lens: LensToken[] }> {
  throw new Error('Thought Lens needs the desktop app.');
}
export async function desktopSetTavilyKey(_key: string): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  return { hasBraveKey: false, hasTavilyKey: false };
}
export async function desktopWebSettings(): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  return { hasBraveKey: false };
}
export async function desktopSetBraveKey(_key: string): Promise<{ hasBraveKey: boolean; hasTavilyKey?: boolean }> {
  return { hasBraveKey: false };
}

export async function getBuildReadinessInfo(): Promise<BuildReadinessInfo | null> {
  try {
    const r = await fetch('/api/system/build-info');
    return (await r.json()) as BuildReadinessInfo;
  } catch {
    return null;
  }
}

export const desktopGetModelsStorageDir = tauriGetModelsStorageDir;
export const desktopSetModelsStorageDir = tauriSetModelsStorageDir;
export const desktopListInstalledModels = tauriListInstalledModels;
export { syncInstalledModelToDesktop, removeInstalledModelFromDesktop };

export async function desktopPickGgufPath(): Promise<string | null> {
  return null;
}

export const desktopImportGgufPath = tauriImportGgufPath;
export const desktopDownloadModel = tauriDownloadModel;
export const desktopSearchModelsCatalog = tauriSearchModelsCatalog;
export const desktopLlamaGetConfig = tauriLlamaGetConfig;
export const desktopLlamaUpdateConfig = tauriLlamaUpdateConfig;
export const desktopLlamaServerStatus = tauriLlamaServerStatus;

export async function desktopLlamaDetectHardware(): Promise<void> {
  await tauriLlamaServerStatus();
}

export const desktopLlamaStartServer = tauriLlamaStartServer;
export const desktopLlamaStopServer = tauriLlamaStopServer;
export const desktopLlamaStopGeneration = tauriLlamaStopGeneration;

export const desktopMcpConnect = tauriMcpConnect as (server: NexusMcpServer) => Promise<{
  id: string;
  status: string;
  pid?: number | null;
  latencyMs?: number;
  tools: McpToolSchema[];
  lastError?: string | null;
}>;
export const desktopMcpDisconnect = tauriMcpDisconnect;
export async function desktopMcpExecuteTool(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
  _source: 'chat' | 'manual' = 'manual',
  _timeoutMs?: number,
): Promise<{ contentText: string; isError: boolean }> {
  return await tauriMcpExecuteTool(id, toolName, args);
}

export async function desktopMcpCancelCalls(_id?: string): Promise<number> {
  return 0;
}

/** Legacy Tauri/web path: adapts the shared loop parameters to the old Tauri loop. */
export async function runDesktopLlamaMcpChatLoop(params: LocalChatLoopParams): Promise<LocalChatLoopResult> {
  const res = await tauriRunChatLoop({
    requestId: params.requestId,
    prompt: params.prompt,
    history: params.history,
    threadTitle: 'Conversation',
    capabilities: { creativity: 70, reasoning: 70, context: 70, multimodal: 70 },
    knowledgeNotes: params.knowledgeNotes,
    activeTools: params.styleInstructions,
    mcpServers: params.mcpServers,
    installedMatch: params.installedMatch,
    llamaConfig: params.llamaConfig,
    sectorContext: params.sectorContext,
    signal: params.signal,
    onMeta: params.onMeta,
    onToken: params.onToken,
    onToolStart: params.onToolStart,
    onToolResult: params.onToolResult,
  });
  return { ...res, reasoning: '', timings: null, lens: [] };
}

const ENGINE_ONLY_IN_ELECTRON =
  'The built-in AI engine installer is part of the Windows desktop (Electron) build.';

export async function desktopRuntimeList(): Promise<{ installed: LlamaRuntimeInfo[]; active: LlamaRuntimeInfo | null }> {
  return { installed: [], active: null };
}
export async function desktopRuntimeCandidates(_force = false): Promise<LlamaRuntimeCandidate[]> {
  throw new Error(ENGINE_ONLY_IN_ELECTRON);
}
export async function desktopRuntimeInstall(
  _assetName: string,
  _onProgress: (p: LlamaRuntimeInstallProgress) => void,
): Promise<LlamaRuntimeInfo> {
  throw new Error(ENGINE_ONLY_IN_ELECTRON);
}
export async function desktopRuntimeCancelInstall(): Promise<boolean> {
  return false;
}
export async function desktopRuntimeSetActive(_id: string): Promise<LlamaRuntimeInfo> {
  throw new Error(ENGINE_ONLY_IN_ELECTRON);
}
export async function desktopRuntimeRemove(_id: string): Promise<LlamaRuntimeInfo[]> {
  return [];
}
export async function desktopRuntimePickCustom(): Promise<LlamaRuntimeInfo | null> {
  throw new Error(ENGINE_ONLY_IN_ELECTRON);
}
export function desktopOnMcpState(
  _cb: (state: { id: string; status: string; pid: number | null; tools: McpToolSchema[]; lastError: string | null }) => void,
): () => void {
  return () => {};
}

export async function desktopGeocodeSector(query: string): Promise<{
  results: Array<{ id: string; name: string; label: string; lat: number; lon: number }>;
}> {
  const resp = await fetch(`/api/telemetry/geocode?q=${encodeURIComponent(query)}`);
  const data = (await resp.json()) as {
    results?: Array<{ id: string; name: string; label: string; lat: number; lon: number }>;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || 'Location search failed.');
  }
  return { results: data.results || [] };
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
  const url = `/api/telemetry/weather?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}${
    resolveName ? '&resolveName=1' : ''
  }`;
  const resp = await fetch(url);
  const data = (await resp.json()) as {
    lat?: number;
    lon?: number;
    temperatureC?: number;
    weatherCode?: number;
    windKmh?: number;
    resolvedPlace?: string | null;
    updatedAt?: string;
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(data.error || 'Weather lookup failed.');
  }
  return {
    lat: typeof data.lat === 'number' ? data.lat : lat,
    lon: typeof data.lon === 'number' ? data.lon : lon,
    temperatureC: typeof data.temperatureC === 'number' ? data.temperatureC : 21,
    weatherCode: Number(data.weatherCode ?? 0),
    windKmh: typeof data.windKmh === 'number' ? data.windKmh : 0,
    resolvedPlace: data.resolvedPlace ?? null,
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
}

export async function desktopStopCloudChat(requestId: string): Promise<void> {
  await fetch('/api/chat/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestId }),
  }).catch(() => {});
}

export async function desktopStreamCloudChat(params: {
  requestBody: Record<string, unknown> & { requestId: string };
  signal: AbortSignal;
  onEvent: (event: string, payload: Record<string, unknown>) => void;
}): Promise<void> {
  const response = await fetch('/api/chat/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify(params.requestBody),
  });

  if (!response.ok || !response.body) {
    throw new Error(`Chat stream request failed (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let carry = '';
  let streamErrorMsg: string | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const text = decoder.decode(value, { stream: true });
    const parsed = parseSseLines(carry, text);
    carry = parsed.rest;

    for (const ev of parsed.events) {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(ev.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (ev.event === 'error' && !payload.aborted && typeof payload.error === 'string') {
        streamErrorMsg = payload.error;
      }
      params.onEvent(ev.event, payload);
    }
  }

  if (streamErrorMsg) {
    throw new Error(streamErrorMsg);
  }
}

export type { ExternalModelCatalogItem, InstalledExternalModel, LlamaRuntimeConfig, LlamaServerStatus };

export function desktopStorage(): StorageApi | null {
  return null;
}

export function desktopCivitai(): CivitaiApi | null {
  return null;
}
