import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import {
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpToolCallTrace,
  McpToolSchema,
  ModelDownloadProgress,
  NexusCapabilities,
  NexusMcpServer,
  SectorTelemetryState,
} from '../types/nexus';
import { formatBytes, validateMcpToolArgs } from './nexusLogic';

export interface TauriSystemTelemetry {
  runtime: string;
  os: string;
  arch: string;
  tauriVersion: string;
  appVersion: string;
  modelsDir: string;
}

interface RustGgufInspection {
  version: number;
  tensorCount: number;
  kvCount: number;
  arch?: string | null;
  modelName?: string | null;
  hasTokenizer: boolean;
  sizeBytes: number;
}

interface RustLocalModelManifest {
  id: string;
  provider: string;
  name: string;
  author: string;
  modelType: string;
  format: string;
  sizeLabel: string;
  downloadUrl: string;
  repoUrl: string;
  downloadedAt: string;
  localFilePath?: string | null;
  sizeBytes?: number | null;
  isLocalGguf?: boolean | null;
  ggufMeta?: RustGgufInspection | null;
}

interface RustLlamaStreamedToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

interface RustLlamaDoneEvent {
  requestId: string;
  content: string;
  toolCalls: RustLlamaStreamedToolCall[];
}

export function isTauriDesktopRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function getDesktopTelemetry(): Promise<TauriSystemTelemetry | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await invoke<TauriSystemTelemetry>('get_system_telemetry');
  } catch {
    return null;
  }
}

function mapRustManifestToInstalled(m: RustLocalModelManifest): InstalledExternalModel {
  const provider =
    m.provider === 'civitai' || m.provider === 'civitai_red' ? m.provider : 'huggingface';
  const format: InstalledExternalModel['format'] =
    m.format === 'gguf' || m.format === 'safetensors' || m.format === 'bin'
      ? m.format
      : 'manifest';
  const localPath = m.localFilePath || '.nexus-models';
  const fileName =
    localPath.split(/[/\\]/).pop() || `${m.name.replace(/[^a-zA-Z0-9._-]/g, '_')}.${format}`;

  return {
    id: m.id,
    provider,
    name: m.name,
    author: m.author,
    modelType: m.modelType,
    baseModel: m.ggufMeta?.arch || (m.isLocalGguf ? 'llama.cpp' : undefined),
    downloads: 0,
    likes: 0,
    tags: m.isLocalGguf ? ['gguf'] : [format],
    description: m.ggufMeta
      ? `Local GGUF v${m.ggufMeta.version} (${m.ggufMeta.tensorCount} tensors${m.ggufMeta.arch ? `, ${m.ggufMeta.arch}` : ''}).`
      : `${m.modelType} saved locally.`,
    downloadUrl: m.downloadUrl,
    repoUrl: m.repoUrl,
    fileName,
    sizeLabel: m.sizeLabel,
    previewImage: null,
    installedAt: m.downloadedAt,
    localPath,
    localFilePath: m.localFilePath ?? undefined,
    verifiedBytes: m.sizeBytes ?? undefined,
    sizeBytes: m.sizeBytes ?? undefined,
    format,
    isLocalGguf: Boolean(m.isLocalGguf || format === 'gguf'),
    ggufMeta: m.ggufMeta
      ? {
          version: m.ggufMeta.version,
          tensorCount: m.ggufMeta.tensorCount,
          kvCount: m.ggufMeta.kvCount,
          arch: m.ggufMeta.arch ?? null,
          modelName: m.ggufMeta.modelName ?? null,
          hasTokenizer: m.ggufMeta.hasTokenizer,
        }
      : null,
    status: 'ready',
  };
}

export async function tauriGetModelsStorageDir(): Promise<string> {
  return await invoke<string>('models_get_storage_dir');
}

export async function tauriSetModelsStorageDir(path: string): Promise<string> {
  return await invoke<string>('models_set_storage_dir', { path });
}

export async function tauriListInstalledModels(): Promise<InstalledExternalModel[]> {
  const raw = await invoke<RustLocalModelManifest[]>('list_local_models');
  return Array.isArray(raw) ? raw.map(mapRustManifestToInstalled) : [];
}

export async function syncInstalledModelToDesktop(
  model: InstalledExternalModel,
): Promise<InstalledExternalModel[]> {
  if (!isTauriDesktopRuntime()) return [];
  try {
    const raw = await invoke<RustLocalModelManifest[]>('save_local_model_manifest', {
      manifest: {
        id: model.id,
        provider: model.provider,
        name: model.name,
        author: model.author,
        modelType: model.modelType,
        format: model.format || model.fileName.split('.').pop() || 'safetensors',
        sizeLabel: model.sizeLabel,
        downloadUrl: model.downloadUrl,
        repoUrl: model.repoUrl,
        downloadedAt: model.installedAt,
        localFilePath: model.localFilePath || null,
        sizeBytes: model.sizeBytes || null,
        isLocalGguf: Boolean(model.isLocalGguf),
        ggufMeta: model.ggufMeta
          ? {
              version: model.ggufMeta.version,
              tensorCount: model.ggufMeta.tensorCount,
              kvCount: model.ggufMeta.kvCount,
              arch: model.ggufMeta.arch ?? null,
              modelName: model.ggufMeta.modelName ?? null,
              hasTokenizer: Boolean(model.ggufMeta.hasTokenizer),
              sizeBytes: model.sizeBytes || 0,
            }
          : null,
      },
    });
    return Array.isArray(raw) ? raw.map(mapRustManifestToInstalled) : [];
  } catch {
    return [];
  }
}

export async function removeInstalledModelFromDesktop(
  id: string,
): Promise<InstalledExternalModel[]> {
  if (!isTauriDesktopRuntime()) return [];
  try {
    const raw = await invoke<RustLocalModelManifest[]>('delete_local_model', { id });
    return Array.isArray(raw) ? raw.map(mapRustManifestToInstalled) : [];
  } catch {
    return [];
  }
}

export async function tauriImportGgufPath(
  filePath: string,
  customName?: string,
): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
  const manifest = await invoke<RustLocalModelManifest>('models_import_gguf', {
    filePath,
    customName: customName ?? null,
  });
  const model = mapRustManifestToInstalled(manifest);
  const models = await tauriListInstalledModels();
  return { model, models };
}

export async function tauriDownloadModel(
  item: ExternalModelCatalogItem,
  onProgress: (p: ModelDownloadProgress) => void,
): Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }> {
  let unlisten: UnlistenFn | null = null;
  try {
    unlisten = await listen<{
      id: string;
      downloadedBytes: number;
      totalBytes: number;
      percent: number;
      status: string;
    }>('model-download-progress', (ev) => {
      if (ev.payload?.id !== item.id) return;
      onProgress({
        id: item.id,
        name: item.name,
        downloadedBytes: ev.payload.downloadedBytes,
        totalBytes: ev.payload.totalBytes,
        percent: ev.payload.percent,
        status:
          ev.payload.status === 'ready'
            ? 'ready'
            : ev.payload.status === 'verifying'
              ? 'verifying'
              : 'downloading',
      });
    });

    const inspection = await invoke<RustGgufInspection>('models_download_gguf', {
      id: item.id,
      url: item.downloadUrl,
      fileName: item.fileName,
    });

    const modelsDir = await tauriGetModelsStorageDir();
    const safeSlug = item.id.replace(/[^a-zA-Z0-9.-]/g, '_');
    const safeFile = item.fileName.split(/[/\\]/).pop() || 'model.bin';
    const sep = modelsDir.includes('\\') ? '\\' : '/';
    const localFilePath = `${modelsDir}${sep}${safeSlug}${sep}${safeFile}`;
    const isGguf = safeFile.toLowerCase().endsWith('.gguf') || inspection.version > 0;
    const extLower = safeFile.split('.').pop()?.toLowerCase();
    const format: InstalledExternalModel['format'] = isGguf
      ? 'gguf'
      : extLower === 'safetensors'
        ? 'safetensors'
        : extLower === 'bin'
          ? 'bin'
          : 'manifest';

    const installedModel: InstalledExternalModel = {
      ...item,
      installedAt: new Date().toISOString(),
      localPath: `${modelsDir}${sep}${safeSlug}`,
      localFilePath,
      verifiedBytes: inspection.sizeBytes,
      sizeBytes: inspection.sizeBytes,
      sizeLabel: inspection.sizeBytes > 0 ? formatBytes(inspection.sizeBytes) : item.sizeLabel,
      format,
      isLocalGguf: isGguf,
      ggufMeta:
        inspection.version > 0
          ? {
              version: inspection.version,
              tensorCount: inspection.tensorCount,
              kvCount: inspection.kvCount,
              arch: inspection.arch ?? null,
              modelName: inspection.modelName ?? null,
              hasTokenizer: inspection.hasTokenizer,
            }
          : null,
      status: 'ready',
    };

    const models = await syncInstalledModelToDesktop(installedModel);
    onProgress({
      id: item.id,
      name: item.name,
      downloadedBytes: inspection.sizeBytes,
      totalBytes: inspection.sizeBytes,
      percent: 100,
      status: 'ready',
    });
    return { model: installedModel, models };
  } finally {
    if (unlisten) unlisten();
  }
}

export async function tauriSearchModelsCatalog(
  provider: 'huggingface' | 'civitai' | 'civitai_red',
  query: string,
  ggufOnly: boolean,
): Promise<ExternalModelCatalogItem[]> {
  if (provider === 'huggingface') {
    const searchParam = query.trim() ? `&search=${encodeURIComponent(query.trim())}` : '';
    const filterParam = ggufOnly ? '&filter=gguf' : '';
    const url = `https://huggingface.co/api/models?sort=downloads&direction=-1&limit=14&full=true${filterParam}${searchParam}`;
    const data = await invoke<
      Array<{
        id?: string;
        author?: string;
        pipeline_tag?: string;
        downloads?: number;
        likes?: number;
        tags?: string[];
        siblings?: Array<{ rfilename?: string; size?: number }>;
      }>
    >('models_fetch_json', { url });
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => typeof item.id === 'string' && item.id.length > 0)
      .map((item) => {
        const repoId = item.id as string;
        const parts = repoId.split('/');
        const author = item.author || (parts.length > 1 ? parts[0] : 'huggingface');
        const shortName = parts.length > 1 ? parts.slice(1).join('/') : repoId;
        const siblings = Array.isArray(item.siblings) ? item.siblings : [];
        const ggufFiles = siblings.filter((s) => /\.gguf$/i.test(s.rfilename || ''));
        const preferredFile =
          ggufFiles.find((s) => /q4_k_m/i.test(s.rfilename || '')) ||
          ggufFiles.find((s) => /q4_k_s|q5_k_m|q4_0/i.test(s.rfilename || '')) ||
          ggufFiles[0] ||
          (!ggufOnly ? siblings.find((s) => /\.(safetensors|bin)$/i.test(s.rfilename || '')) || siblings[0] : undefined);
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
    payload = await invoke<{ items?: Array<Record<string, unknown>> }>('models_fetch_json', {
      url: primaryUrl,
    });
  } catch {
    if (provider === 'civitai_red') {
      payload = await invoke<{ items?: Array<Record<string, unknown>> }>('models_fetch_json', {
        url: `https://civitai.com/api/v1/models?sort=Most%20Downloaded&limit=12&nsfw=false${qParam}`,
      });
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

export async function tauriLlamaGetConfig(): Promise<LlamaRuntimeConfig | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await invoke<LlamaRuntimeConfig>('llama_get_config');
  } catch {
    return null;
  }
}

export async function tauriLlamaUpdateConfig(
  config: LlamaRuntimeConfig,
): Promise<LlamaRuntimeConfig> {
  return await invoke<LlamaRuntimeConfig>('llama_update_config', { config });
}

export async function tauriLlamaServerStatus(): Promise<LlamaServerStatus | null> {
  if (!isTauriDesktopRuntime()) return null;
  try {
    return await invoke<LlamaServerStatus>('llama_server_status');
  } catch {
    return null;
  }
}

export async function tauriLlamaStartServer(
  modelPath: string,
  modelId: string | null,
  modelName: string | null,
  config: LlamaRuntimeConfig,
): Promise<LlamaServerStatus> {
  return await invoke<LlamaServerStatus>('llama_start_server', {
    modelPath,
    modelId,
    modelName,
    config,
  });
}

export async function tauriLlamaStopServer(): Promise<LlamaServerStatus> {
  return await invoke<LlamaServerStatus>('llama_stop_server');
}

export async function tauriLlamaStopGeneration(requestId: string): Promise<boolean> {
  return await invoke<boolean>('llama_stop_generation', { requestId });
}

export async function tauriMcpConnect(server: NexusMcpServer): Promise<{
  id: string;
  status: string;
  pid?: number | null;
  tools: McpToolSchema[];
  lastError?: string | null;
}> {
  return await invoke('mcp_connect_server', {
    config: {
      id: server.id,
      name: server.name,
      transport: server.transport,
      endpoint: server.endpoint,
      args: server.args ?? null,
      cwd: server.cwd ?? null,
      env: server.env ?? null,
      headers: server.headers ?? null,
    },
  });
}

export async function tauriMcpDisconnect(id: string): Promise<void> {
  if (!isTauriDesktopRuntime()) return;
  await invoke('mcp_disconnect_server', { id });
}

export async function tauriMcpExecuteTool(
  id: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ contentText: string; isError: boolean }> {
  const res = (await invoke('mcp_execute_tool', { id, toolName, args })) as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string; mimeType?: string }>;
  };
  const parts = Array.isArray(res?.content) ? res.content : [];
  const textPieces = parts.map((p) => {
    if (typeof p.text === 'string') return p.text;
    if (p.type === 'image' && p.mimeType) return `[Image ${p.mimeType}]`;
    return JSON.stringify(p);
  });
  return {
    contentText: textPieces.join('\n').trim() || JSON.stringify(res ?? {}, null, 2),
    isError: Boolean(res?.isError),
  };
}

export async function runDesktopLlamaMcpChatLoop(params: {
  requestId: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  threadTitle: string;
  capabilities: NexusCapabilities;
  knowledgeNotes: string[];
  activeTools: string[];
  mcpServers: NexusMcpServer[];
  installedMatch?: InstalledExternalModel;
  llamaConfig: LlamaRuntimeConfig;
  sectorContext?: SectorTelemetryState;
  signal: AbortSignal;
  onMeta: (meta: { providerUsed: 'local-llamacpp'; modelLabel: string }) => void;
  onToken: (delta: string) => void;
  onToolStart: (trace: McpToolCallTrace) => void;
  onToolResult: (trace: McpToolCallTrace) => void;
}): Promise<{ reply: string; toolCalls: McpToolCallTrace[]; modelLabel: string }> {
  let status = await tauriLlamaServerStatus();
  if (!status?.running && params.installedMatch?.localFilePath) {
    status = await tauriLlamaStartServer(
      params.installedMatch.localFilePath,
      params.installedMatch.id,
      params.installedMatch.name,
      params.llamaConfig,
    );
  }
  if (!status?.running) {
    throw new Error(
      `Local llama.cpp server is not running on ${params.llamaConfig.host}:${params.llamaConfig.port}. Load a GGUF model in Models Hub first.`,
    );
  }

  const modelLabel =
    status.activeModelName || params.installedMatch?.name || 'llama-server (Local GGUF)';
  params.onMeta({ providerUsed: 'local-llamacpp', modelLabel });

  // Connect enabled MCP servers in Rust if not already connected & collect tool schemas
  const boundTools: Array<{
    alias: string;
    serverId: string;
    serverName: string;
    toolName: string;
    schema: McpToolSchema;
  }> = [];
  const usedAliases = new Set<string>();

  for (const srv of params.mcpServers) {
    if (!srv.enabled) continue;
    let tools = srv.discoveredTools || [];
    if (srv.status !== 'connected' || tools.length === 0) {
      try {
        const res = await tauriMcpConnect(srv);
        if (res.status === 'connected') {
          tools = res.tools || [];
        }
      } catch {
        continue;
      }
    }
    for (const t of tools) {
      const safeBase = t.name.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48) || 'mcp_tool';
      const alias = !usedAliases.has(safeBase)
        ? safeBase
        : `${srv.id.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 14)}__${safeBase}`.slice(0, 62);
      usedAliases.add(alias);
      boundTools.push({
        alias,
        serverId: srv.id,
        serverName: srv.name,
        toolName: t.name,
        schema: t,
      });
    }
  }

  const systemInstruction = [
    'You are NEXUS AI (v2.4.7), an articulate AI assistant whose motto is "Think Further — Humanity Amplified".',
    'Support clean Markdown formatting and fenced code blocks.',
    `Conversation Topic: ${params.threadTitle}`,
    `Tuning Profile: Creativity ${params.capabilities.creativity}%, Reasoning ${params.capabilities.reasoning}%, Context ${params.capabilities.context}%, Multimodal ${params.capabilities.multimodal}%.`,
    params.sectorContext?.syncToChat
      ? `Authoritative Live Station Telemetry: Sector "${params.sectorContext.sectorName}", Coordinates ${params.sectorContext.lat} lat, ${params.sectorContext.lon} lon, Ambient ${params.sectorContext.temperatureC}°C (${params.sectorContext.weatherLabel}).`
      : '',
    params.knowledgeNotes.length > 0
      ? `Active Knowledge Context:\n- ${params.knowledgeNotes.join('\n- ')}`
      : '',
    params.activeTools.length > 0
      ? `Active Cognitive Modes: ${params.activeTools.join(', ')}.`
      : '',
    boundTools.length > 0
      ? `Connected MCP Tools Available (${boundTools.length}): ${boundTools.map((b) => `${b.alias} (${b.serverName})`).join(', ')}.`
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
    ...params.history.slice(-14).map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: params.prompt },
  ];

  const openAiTools =
    boundTools.length > 0
      ? boundTools.map((b) => ({
          type: 'function',
          function: {
            name: b.alias,
            description: b.schema.description || `MCP tool ${b.toolName} from ${b.serverName}`,
            parameters: b.schema.inputSchema || { type: 'object', properties: {} },
          },
        }))
      : null;

  const abortListener = () => {
    void tauriLlamaStopGeneration(params.requestId).catch(() => {});
  };
  params.signal.addEventListener('abort', abortListener, { once: true });

  const traces: McpToolCallTrace[] = [];
  let finalReply = '';
  let unlisten: UnlistenFn | null = null;

  try {
    unlisten = await listen<{ requestId: string; delta: string }>('llama-token', (ev) => {
      if (ev.payload?.requestId === params.requestId && ev.payload.delta) {
        params.onToken(ev.payload.delta);
      }
    });

    for (let step = 0; step < 6; step++) {
      if (params.signal.aborted) throw new Error('Generation stopped by user.');

      const done = await invoke<RustLlamaDoneEvent>('llama_stream_chat', {
        requestId: params.requestId,
        messages,
        tools: openAiTools,
      });

      if (!done.toolCalls || done.toolCalls.length === 0) {
        finalReply += done.content || '';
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

      for (const tc of done.toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.argumentsJson ? JSON.parse(tc.argumentsJson) : {};
        } catch {
          parsedArgs = {};
        }

        const match =
          boundTools.find((b) => b.alias === tc.name) ||
          boundTools.find((b) => b.toolName === tc.name);
        const traceId = `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

        if (!match) {
          const errText = `Tool "${tc.name}" is not registered on any connected MCP server.`;
          const errTrace: McpToolCallTrace = {
            id: traceId,
            serverId: 'unknown',
            serverName: 'MCP',
            toolName: tc.name,
            args: parsedArgs,
            status: 'error',
            error: errText,
          };
          traces.push(errTrace);
          params.onToolResult(errTrace);
          messages.push({ role: 'tool', tool_call_id: tc.id, name: tc.name, content: errText });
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

        const argCheck = validateMcpToolArgs(match.schema.inputSchema, parsedArgs);
        if (!argCheck.valid) {
          const errTrace: McpToolCallTrace = {
            ...runningTrace,
            status: 'error',
            durationMs: 1,
            error: argCheck.errorText,
            resultPreview: argCheck.errorText.slice(0, 260),
            fullResult: argCheck.errorText,
          };
          traces.push(errTrace);
          params.onToolResult(errTrace);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: argCheck.errorText,
          });
          continue;
        }

        const started = Date.now();
        try {
          const res = await tauriMcpExecuteTool(match.serverId, match.toolName, parsedArgs);
          const doneTrace: McpToolCallTrace = {
            ...runningTrace,
            status: res.isError ? 'error' : 'success',
            durationMs: Math.max(1, Date.now() - started),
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
            content: res.contentText,
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : 'Tool execution error';
          const errTrace: McpToolCallTrace = {
            ...runningTrace,
            status: 'error',
            durationMs: Math.max(1, Date.now() - started),
            error: msg,
            resultPreview: msg,
            fullResult: msg,
          };
          traces.push(errTrace);
          params.onToolResult(errTrace);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.name,
            content: `Error executing ${match.toolName}: ${msg}`,
          });
        }
      }
      if (done.content?.trim()) {
        finalReply += `${done.content}\n`;
      }
    }
  } finally {
    params.signal.removeEventListener('abort', abortListener);
    if (unlisten) unlisten();
  }

  return {
    reply: finalReply.trim() || 'Local GGUF response completed.',
    toolCalls: traces,
    modelLabel,
  };
}
