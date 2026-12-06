import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatWorkspace } from './components/ChatWorkspace';
import { NEXUS_BACKGROUND_URL, useNexusCroppedAssets } from './components/NexusAssets';
import { useImageSlots } from './components/ImageSlots';
import { LivingAmbience } from './components/LivingAmbience';
import { DreamCard, useDreamMode } from './components/DreamMode';
import { modelPulse } from './utils/modelPulse';
import { loadSkills, saveSkills } from './utils/skills';
import {
  PLUGIN_CATALOG,
  applyInstall,
  applyToggle,
  applyUninstall,
  buildBundleInstall,
  buildCatalogInstall,
  bundleMatchesCatalog,
  loadPlugins,
  savePlugins,
  type CatalogPlugin,
} from './utils/plugins';
import { PluginsView } from './components/PluginsView';
import { SkillsView } from './components/SkillsView';
import { SecondaryViews } from './components/SecondaryViews';
import { SidebarNav } from './components/SidebarNav';
import { StatusRightPanel } from './components/StatusRightPanel';
import { TopBar } from './components/TopBar';
import {
  DEFAULT_ACCOUNT_PROFILE,
  DEFAULT_APPEARANCE,
  DEFAULT_CAPABILITIES,
  DEFAULT_LLAMA_CONFIG,
  DEFAULT_SECTOR_TELEMETRY,
  INITIAL_KNOWLEDGE,
  INITIAL_MCP_SERVERS,
  INITIAL_PROJECTS,
  INITIAL_THREADS,
  INITIAL_TOOLS,
} from './data/nexusSeed';
import {
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LiveActivityState,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpToolCallTrace,
  McpToolSchema,
  McpTransport,
  ModelDownloadProgress,
  NexusAccountProfile,
  NexusAppearanceSettings,
  NexusCapabilities,
  NexusKnowledgeItem,
  NexusMcpServer,
  NexusMessage,
  NexusModelId,
  NexusNavSection,
  CloudProviderInfo,
  NexusSkill,
  InstalledPlugin,
  NexusThread,
  parseCloudModelId,
  NexusToolToggle,
  SectorTelemetryState,
} from './types/nexus';
import {
  cleanIpcError,
  clearThreadMessages,
  computeOverlayCssVars,
  deleteMessageById,
  deleteThreadById,
  filterThreadsByQuery,
  formatShortTime,
  resolveActiveModelDescriptor,
  sanitizeCapabilities,
  sanitizeLlamaConfig,
  toggleMcpServerById,
  toggleMessageFeedback,
  validateMessageInput,
  chatModelBlockReason,
  isLocalGgufFile,
} from './utils/nexusLogic';
import {
  desktopDownloadModel,
  desktopGetModelsStorageDir,
  desktopImportGgufPath,
  desktopListInstalledModels,
  desktopLlamaDetectHardware,
  desktopLlamaGetConfig,
  desktopLlamaServerStatus,
  desktopLlamaStartServer,
  desktopLlamaStopGeneration,
  desktopCloud,
  desktopLlamaStopServer,
  desktopLlamaUpdateConfig,
  desktopMcpConnect,
  desktopMcpDisconnect,
  desktopPlugins,
  desktopStorage,
  desktopMcpExecuteTool,
  desktopOnMcpState,
  desktopSetModelsStorageDir,
  isDesktopRuntime,
  removeInstalledModelFromDesktop,
  runDesktopLensFork,
  runDesktopLlamaMcpChatLoop,
  syncInstalledModelToDesktop,
} from '@desktop-bridge';

type MobileTab = 'chat' | 'menu' | 'status';

const ACCOUNT_STORAGE_KEY = 'nexus_account_profile_v1';
const MCP_STORAGE_KEY = 'nexus_mcp_servers_v1';
const SECTOR_STORAGE_KEY = 'nexus_sector_telemetry_v1';
const THREADS_STORAGE_KEY = 'nexus_threads_v1';
const BACKGROUND_STORAGE_KEY = 'nexus_custom_background_v1';
const BACKGROUND_DIM_STORAGE_KEY = 'nexus_background_dim_v1';
const ACTIVE_THREAD_STORAGE_KEY = 'nexus_active_thread_v1';
const APPEARANCE_STORAGE_KEY = 'nexus_appearance_v1';
const ACTIVE_MODEL_STORAGE_KEY = 'nexus_active_model_v1';
const SYSTEM_PROMPT_STORAGE_KEY = 'nexus_system_prompt_v1';
const WEB_ACCESS_STORAGE_KEY = 'nexus_web_access_v1';
const LENS_STORAGE_KEY = 'nexus_thought_lens_v1';

export const DEFAULT_SYSTEM_PROMPT =
  "You are NEXUS AI, a helpful and accurate assistant running entirely on the user's own computer. " +
  'Answer clearly and honestly; say so when you are unsure. Use Markdown, and fenced code blocks for code.';

export const IDLE_ACTIVITY: LiveActivityState = {
  phase: 'idle',
  startedAt: null,
  promptMs: null,
  generateMs: null,
  tokensPerSecond: null,
  promptTokens: null,
  totalTokens: null,
  toolCalls: 0,
  toolMs: 0,
  activeTool: null,
  error: null,
};

function loadStoredString(key: string, fallback: string): string {
  try {
    const raw = window.localStorage.getItem(key);
    return raw && raw.trim() ? raw : fallback;
  } catch {
    return fallback;
  }
}

function loadAccountProfile(): NexusAccountProfile {
  try {
    const raw = window.localStorage.getItem(ACCOUNT_STORAGE_KEY);
    if (!raw) return DEFAULT_ACCOUNT_PROFILE;
    const parsed = JSON.parse(raw) as Partial<NexusAccountProfile>;
    return {
      ...DEFAULT_ACCOUNT_PROFILE,
      ...parsed,
      displayName:
        typeof parsed.displayName === 'string' && parsed.displayName.trim()
          ? parsed.displayName
          : DEFAULT_ACCOUNT_PROFILE.displayName,
    };
  } catch {
    return DEFAULT_ACCOUNT_PROFILE;
  }
}

function loadMcpServers(): NexusMcpServer[] {
  try {
    const raw = window.localStorage.getItem(MCP_STORAGE_KEY);
    if (!raw) return INITIAL_MCP_SERVERS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return INITIAL_MCP_SERVERS;
    return (parsed as NexusMcpServer[]).map((srv) => ({
      ...srv,
      status: 'standby',
      pid: null,
    }));
  } catch {
    return INITIAL_MCP_SERVERS;
  }
}

function loadSectorTelemetry(): SectorTelemetryState {
  try {
    const raw = window.localStorage.getItem(SECTOR_STORAGE_KEY);
    if (!raw) return DEFAULT_SECTOR_TELEMETRY;
    const parsed = JSON.parse(raw) as Partial<SectorTelemetryState>;
    return {
      ...DEFAULT_SECTOR_TELEMETRY,
      ...parsed,
      lat:
        typeof parsed.lat === 'number' && Number.isFinite(parsed.lat)
          ? parsed.lat
          : DEFAULT_SECTOR_TELEMETRY.lat,
      lon:
        typeof parsed.lon === 'number' && Number.isFinite(parsed.lon)
          ? parsed.lon
          : DEFAULT_SECTOR_TELEMETRY.lon,
    };
  } catch {
    return DEFAULT_SECTOR_TELEMETRY;
  }
}

function loadThreads(): NexusThread[] {
  try {
    const raw = window.localStorage.getItem(THREADS_STORAGE_KEY);
    if (!raw) return INITIAL_THREADS;
    const parsed = JSON.parse(raw);
    // An empty saved list means the user deleted everything: keep it empty (examples only on first run).
    return Array.isArray(parsed) ? (parsed as NexusThread[]) : INITIAL_THREADS;
  } catch {
    return INITIAL_THREADS;
  }
}

function loadActiveThreadId(threads: NexusThread[]): string | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
    if (raw && threads.some((t) => t.id === raw)) return raw;
  } catch {
    // ignore
  }
  return threads[0]?.id ?? null;
}

function loadAppearance(): NexusAppearanceSettings {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) return DEFAULT_APPEARANCE;
    const parsed = JSON.parse(raw) as Partial<NexusAppearanceSettings>;
    return {
      ...DEFAULT_APPEARANCE,
      ...parsed,
      glassBlurPx:
        typeof parsed.glassBlurPx === 'number'
          ? parsed.glassBlurPx
          : DEFAULT_APPEARANCE.glassBlurPx,
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export default function App() {
  const croppedAssets = useNexusCroppedAssets();

  const [activeSection, setActiveSection] = useState<NexusNavSection>('chat');
  const { slots: imageSlots } = useImageSlots();
  const [dreamPanelOpen, setDreamPanelOpen] = useState(false);
  const [skills, setSkills] = useState<NexusSkill[]>(loadSkills);
  const [cloudProviders, setCloudProviders] = useState<CloudProviderInfo[]>([]);
  const refreshCloudProviders = useCallback(async () => {
    const api = desktopCloud();
    if (!api) return;
    const r = await api.list().catch(() => null);
    if (r) setCloudProviders(r.providers);
  }, []);
  useEffect(() => {
    void refreshCloudProviders();
  }, [refreshCloudProviders]);
  useEffect(() => saveSkills(skills), [skills]);
  const [plugins, setPlugins] = useState<InstalledPlugin[]>(loadPlugins);
  useEffect(() => savePlugins(plugins), [plugins]);
  // After the data folder was moved, fix absolute paths saved in this window's storage
  // (plugin bundle folders, MCP server folders…). Runs once per move.
  useEffect(() => {
    const storage = desktopStorage();
    if (!storage) return;
    void storage
      .info()
      .then((info) => {
        if (!info.movedFrom) return;
        const variants = (p: string) => [JSON.stringify(p).slice(1, -1), p.replace(/\\/g, '/')];
        const from = variants(info.movedFrom);
        const to = variants(info.dataDir);
        let changed = false;
        for (let i = 0; i < localStorage.length; i += 1) {
          const key = localStorage.key(i);
          if (!key || !key.startsWith('nexus')) continue;
          const val = localStorage.getItem(key);
          if (!val) continue;
          let next = val;
          from.forEach((f, k) => (next = next.split(f).join(to[k])));
          if (next !== val) {
            localStorage.setItem(key, next);
            changed = true;
          }
        }
        return storage.ackMoved().then(() => {
          // Reload so every part of the app reads the corrected paths.
          if (changed) window.location.reload();
        });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const onStudio = () => setActiveSection('explore');
    window.addEventListener('nexus-open-studio', onStudio);
    return () => window.removeEventListener('nexus-open-studio', onStudio);
  }, []);

  useEffect(() => {
    const onOpen = () => setActiveSection('settings');
    window.addEventListener('nexus-open-settings', onOpen);
    return () => window.removeEventListener('nexus-open-settings', onOpen);
  }, []);
  const [mobileTab, setMobileTab] = useState<MobileTab>('chat');
  const [searchQuery, setSearchQuery] = useState('');

  const [threads, setThreads] = useState<NexusThread[]>(loadThreads);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() =>
    loadActiveThreadId(loadThreads()),
  );

  // Local engine is the default; the user's last choice is remembered across restarts.
  const [activeModel, setActiveModel] = useState<NexusModelId>(() => {
    const stored = loadStoredString(ACTIVE_MODEL_STORAGE_KEY, 'llamacpp:active');
    return stored.startsWith('gemini') ? 'llamacpp:active' : stored;
  });
  const [systemPrompt, setSystemPrompt] = useState<string>(() =>
    loadStoredString(SYSTEM_PROMPT_STORAGE_KEY, DEFAULT_SYSTEM_PROMPT),
  );
  const [liveActivity, setLiveActivity] = useState<LiveActivityState>(IDLE_ACTIVITY);
  // Internet access is off by default: NEXUS is fully offline until the user turns it on.
  const [webAccess, setWebAccess] = useState<boolean>(() => loadStoredString(WEB_ACCESS_STORAGE_KEY, 'off') === 'on');
  const [lensEnabled, setLensEnabled] = useState<boolean>(() => loadStoredString(LENS_STORAGE_KEY, 'on') === 'on');
  const [installedModels, setInstalledModels] = useState<InstalledExternalModel[]>([]);
  const [modelsDir, setModelsDir] = useState<string>('.nexus-models');
  const [downloadProgress, setDownloadProgress] = useState<Record<string, ModelDownloadProgress>>({});

  const [llamaConfig, setLlamaConfig] = useState<LlamaRuntimeConfig>(DEFAULT_LLAMA_CONFIG);
  // Latest config for async flows (e.g. "change context and retry") that outlive a render.
  const llamaConfigRef = useRef(llamaConfig);
  llamaConfigRef.current = llamaConfig;
  const [llamaStatus, setLlamaStatus] = useState<LlamaServerStatus | null>(null);

  const [capabilities, setCapabilities] = useState<NexusCapabilities>(DEFAULT_CAPABILITIES);
  const [appearance, setAppearance] = useState<NexusAppearanceSettings>(loadAppearance);
  const [accountProfile, setAccountProfile] = useState<NexusAccountProfile>(loadAccountProfile);
  // Custom app background (stored locally, separate from the profile because it is large).
  const [customBackground, setCustomBackground] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(BACKGROUND_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [backgroundDim, setBackgroundDim] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem(BACKGROUND_DIM_STORAGE_KEY));
      return Number.isFinite(v) ? Math.min(Math.max(v, 0), 80) : 0;
    } catch {
      return 0;
    }
  });
  const handleSetBackground = (dataUrl: string | null) => {
    try {
      if (dataUrl) window.localStorage.setItem(BACKGROUND_STORAGE_KEY, dataUrl);
      else window.localStorage.removeItem(BACKGROUND_STORAGE_KEY);
    } catch {
      throw new Error('This image is too large to save. Try a smaller one.');
    }
    setCustomBackground(dataUrl);
  };
  const handleSetBackgroundDim = (dim: number) => {
    setBackgroundDim(dim);
    try {
      window.localStorage.setItem(BACKGROUND_DIM_STORAGE_KEY, String(dim));
    } catch {
      // ignore
    }
  };
  const [sectorTelemetry, setSectorTelemetry] = useState<SectorTelemetryState>(loadSectorTelemetry);
  const [knowledge, setKnowledge] = useState<NexusKnowledgeItem[]>(INITIAL_KNOWLEDGE);
  const [tools, setTools] = useState<NexusToolToggle[]>(INITIAL_TOOLS);
  const [mcpServers, setMcpServers] = useState<NexusMcpServer[]>(loadMcpServers);

  const [isThinking, setIsThinking] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const lastFailedPromptRef = useRef<{ threadId: string; text: string } | null>(null);
  const activeChatRequestRef = useRef<{ requestId: string; abort: AbortController } | null>(null);

  // Persist local states. Threads change on every streamed token, so writes are debounced;
  // deletions are written at once and anything pending is flushed when the window closes.
  const threadsRef = useRef(threads);
  // Thread created in the same event as a send (e.g. picking a skill with no chat open).
  const pendingThreadRef = useRef<string | null>(null);
  threadsRef.current = threads;
  const saveThreadsNow = useCallback((list: NexusThread[]) => {
    try {
      // Thought Lens data is large; it stays in memory for this session only.
      window.localStorage.setItem(
        THREADS_STORAGE_KEY,
        JSON.stringify(list, (key, value) => (key === 'lens' ? undefined : value)),
      );
    } catch {
      // ignore storage quota limits
    }
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => saveThreadsNow(threads), 600);
    return () => window.clearTimeout(t);
  }, [threads, saveThreadsNow]);
  useEffect(() => {
    const flush = () => saveThreadsNow(threadsRef.current);
    window.addEventListener('beforeunload', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [saveThreadsNow]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACTIVE_MODEL_STORAGE_KEY, activeModel);
    } catch {
      // ignore
    }
  }, [activeModel]);

  useEffect(() => {
    try {
      window.localStorage.setItem(WEB_ACCESS_STORAGE_KEY, webAccess ? 'on' : 'off');
      window.localStorage.setItem(LENS_STORAGE_KEY, lensEnabled ? 'on' : 'off');
    } catch {
      // ignore
    }
  }, [webAccess, lensEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SYSTEM_PROMPT_STORAGE_KEY, systemPrompt);
    } catch {
      // ignore
    }
  }, [systemPrompt]);

  // MCP servers report crashes / reconnects / tool-list changes from the main process.
  useEffect(
    () =>
      desktopOnMcpState((st) => {
        setMcpServers((prev) =>
          prev.map((srv) =>
            srv.id === st.id
              ? {
                  ...srv,
                  status:
                    st.status === 'connected' ? 'connected' : st.status === 'connecting' ? 'connecting' : 'error',
                  pid: st.pid,
                  discoveredTools:
                    Array.isArray(st.tools) && st.tools.length > 0 ? st.tools : srv.discoveredTools,
                  lastError: st.lastError,
                }
              : srv,
          ),
        );
      }),
    [],
  );

  useEffect(() => {
    try {
      if (activeThreadId) {
        window.localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, activeThreadId);
      } else {
        window.localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [activeThreadId]);

  useEffect(() => {
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(appearance));
    } catch {
      // ignore
    }
  }, [appearance]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACCOUNT_STORAGE_KEY, JSON.stringify(accountProfile));
    } catch {
      // ignore
    }
  }, [accountProfile]);

  useEffect(() => {
    try {
      window.localStorage.setItem(MCP_STORAGE_KEY, JSON.stringify(mcpServers));
    } catch {
      // ignore
    }
  }, [mcpServers]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SECTOR_STORAGE_KEY, JSON.stringify(sectorTelemetry));
    } catch {
      // ignore
    }
    const latDir = sectorTelemetry.lat >= 0 ? 'N' : 'S';
    const lonDir = sectorTelemetry.lon >= 0 ? 'E' : 'W';
    const coordsText = `${Math.abs(sectorTelemetry.lat).toFixed(3)} ${latDir}, ${Math.abs(sectorTelemetry.lon).toFixed(3)} ${lonDir}`;
    setKnowledge((prev) =>
      prev.map((item) =>
        item.id === 'know-1'
          ? {
              ...item,
              title: `${sectorTelemetry.sectorName} Telemetry Brief`,
              snippet: `Station coordinates ${coordsText} · Ambient ${sectorTelemetry.temperatureC}°C · ${sectorTelemetry.weatherLabel}.`,
            }
          : item,
      ),
    );
  }, [sectorTelemetry]);

  // Initial load: installed models, llama.cpp status, live MCP states
  const refreshLlamaStatus = async () => {
    try {
      if (isDesktopRuntime()) {
        const [st, cfg] = await Promise.all([desktopLlamaServerStatus(), desktopLlamaGetConfig()]);
        if (st) setLlamaStatus(st);
        if (cfg) setLlamaConfig(cfg);
        return;
      }
      const resp = await fetch('/api/llama/status');
      const data = (await resp.json()) as {
        status?: LlamaServerStatus;
        config?: LlamaRuntimeConfig;
      };
      if (data.status) setLlamaStatus(data.status);
      if (data.config) setLlamaConfig(data.config);
    } catch {
      // ignore offline
    }
  };

  useEffect(() => {
    let active = true;
    if (isDesktopRuntime()) {
      Promise.all([desktopListInstalledModels(), desktopGetModelsStorageDir()])
        .then(([models, dir]) => {
          if (!active) return;
          setInstalledModels(models);
          if (dir) setModelsDir(dir);
        })
        .catch(() => {});
    } else {
      fetch('/api/models/installed')
        .then((res) => res.json())
        .then((data: { models?: InstalledExternalModel[]; modelsDir?: string }) => {
          if (!active) return;
          if (Array.isArray(data.models)) setInstalledModels(data.models);
          if (data.modelsDir) setModelsDir(data.modelsDir);
        })
        .catch(() => {});
    }

    void refreshLlamaStatus();

    const timer = window.setInterval(() => {
      void refreshLlamaStatus();
    }, 5000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const effectiveUserAvatarUrl = accountProfile.customAvatarUrl || croppedAssets.userAvatar;

  const activeModelDescriptor = useMemo(
    () => resolveActiveModelDescriptor(activeModel, installedModels),
    [activeModel, installedModels],
  );

  const overlayCssVars = useMemo(
    () => computeOverlayCssVars(appearance.glassTransparency, appearance.glassBlurPx),
    [appearance.glassTransparency, appearance.glassBlurPx],
  );

  const filteredThreads = useMemo(
    () => filterThreadsByQuery(threads, searchQuery),
    [threads, searchQuery],
  );

  const activeThread = useMemo(() => {
    if (!activeThreadId || threads.length === 0) return null;
    return threads.find((t) => t.id === activeThreadId) || threads[0] || null;
  }, [threads, activeThreadId]);

  const dreamState = useDreamMode({ threads, engineRunning: Boolean(llamaStatus?.running), busy: isThinking });

  const activeMcpCount = useMemo(
    () => mcpServers.filter((srv) => srv.status === 'connected').length,
    [mcpServers],
  );

  const createNewThread = (
    title = 'New Conversation',
    subtitle = 'Ideas today. A darker, brighter tomorrow.',
  ) => {
    const newId = `thread-${Date.now()}`;
    const fresh: NexusThread = {
      id: newId,
      title,
      subtitle,
      dateLabel: `Today ${formatShortTime()}`,
      messages: [
        {
          id: `welcome-${Date.now()}`,
          role: 'assistant',
          timestamp: formatShortTime(),
          feedback: null,
          modelLabel:
            activeModelDescriptor.provider === 'nexus' ? 'NEXUS AI' : activeModelDescriptor.name,
          content:
            'NEXUS AI ready. Ask anything to explore ideas, synthesis, architecture, or creative strategy.',
        },
      ],
    };
    // Visible to an immediate send in the same event (before React re-renders).
    threadsRef.current = [fresh, ...threadsRef.current];
    setThreads((prev) => [fresh, ...prev]);
    setActiveThreadId(newId);
    setActiveSection('chat');
    setChatError(null);
    return newId;
  };

  const handleDeleteThread = (threadId: string) => {
    const result = deleteThreadById(threads, threadId, activeThreadId);
    setThreads(result.threads);
    saveThreadsNow(result.threads);
    setActiveThreadId(result.nextActiveThreadId);
    setChatError(null);
  };

  const handleDeleteMessage = (messageId: string) => {
    if (!activeThread) return;
    setThreads((prev) =>
      prev.map((t) =>
        t.id === activeThread.id
          ? { ...t, messages: deleteMessageById(t.messages, messageId) }
          : t,
      ),
    );
  };

  const handleClearActiveThread = () => {
    if (!activeThread) return;
    setThreads((prev) => clearThreadMessages(prev, activeThread.id));
    setChatError(null);
  };

  const handleStopGeneration = () => {
    const active = activeChatRequestRef.current;
    if (!active) return;
    active.abort.abort();
    if (isDesktopRuntime()) {
      void desktopLlamaStopGeneration(active.requestId).catch(() => {});
      void desktopCloud()?.stop(active.requestId).catch(() => {});
    }
  };

  const sendMessageToThread = async (
    targetThreadId: string | null,
    rawText: string,
    skipUserAppend = false,
  ) => {
    if (accountProfile.sessionStatus === 'locked') {
      return;
    }

    const validation = validateMessageInput(rawText);
    if (!validation.valid) {
      setChatError(validation.error || 'Please enter a valid message.');
      return;
    }

    const promptText = validation.trimmed;
    setChatError(null);

    let resolvedThreadId = targetThreadId;
    let baseMessages: NexusMessage[] = [];
    let resolvedTitle = 'New Conversation';

    const knownThreads = threadsRef.current;
    if (!resolvedThreadId || !knownThreads.some((t) => t.id === resolvedThreadId)) {
      const createdId = `thread-${Date.now()}`;
      const newThread: NexusThread = {
        id: createdId,
        title: promptText.slice(0, 42) + (promptText.length > 42 ? '...' : ''),
        subtitle: 'Ideas today. A darker, brighter tomorrow.',
        dateLabel: `Today ${formatShortTime()}`,
        messages: [],
      };
      resolvedThreadId = createdId;
      resolvedTitle = newThread.title;
      setThreads((prev) => [newThread, ...prev]);
      setActiveThreadId(createdId);
    } else {
      const found = knownThreads.find((t) => t.id === resolvedThreadId);
      if (found) {
        baseMessages = found.messages;
        resolvedTitle = found.title;
        // The first thing the user asks names the conversation (header + Recent list).
        if (!skipUserAppend && found.title === 'New Conversation' && !found.messages.some((m) => m.role === 'user')) {
          resolvedTitle = promptText.slice(0, 42) + (promptText.length > 42 ? '...' : '');
          const renamedId = resolvedThreadId;
          setThreads((prev) =>
            prev.map((t) =>
              t.id === renamedId ? { ...t, title: resolvedTitle, dateLabel: `Today ${formatShortTime()}` } : t,
            ),
          );
        }
      }
    }

    lastFailedPromptRef.current = { threadId: resolvedThreadId, text: promptText };
    let updatedMessages = baseMessages;

    if (!skipUserAppend) {
      const userMsg: NexusMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        timestamp: formatShortTime(),
        content: promptText,
      };
      updatedMessages = [...baseMessages, userMsg];
    }

    const aiMsgId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const streamingPlaceholder: NexusMessage = {
      id: aiMsgId,
      role: 'assistant',
      timestamp: formatShortTime(),
      feedback: null,
      modelLabel:
        activeModelDescriptor.provider === 'nexus' ? 'NEXUS AI' : activeModelDescriptor.name,
      providerUsed: 'local-llamacpp',
      toolCalls: [],
      content: '',
      isStreaming: true,
    };

    setThreads((prev) =>
      prev.map((t) =>
        t.id === resolvedThreadId
          ? {
              ...t,
              dateLabel: `Today ${formatShortTime()}`,
              messages: [...updatedMessages, streamingPlaceholder],
            }
          : t,
      ),
    );

    const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const abortController = new AbortController();
    activeChatRequestRef.current = { requestId, abort: abortController };
    setIsThinking(true);
    modelPulse.start();

    const updateAiMessage = (updater: (msg: NexusMessage) => NexusMessage) => {
      setThreads((prev) =>
        prev.map((t) =>
          t.id === resolvedThreadId
            ? {
                ...t,
                messages: t.messages.map((m) => (m.id === aiMsgId ? updater(m) : m)),
              }
            : t,
        ),
      );
    };

    try {
      if (!isDesktopRuntime()) {
        throw new Error('NEXUS AI runs models locally in the desktop app. Start it with "npm run electron:dev".');
      }
      const cloudSel = parseCloudModelId(activeModel);
      const installedMatch = installedModels.find(
        (m) => m.id === activeModel && m.localFilePath && isLocalGgufFile(m),
      );
      if (!cloudSel && activeModel !== 'llamacpp:active' && !installedMatch) {
        throw new Error(
          'The model selected for this chat is no longer in your library. Pick a model from the model menu above the message box.',
        );
      }
      const blocked = installedMatch ? chatModelBlockReason(installedMatch) : null;
      if (blocked) {
        throw new Error(
          `"${installedMatch?.name}" can't be used for chat: ${blocked}. Pick a chat/instruct GGUF from the model menu.`,
        );
      }

      // Earlier turns only. The new prompt is sent once by the chat loop, never duplicated.
      const priorTurns = [...updatedMessages];
      const last = priorTurns[priorTurns.length - 1];
      if (last && last.role === 'user' && last.content.trim() === promptText) priorTurns.pop();
      const history = priorTurns
        .filter((m) => !m.isError && !m.isStreaming && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }));

      setLiveActivity({ ...IDLE_ACTIVITY, phase: 'processing-prompt', startedAt: Date.now() });

      const result = await runDesktopLlamaMcpChatLoop({
        requestId,
        prompt: promptText,
        history,
        systemPrompt,
        knowledgeNotes: knowledge.filter((k) => k.enabled).map((k) => `${k.title}: ${k.snippet}`),
        styleInstructions: tools.filter((t) => t.enabled).map((t) => t.description),
        mcpServers,
        installedMatch,
        cloud: (() => {
          const c = parseCloudModelId(activeModel);
          if (!c) return null;
          const prov = cloudProviders.find((p) => p.id === c.providerId);
          return { providerId: c.providerId, model: c.model, providerName: prov?.name ?? 'Cloud' };
        })(),
        llamaConfig: llamaConfigRef.current,
        sectorContext: sectorTelemetry.syncToChat ? sectorTelemetry : undefined,
        signal: abortController.signal,
        onMeta: (meta) => {
          updateAiMessage((m) => ({ ...m, providerUsed: meta.providerUsed, modelLabel: meta.modelLabel }));
          void refreshLlamaStatus();
        },
        onToken: (delta) => {
          modelPulse.token('content');
          updateAiMessage((m) => ({ ...m, content: m.content + delta }));
        },
        onReasoning: (delta) => {
          modelPulse.token('reasoning');
          updateAiMessage((m) => ({ ...m, reasoning: (m.reasoning || '') + delta }));
        },
        onToolStart: (trace) => {
          updateAiMessage((m) => ({ ...m, toolCalls: [...(m.toolCalls || []), trace] }));
        },
        onToolResult: (trace) => {
          updateAiMessage((m) => ({
            ...m,
            toolCalls: (m.toolCalls || []).some((tc) => tc.id === trace.id)
              ? (m.toolCalls || []).map((tc) => (tc.id === trace.id ? trace : tc))
              : [...(m.toolCalls || []), trace],
          }));
        },
        onActivity: (patch) => setLiveActivity((a) => ({ ...a, ...patch })),
        webAccess,
        activeSkill: (() => {
          const t = threadsRef.current.find((x) => x.id === resolvedThreadId);
          return skills.find((sk) => sk.id === t?.skillId && sk.enabled) ?? null;
        })(),
        availableSkills: skills,
        lens: lensEnabled,
        onLens: (piece) => {
          modelPulse.probability(piece.p);
          updateAiMessage((m) => ({ ...m, lens: [...(m.lens || []), piece] }));
        },
      });

      updateAiMessage((m) => ({
        ...m,
        content:
          result.replyIsFinal || result.reply.length > m.content.length
            ? result.reply
            : m.content || (result.toolCalls.length > 0 ? '' : '_The model returned an empty reply._'),
        reasoning: result.reasoning || m.reasoning,
        toolCalls: result.toolCalls.length > 0 ? result.toolCalls : m.toolCalls,
        modelLabel: result.modelLabel,
        timings: result.timings ?? undefined,
        lens: result.lens.length > 0 ? result.lens : m.lens,
        isStreaming: false,
      }));
      setLiveActivity((a) => ({ ...a, phase: 'done', activeTool: null }));
      lastFailedPromptRef.current = null;
      void refreshLlamaStatus();
    } catch (err: unknown) {
      const wasAborted = abortController.signal.aborted;
      const errText = cleanIpcError(err instanceof Error ? err.message : 'Generation failed.');
      setLiveActivity((a) => ({
        ...a,
        phase: wasAborted ? 'stopped' : 'error',
        activeTool: null,
        error: wasAborted ? null : errText,
      }));
      updateAiMessage((m) => ({
        ...m,
        isStreaming: false,
        content: m.content || (wasAborted ? '_Generation stopped by user._' : ''),
      }));
      if (!wasAborted) {
        const message = cleanIpcError(
          err instanceof Error ? err.message : 'Unable to reach NEXUS AI right now.',
        );
        setChatError(message);
        // Remove empty failed placeholder
        setThreads((prev) =>
          prev.map((t) =>
            t.id === resolvedThreadId
              ? {
                  ...t,
                  messages: t.messages.filter(
                    (m) => m.id !== aiMsgId || m.content.trim().length > 0 || (m.toolCalls?.length ?? 0) > 0,
                  ),
                }
              : t,
          ),
        );
      }
    } finally {
      if (activeChatRequestRef.current?.requestId === requestId) {
        activeChatRequestRef.current = null;
      }
      setIsThinking(false);
      modelPulse.end();
    }
  };

  // Thought Lens: fork a reply from a word the model almost chose.
  const handleSelectPath = (messageId: string, pathIndex: number) => {
    if (!activeThread) return;
    setThreads((prev) =>
      prev.map((t) =>
        t.id !== activeThread.id
          ? t
          : {
              ...t,
              messages: t.messages.map((m) => {
                if (m.id !== messageId || !m.paths?.[pathIndex]) return m;
                const p = m.paths[pathIndex];
                return { ...m, activePath: pathIndex, content: p.content, lens: p.lens };
              }),
            },
      ),
    );
  };

  const handleLensFork = async (messageId: string, pieceIndex: number, altIndex: number) => {
    if (!activeThread || isThinking) return;
    const threadId = activeThread.id;
    const msgs = activeThread.messages;
    const idx = msgs.findIndex((m) => m.id === messageId);
    const msg = msgs[idx];
    const userIdx = msgs.slice(0, idx).map((m) => m.role).lastIndexOf('user');
    if (!msg?.lens || userIdx < 0) return;
    const chosen = msg.lens[pieceIndex];
    const alt = chosen?.alts[altIndex];
    if (!chosen || !alt) return;

    const head = msg.lens.slice(0, pieceIndex);
    const forkPiece = {
      t: alt.t,
      p: alt.p,
      alts: [{ t: chosen.t, p: chosen.p }, ...chosen.alts.filter((_, i) => i !== altIndex)],
    };
    const prefix = head.map((l) => l.t).join('') + alt.t;
    const basePaths = msg.paths && msg.paths.length > 0
      ? msg.paths
      : [{ id: 'path-0', label: 'Original reply', content: msg.content, lens: msg.lens }];
    const newPathIndex = basePaths.length;
    const label = `“${alt.t.trim() || alt.t}” instead of “${chosen.t.trim() || chosen.t}”`;

    const patchPath = (fn: (p: { content: string; lens: typeof head }) => { content: string; lens: typeof head }) =>
      setThreads((prev) =>
        prev.map((t) =>
          t.id !== threadId
            ? t
            : {
                ...t,
                messages: t.messages.map((m) => {
                  if (m.id !== messageId || !m.paths) return m;
                  const paths = m.paths.map((p, i) => (i === newPathIndex ? { ...p, ...fn({ content: p.content, lens: p.lens || [] }) } : p));
                  const active = paths[newPathIndex];
                  return { ...m, paths, content: active.content, lens: active.lens };
                }),
              },
        ),
      );

    setThreads((prev) =>
      prev.map((t) =>
        t.id !== threadId
          ? t
          : {
              ...t,
              messages: t.messages.map((m) =>
                m.id !== messageId
                  ? m
                  : {
                      ...m,
                      paths: [...basePaths, { id: `path-${Date.now()}`, label, content: prefix, lens: [...head, forkPiece] }],
                      activePath: newPathIndex,
                      content: prefix,
                      lens: [...head, forkPiece],
                      isStreaming: true,
                    },
              ),
            },
      ),
    );

    const requestId = `fork-${Date.now()}`;
    const abortController = new AbortController();
    activeChatRequestRef.current = { requestId, abort: abortController };
    setIsThinking(true);
    modelPulse.start();
    setChatError(null);
    setLiveActivity({ ...IDLE_ACTIVITY, phase: 'generating', startedAt: Date.now() });
    try {
      await runDesktopLensFork({
        requestId,
        systemPrompt,
        styleInstructions: tools.filter((t) => t.enabled).map((t) => t.description),
        knowledgeNotes: knowledge.filter((k) => k.enabled).map((k) => `${k.title}: ${k.snippet}`),
        sectorContext: sectorTelemetry.syncToChat ? sectorTelemetry : undefined,
        history: msgs
          .slice(0, userIdx)
          .filter((m) => !m.isError && !m.isStreaming && m.content.trim())
          .map((m) => ({ role: m.role, content: m.content })),
        prompt: msgs[userIdx].content,
        prefix,
        signal: abortController.signal,
        onToken: (delta) => {
          modelPulse.token('content');
          patchPath((p) => ({ content: p.content + delta, lens: p.lens }));
        },
        onLens: (piece) => {
          modelPulse.probability(piece.p);
          patchPath((p) => ({ content: p.content, lens: [...p.lens, piece] }));
        },
      });
      setLiveActivity((a) => ({ ...a, phase: 'done' }));
    } catch (err: unknown) {
      if (!abortController.signal.aborted) {
        setChatError(cleanIpcError(err instanceof Error ? err.message : 'Fork failed.'));
        setLiveActivity((a) => ({ ...a, phase: 'error' }));
      }
    } finally {
      setThreads((prev) =>
        prev.map((t) =>
          t.id !== threadId
            ? t
            : { ...t, messages: t.messages.map((m) => (m.id === messageId ? { ...m, isStreaming: false } : m)) },
        ),
      );
      if (activeChatRequestRef.current?.requestId === requestId) activeChatRequestRef.current = null;
      setIsThinking(false);
      modelPulse.end();
    }
  };

  // Model Hub Actions
  const handleDownloadModel = async (item: ExternalModelCatalogItem) => {
    if (isDesktopRuntime()) {
      const res = await desktopDownloadModel(item, (progress) => {
        setDownloadProgress((prev) => ({ ...prev, [item.id]: progress }));
      });
      if (Array.isArray(res.models) && res.models.length > 0) {
        setInstalledModels(res.models);
      } else {
        setInstalledModels((prev) => [res.model, ...prev.filter((m) => m.id !== res.model.id)]);
      }
      return;
    }
    let pollTimer: number | undefined;
    try {
      pollTimer = window.setInterval(() => {
        fetch(`/api/models/download/progress/${encodeURIComponent(item.id)}`)
          .then((r) => r.json())
          .then((d: { progress?: ModelDownloadProgress | null }) => {
            if (d.progress) {
              setDownloadProgress((prev) => ({ ...prev, [item.id]: d.progress! }));
            }
          })
          .catch(() => {});
      }, 450);

      const resp = await fetch('/api/models/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item),
      });
      const data = (await resp.json()) as {
        model?: InstalledExternalModel;
        models?: InstalledExternalModel[];
        error?: string;
      };
      if (!resp.ok || !data.model) {
        throw new Error(data.error || 'Failed to download model.');
      }
      if (Array.isArray(data.models)) {
        setInstalledModels(data.models);
      }
      await syncInstalledModelToDesktop(data.model);
    } finally {
      if (pollTimer) window.clearInterval(pollTimer);
    }
  };

  const handleImportGgufPath = async (filePath: string, name?: string) => {
    if (isDesktopRuntime()) {
      const res = await desktopImportGgufPath(filePath, name);
      setInstalledModels(res.models.length > 0 ? res.models : [res.model, ...installedModels]);
      return;
    }
    const resp = await fetch('/api/models/import-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filePath, name }),
    });
    const data = (await resp.json()) as {
      model?: InstalledExternalModel;
      models?: InstalledExternalModel[];
      error?: string;
    };
    if (!resp.ok || !data.model) {
      throw new Error(data.error || 'Failed to import GGUF file.');
    }
    if (Array.isArray(data.models)) {
      setInstalledModels(data.models);
    }
    await syncInstalledModelToDesktop(data.model);
  };

  const handleImportGgufFile = async (file: File, name?: string) => {
    const fileWithPath = file as File & { path?: string };
    if (isDesktopRuntime() && typeof fileWithPath.path === 'string' && fileWithPath.path) {
      await handleImportGgufPath(fileWithPath.path, name);
      return;
    }
    if (isDesktopRuntime()) {
      throw new Error('Use Browse File or paste the full .gguf path to import locally in Desktop mode.');
    }
    const resp = await fetch('/api/models/import-upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-file-name': file.name,
        ...(name ? { 'x-model-name': name } : {}),
      },
      body: file,
    });
    const data = (await resp.json()) as {
      model?: InstalledExternalModel;
      models?: InstalledExternalModel[];
      error?: string;
    };
    if (!resp.ok || !data.model) {
      throw new Error(data.error || 'Failed to upload GGUF file.');
    }
    if (Array.isArray(data.models)) {
      setInstalledModels(data.models);
    }
    await syncInstalledModelToDesktop(data.model);
  };

  const handleSaveModelsDir = async (dir: string) => {
    if (isDesktopRuntime()) {
      const resolved = await desktopSetModelsStorageDir(dir);
      setModelsDir(resolved);
      setInstalledModels(await desktopListInstalledModels());
      return;
    }
    const resp = await fetch('/api/models/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelsDir: dir }),
    });
    const data = (await resp.json()) as {
      modelsDir?: string;
      models?: InstalledExternalModel[];
      error?: string;
    };
    if (!resp.ok || !data.modelsDir) {
      throw new Error(data.error || 'Failed updating storage directory.');
    }
    setModelsDir(data.modelsDir);
    if (Array.isArray(data.models)) setInstalledModels(data.models);
  };

  const handleRemoveInstalledModel = async (id: string) => {
    if (isDesktopRuntime()) {
      const remaining = await removeInstalledModelFromDesktop(id);
      setInstalledModels(remaining);
      if (activeModel === id) setActiveModel('llamacpp:active');
      return;
    }
    const resp = await fetch(`/api/models/installed/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const data = (await resp.json()) as { models?: InstalledExternalModel[]; error?: string };
    if (!resp.ok) {
      throw new Error(data.error || 'Failed to delete model.');
    }
    if (Array.isArray(data.models)) {
      setInstalledModels(data.models);
    }
    if (activeModel === id) {
      setActiveModel('llamacpp:active');
    }
    await removeInstalledModelFromDesktop(id);
  };

  // llama.cpp Actions
  const handleUpdateLlamaConfig = async (cfg: LlamaRuntimeConfig) => {
    const sanitized = sanitizeLlamaConfig(cfg);
    if (isDesktopRuntime()) {
      const updated = await desktopLlamaUpdateConfig(sanitized);
      llamaConfigRef.current = updated;
      setLlamaConfig(updated);
      const st = await desktopLlamaServerStatus();
      if (st) setLlamaStatus(st);
      return;
    }
    const resp = await fetch('/api/llama/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sanitized),
    });
    const data = (await resp.json()) as { config?: LlamaRuntimeConfig; status?: LlamaServerStatus };
    if (data.config) setLlamaConfig(data.config);
    if (data.status) setLlamaStatus(data.status);
  };

  const handleStartLlamaModel = async (model: InstalledExternalModel) => {
    if (isDesktopRuntime()) {
      if (!model.localFilePath) {
        throw new Error('Model has no local .gguf file path.');
      }
      const blocked = chatModelBlockReason(model);
      if (blocked) {
        throw new Error(`"${model.name}" can't be loaded as a chat model: ${blocked}.`);
      }
      const st = await desktopLlamaStartServer(
        model.localFilePath,
        model.id,
        model.name,
        llamaConfig,
      );
      setLlamaStatus(st);
      setActiveModel(model.id);
      return;
    }
    const resp = await fetch('/api/llama/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        modelId: model.id,
        modelPath: model.localFilePath,
        modelName: model.name,
        config: llamaConfig,
      }),
    });
    const data = (await resp.json()) as {
      status?: LlamaServerStatus;
      error?: string;
    };
    if (data.status) setLlamaStatus(data.status);
    if (!resp.ok) {
      throw new Error(data.error || 'Failed starting llama-server.');
    }
    setActiveModel(model.id);
  };

  const handleStopLlamaServer = async () => {
    if (isDesktopRuntime()) {
      const st = await desktopLlamaStopServer();
      setLlamaStatus(st);
      return;
    }
    const resp = await fetch('/api/llama/stop', { method: 'POST' });
    const data = (await resp.json()) as { status?: LlamaServerStatus };
    if (data.status) setLlamaStatus(data.status);
  };

  const handleDetectLlamaServer = async () => {
    if (isDesktopRuntime()) {
      await desktopLlamaDetectHardware();
      await refreshLlamaStatus();
      return;
    }
    const resp = await fetch('/api/llama/detect', { method: 'POST' });
    const data = (await resp.json()) as {
      status?: LlamaServerStatus;
      config?: LlamaRuntimeConfig;
    };
    if (data.status) setLlamaStatus(data.status);
    if (data.config) setLlamaConfig(data.config);
  };

  const handleToggleKnowledge = (id: string) => {
    setKnowledge((prev) =>
      prev.map((k) => (k.id === id ? { ...k, enabled: !k.enabled } : k)),
    );
  };

  const handleAddKnowledge = (title: string, snippet: string) => {
    setKnowledge((prev) => [
      ...prev,
      { id: `know-${Date.now()}`, title, snippet, enabled: true },
    ]);
  };

  const handleToggleTool = (id: string) => {
    setTools((prev) =>
      prev.map((t) => (t.id === id ? { ...t, enabled: !t.enabled } : t)),
    );
  };

  const handleToggleMcpServer = (id: string) => {
    setMcpServers((prev) => toggleMcpServerById(prev, id));
  };

  const handleSaveMcpServer = (input: {
    id?: string;
    name: string;
    transport: McpTransport;
    endpoint: string;
    cwd?: string;
    capabilities: string[];
    env?: Record<string, string>;
    timeoutMs?: number;
  }) => {
    if (input.id) {
      setMcpServers((prev) =>
        prev.map((srv) =>
          srv.id === input.id
            ? {
                ...srv,
                name: input.name,
                transport: input.transport,
                endpoint: input.endpoint,
                cwd: input.cwd,
                capabilities: input.capabilities,
                env: input.env,
                timeoutMs: input.timeoutMs,
                status: 'standby',
                discoveredTools: [],
              }
            : srv,
        ),
      );
      return;
    }

    const newSrv: NexusMcpServer = {
      id: `mcp-custom-${Date.now()}`,
      name: input.name,
      transport: input.transport,
      endpoint: input.endpoint,
      cwd: input.cwd,
      env: input.env,
      timeoutMs: input.timeoutMs,
      description: `Custom ${input.transport.toUpperCase()} Model Context Protocol server.`,
      capabilities: input.capabilities,
      discoveredTools: [],
      enabled: true,
      status: 'standby',
      isCustom: true,
    };
    setMcpServers((prev) => [newSrv, ...prev]);
  };

  const handleDeleteMcpServer = (id: string) => {
    if (isDesktopRuntime()) {
      void desktopMcpDisconnect(id).catch(() => {});
    } else {
      void fetch('/api/mcp/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      }).catch(() => {});
    }
    setMcpServers((prev) => prev.filter((srv) => srv.id !== id));
  };

  const handleConnectMcpServer = async (id: string, override?: NexusMcpServer): Promise<string> => {
    const target = override ?? mcpServers.find((srv) => srv.id === id);
    if (!target) return 'MCP server not found.';

    setMcpServers((prev) =>
      prev.map((srv) => (srv.id === id ? { ...srv, status: 'connecting', lastError: null } : srv)),
    );

    try {
      if (isDesktopRuntime()) {
        const st = await desktopMcpConnect(target);
        setMcpServers((prev) =>
          prev.map((srv) =>
            srv.id === id
              ? {
                  ...srv,
                  status: st.status === 'connected' ? 'connected' : 'error',
                  pid: st.pid ?? null,
                  latencyMs: st.latencyMs,
                  discoveredTools: Array.isArray(st.tools) ? st.tools : [],
                  lastError: st.lastError ?? null,
                }
              : srv,
          ),
        );
        return st.status === 'connected'
          ? `Connected (${st.tools?.length ?? 0} tool${(st.tools?.length ?? 0) === 1 ? '' : 's'} discovered).`
          : st.lastError || 'Connection failed.';
      }

      const resp = await fetch('/api/mcp/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          name: target.name,
          transport: target.transport,
          endpoint: target.endpoint,
          args: target.args,
          cwd: target.cwd,
          env: target.env,
          headers: target.headers,
        }),
      });
      const data = (await resp.json()) as {
        state?: {
          status: 'connected' | 'error';
          pid?: number | null;
          latencyMs?: number;
          tools?: McpToolSchema[];
          lastError?: string | null;
        };
        error?: string;
      };
      const st = data.state;
      if (!resp.ok || !st) {
        throw new Error(data.error || 'Failed connecting MCP server.');
      }

      setMcpServers((prev) =>
        prev.map((srv) =>
          srv.id === id
            ? {
                ...srv,
                status: st.status,
                pid: st.pid ?? null,
                latencyMs: st.latencyMs,
                discoveredTools: Array.isArray(st.tools) ? st.tools : [],
                lastError: st.lastError ?? null,
              }
            : srv,
        ),
      );
      return st.status === 'connected'
        ? `Connected (${st.tools?.length ?? 0} tool${(st.tools?.length ?? 0) === 1 ? '' : 's'} discovered).`
        : st.lastError || 'Connection failed.';
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to reach MCP backend.';
      setMcpServers((prev) =>
        prev.map((srv) => (srv.id === id ? { ...srv, status: 'error', lastError: msg } : srv)),
      );
      return msg;
    }
  };

  // ---------------------------------------------------------------- plugins
  const commitPluginChange = (next: { servers: NexusMcpServer[]; skills: NexusSkill[]; plugins: InstalledPlugin[] }) => {
    setMcpServers(next.servers);
    setSkills(next.skills);
    setPlugins(next.plugins);
  };

  /** Connect a plugin's server, then check that the app behind it (Blender, Unreal) really answers. */
  const connectPluginServer = async (serverId: string, override?: NexusMcpServer): Promise<string> => {
    const msg = await handleConnectMcpServer(serverId, override);
    if (!/^Connected/.test(msg) || !isDesktopRuntime()) return msg;
    const srv = override ?? mcpServers.find((s) => s.id === serverId);
    const entry = srv?.pluginId ? PLUGIN_CATALOG.find((c) => c.id === plugins.find((p) => p.id === srv.pluginId)?.catalogId || c.id === srv.pluginId) : undefined;
    if (!entry?.probe) return msg;
    try {
      const r = await desktopMcpExecuteTool(serverId, entry.probe.tool, entry.probe.args, 'manual', 15_000);
      if (r.isError) throw new Error(r.contentText.slice(0, 300));
      return `${msg}\n${entry.name} answered (${entry.probe.tool} OK).`;
    } catch (err) {
      const why = cleanIpcError(err instanceof Error ? err.message : String(err));
      const text = `The MCP server started, but ${entry.name.split(' (')[0]} itself did not answer: ${why}\n${entry.probe.failHint}`;
      setMcpServers((prev) => prev.map((s) => (s.id === serverId ? { ...s, status: 'error', lastError: text } : s)));
      return text;
    }
  };

  const installAndConnect = async (res: ReturnType<typeof buildCatalogInstall>): Promise<string> => {
    // Drop any running connection of an older version first.
    if (isDesktopRuntime()) await desktopMcpDisconnect(res.server.id).catch(() => {});
    commitPluginChange(applyInstall(mcpServers, skills, plugins, res));
    const connectMsg = await connectPluginServer(res.server.id, res.server);
    const skillNote = res.skills.length > 0 ? ` Skill: ${res.skills.map((s) => `/${s.slug}`).join(', ')}.` : '';
    return `${res.plugin.name} installed.${skillNote}\n${
      /^Connected/.test(connectMsg)
        ? connectMsg
        : `Not connected yet: ${connectMsg}\nFinish the setup steps, then click Connect.`
    }`;
  };

  const handleInstallCatalogPlugin = async (entry: CatalogPlugin, config: Record<string, string>) =>
    installAndConnect(buildCatalogInstall(entry, config, skills));

  const handleInstallBundleFile = async (entry: CatalogPlugin | null): Promise<string | null> => {
    const api = desktopPlugins();
    if (!api) throw new Error('Installing bundles needs the NEXUS desktop app.');
    const bundle = await api.installBundle();
    if (!bundle) return null;
    if (entry && !bundleMatchesCatalog(entry, bundle.manifest)) {
      await api.removeBundle(bundle.dir).catch(() => {});
      throw new Error(`"${bundle.manifest.displayName}" is not a ${entry.name} bundle. Pick the file from ${entry.homepage}.`);
    }
    const config: Record<string, string> = {};
    for (const [k, f] of Object.entries(bundle.manifest.userConfig)) {
      if (f.default !== undefined) config[k] = Array.isArray(f.default) ? f.default.join(',') : String(f.default);
    }
    const missing = Object.entries(bundle.manifest.userConfig).filter(([k, f]) => f.required && !config[k]);
    let resolved: Awaited<ReturnType<typeof api.resolve>>;
    try {
      resolved = await api.resolve({ dir: bundle.dir, userConfig: config });
    } catch (err) {
      if (missing.length === 0) throw err;
      // Required settings without defaults: install disabled so the user can fill them in.
      resolved = { command: bundle.manifest.mcpConfig.command, args: [], env: {}, cwd: bundle.dir };
    }
    const res = entry
      ? buildCatalogInstall(entry, config, skills, { ...bundle, ...resolved })
      : buildBundleInstall(bundle, resolved, config);
    if (missing.length > 0) {
      const added = applyInstall(mcpServers, skills, plugins, res);
      commitPluginChange(applyToggle(added.servers, added.skills, added.plugins, res.plugin.id, false));
      return `${res.plugin.name} ${res.plugin.version} installed. Fill in ${missing.map(([, f]) => f.title).join(', ')} under Settings, save, then enable it.`;
    }
    return installAndConnect(res);
  };

  const handleReconfigurePlugin = async (pluginId: string, config: Record<string, string>): Promise<string> => {
    const p = plugins.find((x) => x.id === pluginId);
    if (!p) throw new Error('Plugin not found.');
    const entry = p.catalogId ? PLUGIN_CATALOG.find((c) => c.id === p.catalogId) : undefined;
    let res;
    if (p.bundle) {
      const api = desktopPlugins();
      if (!api) throw new Error('Needs the NEXUS desktop app.');
      const resolved = await api.resolve({ dir: p.bundle.dir, userConfig: config });
      res = entry ? buildCatalogInstall(entry, config, skills, { ...p.bundle, ...resolved }) : buildBundleInstall(p.bundle, resolved, config);
    } else if (entry) {
      res = buildCatalogInstall(entry, config, skills);
    } else {
      throw new Error('Plugin definition is missing.');
    }
    res.plugin.installedAt = p.installedAt;
    // Keep user edits to the plugin's skills.
    const keptSkills = skills.filter((s) => s.pluginId === pluginId);
    if (keptSkills.length > 0) res.skills = keptSkills;
    res.plugin.skillIds = res.skills.map((s) => s.id);
    return installAndConnect(res);
  };

  const handleUninstallPlugin = async (pluginId: string) => {
    const p = plugins.find((x) => x.id === pluginId);
    if (!p) return;
    if (isDesktopRuntime()) await desktopMcpDisconnect(p.mcpServerId).catch(() => {});
    if (p.bundle) await desktopPlugins()?.removeBundle(p.bundle.dir).catch(() => {});
    commitPluginChange(applyUninstall(mcpServers, skills, plugins, pluginId));
  };

  const handleTogglePlugin = (pluginId: string, enabled: boolean) => {
    const p = plugins.find((x) => x.id === pluginId);
    if (!enabled && p && isDesktopRuntime()) void desktopMcpDisconnect(p.mcpServerId).catch(() => {});
    commitPluginChange(applyToggle(mcpServers, skills, plugins, pluginId, enabled));
  };

  const handleDisconnectMcpServer = async (id: string) => {
    if (isDesktopRuntime()) {
      await desktopMcpDisconnect(id).catch(() => {});
    } else {
      await fetch('/api/mcp/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      }).catch(() => {});
    }
    setMcpServers((prev) =>
      prev.map((srv) =>
        srv.id === id ? { ...srv, status: 'standby', pid: null, lastError: null } : srv,
      ),
    );
  };

  const handleExecuteMcpTool = async (
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ contentText: string; isError: boolean }> => {
    if (isDesktopRuntime()) {
      try {
        return await desktopMcpExecuteTool(serverId, toolName, args);
      } catch (err: unknown) {
        return {
          contentText: err instanceof Error ? err.message : 'Tool execution failed.',
          isError: true,
        };
      }
    }
    const resp = await fetch('/api/mcp/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: serverId, toolName, args }),
    });
    const data = (await resp.json()) as {
      contentText?: string;
      isError?: boolean;
      error?: string;
    };
    if (!resp.ok) {
      return { contentText: data.error || 'Tool execution failed.', isError: true };
    }
    return {
      contentText: data.contentText || '',
      isError: Boolean(data.isError),
    };
  };

  const handleNavigate = (section: NexusNavSection) => {
    setActiveSection(section);
    setMobileTab('chat');
  };

  return (
    <div
      data-testid="nexus-shell"
      style={overlayCssVars as React.CSSProperties}
      className={`relative flex h-screen w-screen flex-col overflow-hidden bg-[#030712] text-slate-100 ${
        appearance.animationsEnabled ? '' : 'nexus-reduced-motion'
      }`}
    >
      {/* Persistent Full-App Artwork Layer visible across ALL tabs */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#030712]"
      >
        {/* Full-window artwork, reconstructed without the mockup's UI overlays (public/assets/aistudio/nexus-background.jpg) */}
        <img
          key={imageSlots[`tab:${activeSection}`] ? `tab:${activeSection}` : customBackground ? 'custom' : 'default'}
          src={imageSlots[`tab:${activeSection}`] || customBackground || NEXUS_BACKGROUND_URL}
          alt=""
          data-testid="app-background"
          className={`absolute inset-0 h-full w-full object-cover ${imageSlots[`tab:${activeSection}`] || customBackground ? 'object-center' : 'object-left-top'} animate-[nexusFadeIn_0.6s_ease-out]`}
        />
        {backgroundDim > 0 && (
          <div className="absolute inset-0 bg-[#030712]" style={{ opacity: backgroundDim / 100 }} />
        )}
        <LivingAmbience enabled={appearance.animationsEnabled} />

        {/* Subtle ambient cyber glow unifying left & right transparent glass */}
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_45%,rgba(56,189,248,0.06),transparent_55%),radial-gradient(circle_at_80%_20%,rgba(168,85,247,0.07),transparent_50%)]" />
      </div>

      {/* Top Glass Header */}
      <TopBar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        userAvatarUrl={effectiveUserAvatarUrl}
        accountProfile={accountProfile}
        onUpdateAccountProfile={setAccountProfile}
        hasCustomBackground={Boolean(customBackground)}
        backgroundDim={backgroundDim}
        onSetBackground={handleSetBackground}
        onSetBackgroundDim={handleSetBackgroundDim}
        sectorTelemetry={sectorTelemetry}
        onUpdateSectorTelemetry={setSectorTelemetry}
        activeModelDescriptor={activeModelDescriptor}
        installedModelsCount={installedModels.length}
        activeMcpCount={activeMcpCount}
        onNavigate={handleNavigate}
        onNewChat={() => createNewThread()}
      />

      {/* Mobile Compact Switcher */}
      <div className="nexus-panel relative z-20 flex h-10 shrink-0 items-center justify-around border-b border-[#162d54]/70 px-2 lg:hidden">
        {(
          [
            { id: 'chat', label: 'Conversation' },
            { id: 'menu', label: 'History & Nav' },
            { id: 'status', label: 'AI Status' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setMobileTab(tab.id)}
            className={`rounded-md px-3 py-1 text-[11px] font-medium ${
              mobileTab === tab.id
                ? 'bg-[#0b5ed7] text-white'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Main 3-Column Translucent NEXUS AI Layout */}
      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar */}
        <div className={`${mobileTab === 'menu' ? 'flex w-full lg:w-auto' : 'hidden lg:flex'}`}>
          <SidebarNav
            activeSection={activeSection}
            onSelectSection={(sec) => {
              setActiveSection(sec);
              if (mobileTab === 'menu') setMobileTab('chat');
            }}
            threads={filteredThreads}
            activeThreadId={activeThread?.id ?? null}
            onSelectThread={(id) => {
              setActiveThreadId(id);
              setChatError(null);
            }}
            onDeleteThread={handleDeleteThread}
            onNewChat={() => {
              createNewThread();
              if (mobileTab === 'menu') setMobileTab('chat');
            }}
          />
        </div>

        {/* Center Conversation or Secondary View */}
        <div className={`min-h-0 min-w-0 flex-1 ${mobileTab === 'chat' ? 'flex' : 'hidden lg:flex'}`}>
          {activeSection === 'chat' ? (
            <ChatWorkspace
              thread={activeThread}
              activeModel={activeModel}
              activeModelDescriptor={activeModelDescriptor}
              installedModels={installedModels}
              llamaStatus={llamaStatus}
              userAvatarUrl={effectiveUserAvatarUrl}
              bannerCityUrl={croppedAssets.bannerCity}
              isThinking={isThinking}
              sessionLocked={accountProfile.sessionStatus === 'locked'}
              chatError={chatError}
              contextSize={llamaConfig.contextSize}
              onEngineReloaded={() => void refreshLlamaStatus()}
              onOpenDreams={() => setDreamPanelOpen((v) => !v)}
              dreamUnseen={dreamState.unseen.length > 0}
              dreamSlot={
                <DreamCard
                  state={dreamState}
                  threads={threads}
                  open={dreamPanelOpen}
                  onClose={() => setDreamPanelOpen(false)}
                  onOpenThread={(id) => {
                    setActiveThreadId(id);
                    setActiveSection('chat');
                  }}
                  onExplore={(text) => {
                    setDreamPanelOpen(false);
                    const newId = createNewThread(text.split(':')[0].slice(0, 42), 'Born from a dream · Dream Mode');
                    void sendMessageToThread(newId, `While I was away you noticed this connection: "${text}". Let's explore it: what could I do with it?`);
                  }}
                />
              }
              onRenameThread={(title, subtitle) => {
                const sub = subtitle ?? undefined;
                if (!activeThread) {
                  createNewThread(title, sub || 'Ideas today. A darker, brighter tomorrow.');
                  return;
                }
                setThreads((prev) =>
                  prev.map((t) => (t.id === activeThread.id ? { ...t, title, subtitle: sub ?? t.subtitle } : t)),
                );
              }}
              onSetContextSize={async (contextSize) => {
                await handleUpdateLlamaConfig({ ...llamaConfig, contextSize });
                setChatError(null);
              }}
              knowledgeItems={knowledge}
              tools={tools}
              mcpServers={mcpServers}
              onSelectModel={setActiveModel}
              onNavigate={handleNavigate}
              onSendMessage={(text) => {
                const target = pendingThreadRef.current ?? activeThread?.id ?? null;
                pendingThreadRef.current = null;
                void sendMessageToThread(target, text);
              }}
              skills={skills}
              cloudProviders={cloudProviders}
              onSetThreadSkill={(skillId) => {
                let id = activeThread?.id ?? null;
                if (!id) {
                  id = createNewThread();
                  pendingThreadRef.current = id;
                }
                const targetId = id;
                const apply = (list: NexusThread[]) => list.map((t) => (t.id === targetId ? { ...t, skillId } : t));
                threadsRef.current = apply(threadsRef.current);
                setThreads(apply);
              }}
              onStopGeneration={handleStopGeneration}
              onDeleteMessage={handleDeleteMessage}
              onClearThread={handleClearActiveThread}
              onUnlockSession={() =>
                setAccountProfile((prev) => ({ ...prev, sessionStatus: 'active' }))
              }
              onToggleFeedback={(msgId, vote) => {
                if (!activeThread) return;
                setThreads((prev) =>
                  prev.map((t) =>
                    t.id === activeThread.id
                      ? { ...t, messages: toggleMessageFeedback(t.messages, msgId, vote) }
                      : t,
                  ),
                );
              }}
              onToggleKnowledge={handleToggleKnowledge}
              onToggleTool={handleToggleTool}
              onToggleMcpServer={handleToggleMcpServer}
              webAccess={webAccess}
              onToggleWebAccess={() => setWebAccess((v) => !v)}
              onLensFork={(id, pi, ai) => void handleLensFork(id, pi, ai)}
              onSelectPath={handleSelectPath}
              onRetryLast={() => {
                if (lastFailedPromptRef.current) {
                  void sendMessageToThread(
                    lastFailedPromptRef.current.threadId,
                    lastFailedPromptRef.current.text,
                    true,
                  );
                }
              }}
            />
          ) : activeSection === 'plugins' ? (
            <PluginsView
              plugins={plugins}
              mcpServers={mcpServers}
              skills={skills}
              onInstallCatalog={handleInstallCatalogPlugin}
              onInstallBundleFile={handleInstallBundleFile}
              onReconfigure={handleReconfigurePlugin}
              onUninstall={handleUninstallPlugin}
              onToggle={handleTogglePlugin}
              onConnect={(id) => connectPluginServer(id)}
              onNavigate={(sec) => setActiveSection(sec)}
            />
          ) : activeSection === 'skills' ? (
            <SkillsView skills={skills} onChange={setSkills} mcpServers={mcpServers} />
          ) : (
            <SecondaryViews
              onOpenPlugins={() => setActiveSection('plugins')}
              onLibraryChanged={() => {
                void desktopListInstalledModels().then(setInstalledModels).catch(() => undefined);
                void desktopGetModelsStorageDir().then((d) => d && setModelsDir(d)).catch(() => undefined);
              }}
              onCloudChanged={() => void refreshCloudProviders()}
              section={activeSection}
              projects={INITIAL_PROJECTS}
              activeModel={activeModel}
              installedModels={installedModels}
              modelsDir={modelsDir}
              llamaConfig={llamaConfig}
              llamaStatus={llamaStatus}
              downloadProgress={downloadProgress}
              knowledge={knowledge}
              tools={tools}
              mcpServers={mcpServers}
              capabilities={capabilities}
              appearance={appearance}
              onStartPromptChat={(title, prompt) => {
                const newId = createNewThread(title, 'Explore prompt · Live synthesis');
                void sendMessageToThread(newId, prompt);
              }}
              onOpenThread={(threadId) => {
                setActiveThreadId(threadId);
                setActiveSection('chat');
              }}
              onSelectModel={(modelId) => setActiveModel(modelId)}
              onDownloadModel={handleDownloadModel}
              onImportGgufPath={handleImportGgufPath}
              onImportGgufFile={handleImportGgufFile}
              onSaveModelsDir={handleSaveModelsDir}
              onRemoveInstalledModel={handleRemoveInstalledModel}
              onOpenChatWithModel={(modelId) => {
                setActiveModel(modelId);
                setActiveSection('chat');
              }}
              onUpdateLlamaConfig={handleUpdateLlamaConfig}
              onStartLlamaModel={handleStartLlamaModel}
              onStopLlamaServer={handleStopLlamaServer}
              onDetectLlamaServer={handleDetectLlamaServer}
              onToggleKnowledge={handleToggleKnowledge}
              onAddKnowledge={handleAddKnowledge}
              onToggleTool={handleToggleTool}
              onToggleMcpServer={handleToggleMcpServer}
              onSaveMcpServer={handleSaveMcpServer}
              onDeleteMcpServer={handleDeleteMcpServer}
              onConnectMcpServer={handleConnectMcpServer}
              onDisconnectMcpServer={handleDisconnectMcpServer}
              onExecuteMcpTool={handleExecuteMcpTool}
              onUpdateCapabilities={(next) => setCapabilities(sanitizeCapabilities(next))}
              onUpdateAppearance={setAppearance}
              onResetDefaults={() => {
                setCapabilities(DEFAULT_CAPABILITIES);
                setAppearance(DEFAULT_APPEARANCE);
                setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
              }}
              systemPrompt={systemPrompt}
              onUpdateSystemPrompt={setSystemPrompt}
              webAccess={webAccess}
              onToggleWebAccess={() => setWebAccess((v) => !v)}
              lensEnabled={lensEnabled}
              onToggleLens={() => setLensEnabled((v) => !v)}
            />
          )}
        </div>

        {/* Right AI Status & Capabilities Panel */}
        <div className={`${mobileTab === 'status' ? 'flex w-full lg:w-auto' : 'hidden lg:flex'}`}>
          <StatusRightPanel
            isThinking={isThinking}
            hasError={Boolean(chatError)}
            liveActivity={liveActivity}
            llamaConfig={llamaConfig}
            activeModelDescriptor={activeModelDescriptor}
            llamaStatus={llamaStatus}
            capabilities={capabilities}
            appearance={appearance}
            planetEdgeUrl={croppedAssets.planetEdge}
            onUpdateCapabilities={(next) => setCapabilities(sanitizeCapabilities(next))}
            onNavigate={handleNavigate}
          />
        </div>
      </div>
    </div>
  );
}
