import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import type {
  BuildReadinessInfo,
  InstalledExternalModel,
  LensToken,
  LlamaGenerationTimings,
  LlamaRuntimeCandidate,
  LlamaRuntimeInfo,
  LlamaRuntimeInstallProgress,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpToolSchema,
  McpTransport,
  CloudApi,
  PluginsApi,
  StorageApi,
  CivitaiApi,
  StorageProgress,
  MediaProgress,
  MediaStudioApi,
  MindSliderInfo,
  MindSliderProgress,
  MindSlidersState,
  ModelDownloadProgress,
} from '../src/types/nexus';

export interface ElectronSystemTelemetry {
  runtime: string;
  os: string;
  arch: string;
  electronVersion: string;
  tauriVersion: string;
  appVersion: string;
  modelsDir: string;
}

export interface ElectronLlamaStreamResult {
  requestId: string;
  content: string;
  reasoning: string;
  timings: LlamaGenerationTimings | null;
  firstTokenMs: number | null;
  lens: LensToken[];
  toolCalls: Array<{
    id: string;
    name: string;
    argumentsJson: string;
  }>;
  finishReason?: string | null;
}

export interface ElectronMcpState {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  status: 'connected' | 'connecting' | 'standby' | 'error';
  pid: number | null;
  latencyMs?: number;
  tools: McpToolSchema[];
  lastError: string | null;
}

export interface NexusElectronApi {
  readonly isElectron: true;
  system: {
    getTelemetry: () => Promise<ElectronSystemTelemetry>;
    getBuildInfo: () => Promise<BuildReadinessInfo>;
    openExternal: (url: string) => Promise<boolean>;
    openDataFolder: () => Promise<boolean>;
  };
  models: {
    getStorageDir: () => Promise<string>;
    setStorageDir: (dir: string) => Promise<string>;
    listInstalled: () => Promise<InstalledExternalModel[]>;
    saveManifest: (manifest: InstalledExternalModel) => Promise<InstalledExternalModel[]>;
    deleteModel: (id: string) => Promise<InstalledExternalModel[]>;
    importGguf: (payload: {
      filePath: string;
      customName?: string;
    }) => Promise<{ model: InstalledExternalModel; models: InstalledExternalModel[] }>;
    pickGgufFile: () => Promise<string | null>;
    fetchCatalog: (url: string) => Promise<unknown>;
    download: (item: Record<string, unknown>) => Promise<{
      model: InstalledExternalModel;
      models: InstalledExternalModel[];
    }>;
    onDownloadProgress: (cb: (ev: ModelDownloadProgress) => void) => () => void;
    cancelDownload: (id: string) => Promise<boolean>;
  };
  llama: {
    getConfig: () => Promise<LlamaRuntimeConfig>;
    updateConfig: (partial: Partial<LlamaRuntimeConfig>) => Promise<LlamaRuntimeConfig>;
    detectHardware: () => Promise<Record<string, unknown>>;
    serverStatus: () => Promise<LlamaServerStatus>;
    startServer: (payload: {
      modelPath: string;
      modelId?: string | null;
      modelName?: string | null;
      config?: Partial<LlamaRuntimeConfig>;
    }) => Promise<LlamaServerStatus>;
    stopServer: () => Promise<LlamaServerStatus>;
    logTail: () => Promise<string>;
    stopGeneration: (requestId: string) => Promise<boolean>;
    streamChat: (payload: {
      requestId: string;
      messages: Array<Record<string, unknown>>;
      tools?: Array<Record<string, unknown>> | null;
      logprobs?: boolean;
      prefill?: string;
      thinkingOverride?: 'off';
    }) => Promise<ElectronLlamaStreamResult>;
    onToken: (
      cb: (ev: { requestId: string; delta: string; kind: 'content' | 'reasoning'; lens?: LensToken }) => void,
    ) => () => void;
  };
  media: MediaStudioApi;
  storage: StorageApi;
  civitai: CivitaiApi;
  cloud: CloudApi;
  plugins: PluginsApi;
  mind: {
    list: () => Promise<MindSlidersState>;
    create: (payload: { name: string; positive: string; negative: string }) => Promise<MindSliderInfo>;
    setScale: (id: string, scale: number) => Promise<MindSliderInfo | null>;
    remove: (id: string) => Promise<boolean>;
    reload: () => Promise<LlamaServerStatus>;
    onProgress: (cb: (p: MindSliderProgress) => void) => () => void;
  };
  runtime: {
    list: () => Promise<{ installed: LlamaRuntimeInfo[]; active: LlamaRuntimeInfo | null }>;
    candidates: (force?: boolean) => Promise<LlamaRuntimeCandidate[]>;
    install: (assetName: string) => Promise<LlamaRuntimeInfo>;
    cancelInstall: () => Promise<boolean>;
    setActive: (id: string) => Promise<LlamaRuntimeInfo>;
    remove: (id: string) => Promise<LlamaRuntimeInfo[]>;
    pickCustom: () => Promise<LlamaRuntimeInfo | null>;
    onProgress: (cb: (ev: LlamaRuntimeInstallProgress) => void) => () => void;
  };
  mcp: {
    getStates: () => Promise<ElectronMcpState[]>;
    connect: (cfg: {
      id: string;
      name: string;
      transport: McpTransport;
      endpoint: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      headers?: Record<string, string>;
      timeoutMs?: number;
    }) => Promise<ElectronMcpState>;
    disconnect: (id: string) => Promise<{ ok: boolean }>;
    listTools: (id: string) => Promise<McpToolSchema[]>;
    executeTool: (payload: {
      id: string;
      toolName: string;
      args: Record<string, unknown>;
      source: 'chat' | 'manual';
      timeoutMs?: number;
    }) => Promise<{ contentText: string; raw: unknown; isError: boolean }>;
    cancelCalls: (id?: string) => Promise<number>;
    onStateChange: (cb: (state: ElectronMcpState) => void) => () => void;
    getApprovalMode: () => Promise<'restricted' | 'full'>;
    setApprovalMode: (mode: 'restricted' | 'full') => Promise<'restricted' | 'full'>;
  };
  web: {
    search: (query: string, max?: number) => Promise<{
      provider: string;
      results: Array<{ title: string; url: string; snippet: string }>;
    }>;
    fetch: (url: string) => Promise<{ url: string; title: string; text: string; truncated: boolean }>;
    getSettings: () => Promise<{ hasBraveKey: boolean; hasTavilyKey: boolean }>;
    setBraveKey: (key: string) => Promise<{ hasBraveKey: boolean; hasTavilyKey: boolean }>;
    setTavilyKey: (key: string) => Promise<{ hasBraveKey: boolean; hasTavilyKey: boolean }>;
  };
  telemetry: {
    geocode: (query: string) => Promise<{
      results: Array<{ id: string; name: string; label: string; lat: number; lon: number }>;
    }>;
    weather: (payload: { lat: number; lon: number; resolveName?: boolean }) => Promise<{
      lat: number;
      lon: number;
      temperatureC: number;
      weatherCode: number;
      windKmh: number;
      resolvedPlace: string | null;
      updatedAt: string;
    }>;
  };
}

const api: NexusElectronApi = {
  isElectron: true,
  system: {
    getTelemetry: () => ipcRenderer.invoke('system:getTelemetry'),
    getBuildInfo: () => ipcRenderer.invoke('system:getBuildInfo'),
    openExternal: (url) => ipcRenderer.invoke('system:openExternal', url),
    openDataFolder: () => ipcRenderer.invoke('system:openDataFolder'),
  },
  models: {
    getStorageDir: () => ipcRenderer.invoke('models:getStorageDir'),
    setStorageDir: (dir) => ipcRenderer.invoke('models:setStorageDir', dir),
    listInstalled: () => ipcRenderer.invoke('models:listInstalled'),
    saveManifest: (manifest) => ipcRenderer.invoke('models:saveManifest', manifest),
    deleteModel: (id) => ipcRenderer.invoke('models:delete', id),
    importGguf: (payload) => ipcRenderer.invoke('models:importGguf', payload),
    pickGgufFile: () => ipcRenderer.invoke('models:pickGgufFile'),
    fetchCatalog: (url) => ipcRenderer.invoke('models:fetchCatalog', url),
    download: (item) => ipcRenderer.invoke('models:download', item),
    cancelDownload: (id) => ipcRenderer.invoke('models:cancelDownload', id),
    onDownloadProgress: (cb) => {
      const listener = (_event: IpcRendererEvent, data: ModelDownloadProgress) => cb(data);
      ipcRenderer.on('model-download-progress', listener);
      return () => ipcRenderer.removeListener('model-download-progress', listener);
    },
  },
  llama: {
    getConfig: () => ipcRenderer.invoke('llama:getConfig'),
    updateConfig: (partial) => ipcRenderer.invoke('llama:updateConfig', partial),
    detectHardware: () => ipcRenderer.invoke('llama:detectHardware'),
    serverStatus: () => ipcRenderer.invoke('llama:serverStatus'),
    startServer: (payload) => ipcRenderer.invoke('llama:startServer', payload),
    stopServer: () => ipcRenderer.invoke('llama:stopServer'),
    logTail: () => ipcRenderer.invoke('llama:logTail'),
    stopGeneration: (requestId) => ipcRenderer.invoke('llama:stopGeneration', requestId),
    streamChat: (payload) => ipcRenderer.invoke('llama:streamChat', payload),
    onToken: (cb) => {
      const listener = (
        _event: IpcRendererEvent,
        data: { requestId: string; delta: string; kind: 'content' | 'reasoning'; lens?: LensToken },
      ) => cb(data);
      ipcRenderer.on('llama-token', listener);
      return () => ipcRenderer.removeListener('llama-token', listener);
    },
  },
  civitai: {
    status: () => ipcRenderer.invoke('civitai:status'),
    setKey: (key) => ipcRenderer.invoke('civitai:setKey', key),
    clearKey: () => ipcRenderer.invoke('civitai:clearKey'),
  },
  storage: {
    info: () => ipcRenderer.invoke('storage:info'),
    sizes: () => ipcRenderer.invoke('storage:sizes'),
    pickFolder: (title) => ipcRenderer.invoke('storage:pickFolder', title),
    open: (which) => ipcRenderer.invoke('storage:open', which),
    moveModels: (dir) => ipcRenderer.invoke('storage:moveModels', dir),
    moveData: (dir) => ipcRenderer.invoke('storage:moveData', dir),
    deleteOldData: () => ipcRenderer.invoke('storage:deleteOldData'),
    ackMoved: () => ipcRenderer.invoke('storage:ackMoved'),
    onProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, data: StorageProgress) => cb(data);
      ipcRenderer.on('storage-progress', listener);
      return () => ipcRenderer.removeListener('storage-progress', listener);
    },
  },
  plugins: {
    installBundle: () => ipcRenderer.invoke('plugins:installBundle'),
    resolve: (payload) => ipcRenderer.invoke('plugins:resolve', payload),
    removeBundle: (dir) => ipcRenderer.invoke('plugins:removeBundle', dir),
    checkCommand: (name) => ipcRenderer.invoke('plugins:checkCommand', name),
  },
  cloud: {
    presets: () => ipcRenderer.invoke('cloud:presets'),
    list: () => ipcRenderer.invoke('cloud:list'),
    save: (input) => ipcRenderer.invoke('cloud:save', input),
    remove: (id) => ipcRenderer.invoke('cloud:remove', id),
    models: (id) => ipcRenderer.invoke('cloud:models', id),
    stop: (requestId) => ipcRenderer.invoke('cloud:stop', requestId),
    streamChat: (payload) => ipcRenderer.invoke('cloud:streamChat', payload),
  },
  media: {
    status: () => ipcRenderer.invoke('media:status'),
    list: () => ipcRenderer.invoke('media:list'),
    installEngine: (engine) => ipcRenderer.invoke('media:installEngine', engine),
    downloadPreset: (id) => ipcRenderer.invoke('media:downloadPreset', id),
    generate: (req) => ipcRenderer.invoke('media:generate', req),
    cancel: () => ipcRenderer.invoke('media:cancel'),
    remove: (id) => ipcRenderer.invoke('media:remove', id),
    openFolder: () => ipcRenderer.invoke('media:openFolder'),
    reveal: (file) => ipcRenderer.invoke('media:reveal', file),
    imageModels: () => ipcRenderer.invoke('media:imageModels'),
    readImage: (file) => ipcRenderer.invoke('media:readImage', file),
    importModels: () => ipcRenderer.invoke('media:importModels'),
    removeImported: (id) => ipcRenderer.invoke('media:removeImported', id),
    onProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, data: MediaProgress) => cb(data);
      ipcRenderer.on('media-progress', listener);
      return () => ipcRenderer.removeListener('media-progress', listener);
    },
  },
  mind: {
    list: () => ipcRenderer.invoke('mind:list'),
    create: (payload) => ipcRenderer.invoke('mind:create', payload),
    setScale: (id, scale) => ipcRenderer.invoke('mind:setScale', id, scale),
    remove: (id) => ipcRenderer.invoke('mind:remove', id),
    reload: () => ipcRenderer.invoke('mind:reload'),
    onProgress: (cb) => {
      const listener = (_e: IpcRendererEvent, data: MindSliderProgress) => cb(data);
      ipcRenderer.on('mind-progress', listener);
      return () => ipcRenderer.removeListener('mind-progress', listener);
    },
  },
  runtime: {
    list: () => ipcRenderer.invoke('runtime:list'),
    candidates: (force) => ipcRenderer.invoke('runtime:candidates', Boolean(force)),
    install: (assetName) => ipcRenderer.invoke('runtime:install', assetName),
    cancelInstall: () => ipcRenderer.invoke('runtime:cancelInstall'),
    setActive: (id) => ipcRenderer.invoke('runtime:setActive', id),
    remove: (id) => ipcRenderer.invoke('runtime:remove', id),
    pickCustom: () => ipcRenderer.invoke('runtime:pickCustom'),
    onProgress: (cb) => {
      const listener = (_event: IpcRendererEvent, data: LlamaRuntimeInstallProgress) => cb(data);
      ipcRenderer.on('runtime-progress', listener);
      return () => ipcRenderer.removeListener('runtime-progress', listener);
    },
  },
  mcp: {
    getStates: () => ipcRenderer.invoke('mcp:getStates'),
    connect: (cfg) => ipcRenderer.invoke('mcp:connect', cfg),
    disconnect: (id) => ipcRenderer.invoke('mcp:disconnect', id),
    listTools: (id) => ipcRenderer.invoke('mcp:listTools', id),
    executeTool: (payload) => ipcRenderer.invoke('mcp:executeTool', payload),
    cancelCalls: (id) => ipcRenderer.invoke('mcp:cancelCalls', id),
    onStateChange: (cb) => {
      const listener = (_event: IpcRendererEvent, data: ElectronMcpState) => cb(data);
      ipcRenderer.on('mcp-state', listener);
      return () => ipcRenderer.removeListener('mcp-state', listener);
    },
    getApprovalMode: () => ipcRenderer.invoke('tools:getApprovalMode'),
    setApprovalMode: (mode) => ipcRenderer.invoke('tools:setApprovalMode', mode),
  },
  web: {
    search: (query, max) => ipcRenderer.invoke('web:search', { query, max }),
    fetch: (url) => ipcRenderer.invoke('web:fetch', url),
    getSettings: () => ipcRenderer.invoke('web:getSettings'),
    setBraveKey: (key) => ipcRenderer.invoke('web:setBraveKey', key),
    setTavilyKey: (key) => ipcRenderer.invoke('web:setTavilyKey', key),
  },
  telemetry: {
    geocode: (query) => ipcRenderer.invoke('telemetry:geocode', query),
    weather: (payload) => ipcRenderer.invoke('telemetry:weather', payload),
  },
};

contextBridge.exposeInMainWorld('nexusElectron', api);
