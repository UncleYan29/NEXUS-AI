import React, { useEffect, useState } from 'react';
import { CreateStudio } from './CreateStudio';
import {
  ArrowRight,
  BookOpen,
  Check,
  Compass,
  Copy,
  Cpu,
  Globe,
  FolderKanban,
  FolderOpen,
  Hammer,
  Loader2,
  Pencil,
  Play,
  PlugZap,
  Plus,
  Power,
  RotateCcw,
  Settings,
  Sliders,
  Square,
  Terminal,
  Trash2,
  Wrench,
  ChevronDown,
} from 'lucide-react';
import {
  DEFAULT_CAPABILITIES,
  EXPLORE_PROMPTS,
} from '../data/nexusSeed';
import {
  BuildReadinessInfo,
  ExternalModelCatalogItem,
  InstalledExternalModel,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  McpToolSchema,
  McpTransport,
  ModelDownloadProgress,
  NexusAppearanceSettings,
  NexusCapabilities,
  NexusKnowledgeItem,
  NexusMcpServer,
  NexusModelId,
  NexusNavSection,
  NexusProject,
  NexusToolToggle,
} from '../types/nexus';
import { cleanIpcError, validateMcpServerInput } from '../utils/nexusLogic';
import {
  DesktopSystemTelemetry,
  desktopEngineLogTail,
  desktopOpenDataFolder,
  desktopSetBraveKey,
  desktopSetTavilyKey,
  desktopOpenExternal,
  desktopWebSettings,
  getBuildReadinessInfo,
  getDesktopRuntimeName,
  getDesktopTelemetry,
} from '@desktop-bridge';
import { ModelsHubView } from './ModelsHubView';
import { SettingsModelsPanel } from './SettingsModelsPanel';

interface SecondaryViewsProps {
  onCloudChanged?: () => void;
  section: Exclude<NexusNavSection, 'chat'>;
  projects: NexusProject[];
  activeModel: NexusModelId;
  installedModels: InstalledExternalModel[];
  modelsDir: string;
  llamaConfig: LlamaRuntimeConfig;
  llamaStatus: LlamaServerStatus | null;
  downloadProgress: Record<string, ModelDownloadProgress>;
  knowledge: NexusKnowledgeItem[];
  tools: NexusToolToggle[];
  mcpServers: NexusMcpServer[];
  capabilities: NexusCapabilities;
  appearance: NexusAppearanceSettings;
  onStartPromptChat: (title: string, prompt: string) => void;
  onOpenThread: (threadId: string) => void;
  onSelectModel: (model: NexusModelId) => void;
  onDownloadModel: (item: ExternalModelCatalogItem) => Promise<void>;
  onImportGgufPath: (filePath: string, name?: string) => Promise<void>;
  onImportGgufFile: (file: File, name?: string) => Promise<void>;
  onSaveModelsDir: (dir: string) => Promise<void>;
  onRemoveInstalledModel: (id: string) => Promise<void>;
  onOpenChatWithModel: (modelId: NexusModelId) => void;
  onUpdateLlamaConfig: (cfg: LlamaRuntimeConfig) => Promise<void>;
  onStartLlamaModel: (model: InstalledExternalModel) => Promise<void>;
  onStopLlamaServer: () => Promise<void>;
  onDetectLlamaServer: () => Promise<void>;
  onToggleKnowledge: (id: string) => void;
  onAddKnowledge: (title: string, snippet: string) => void;
  onToggleTool: (id: string) => void;
  onToggleMcpServer: (id: string) => void;
  onSaveMcpServer: (input: {
    id?: string;
    name: string;
    transport: McpTransport;
    endpoint: string;
    cwd?: string;
    capabilities: string[];
    env?: Record<string, string>;
    timeoutMs?: number;
  }) => void;
  onDeleteMcpServer: (id: string) => void;
  onOpenPlugins?: () => void;
  onLibraryChanged?: () => void;
  onConnectMcpServer: (id: string) => Promise<string>;
  onDisconnectMcpServer: (id: string) => Promise<void>;
  onExecuteMcpTool: (
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<{ contentText: string; isError: boolean }>;
  onUpdateCapabilities: (next: NexusCapabilities) => void;
  onUpdateAppearance: (next: NexusAppearanceSettings) => void;
  onResetDefaults: () => void;
  systemPrompt: string;
  onUpdateSystemPrompt: (next: string) => void;
  webAccess: boolean;
  onToggleWebAccess: () => void;
  lensEnabled: boolean;
  onToggleLens: () => void;
}

function buildSampleArgsForSchema(schema?: Record<string, unknown>): string {
  const props = schema?.properties as Record<string, { type?: string }> | undefined;
  if (!props || typeof props !== 'object') return '{}';
  const sample: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(props)) {
    if (def?.type === 'number' || def?.type === 'integer') sample[k] = 0;
    else if (def?.type === 'boolean') sample[k] = false;
    else if (def?.type === 'array') sample[k] = [];
    else if (def?.type === 'object') sample[k] = {};
    else sample[k] = '';
  }
  return JSON.stringify(sample, null, 2);
}

export const SecondaryViews: React.FC<SecondaryViewsProps> = ({
  onCloudChanged,
  section,
  projects,
  activeModel,
  installedModels,
  modelsDir,
  llamaConfig,
  llamaStatus,
  downloadProgress,
  knowledge,
  tools,
  mcpServers,
  capabilities,
  appearance,
  onStartPromptChat,
  onOpenThread,
  onSelectModel,
  onDownloadModel,
  onImportGgufPath,
  onImportGgufFile,
  onSaveModelsDir,
  onRemoveInstalledModel,
  onOpenChatWithModel,
  onUpdateLlamaConfig,
  onStartLlamaModel,
  onStopLlamaServer,
  onDetectLlamaServer,
  onToggleKnowledge,
  onAddKnowledge,
  onToggleTool,
  onToggleMcpServer,
  onSaveMcpServer,
  onDeleteMcpServer,
  onOpenPlugins,
  onLibraryChanged,
  onConnectMcpServer,
  onDisconnectMcpServer,
  onExecuteMcpTool,
  onUpdateCapabilities,
  onUpdateAppearance,
  onResetDefaults,
  systemPrompt,
  onUpdateSystemPrompt,
  webAccess,
  onToggleWebAccess,
  lensEnabled,
  onToggleLens,
}) => {
  const [hasBraveKey, setHasBraveKey] = useState(false);
  const [braveDraft, setBraveDraft] = useState('');
  const [hasTavilyKey, setHasTavilyKey] = useState(false);
  const [tavilyDraft, setTavilyDraft] = useState('');
  const [tavilyMsg, setTavilyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    void desktopWebSettings()
      .then((s) => {
        setHasBraveKey(s.hasBraveKey);
        setHasTavilyKey(Boolean(s.hasTavilyKey));
      })
      .catch(() => {});
  }, []);
  const saveTavily = (key: string) =>
    void desktopSetTavilyKey(key)
      .then((s) => {
        setHasTavilyKey(Boolean(s.hasTavilyKey));
        setTavilyDraft('');
        setTavilyMsg(key ? { ok: true, text: 'Saved (encrypted on this PC). Web search now uses Tavily.' } : null);
      })
      .catch((err: unknown) =>
        setTavilyMsg({ ok: false, text: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }),
      );
  const [newKnowTitle, setNewKnowTitle] = useState('');
  const [newKnowSnippet, setNewKnowSnippet] = useState('');
  const [buildInfo, setBuildInfo] = useState<BuildReadinessInfo | null>(null);
  const [desktopTelemetry, setDesktopTelemetry] = useState<DesktopSystemTelemetry | null>(null);
  const runtimeName = getDesktopRuntimeName();
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  // MCP Add/Edit & Tool Execution State
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<McpTransport>('stdio');
  const [mcpEndpoint, setMcpEndpoint] = useState('');
  const [mcpCwd, setMcpCwd] = useState('');
  const [mcpCaps, setMcpCaps] = useState('');
  const [mcpEnv, setMcpEnv] = useState('');
  const [mcpTimeoutSec, setMcpTimeoutSec] = useState('120');
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [connectingMcpId, setConnectingMcpId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<Record<string, string>>({});

  // Live MCP tool tester state keyed by `${serverId}:${toolName}`
  const [expandedToolKey, setExpandedToolKey] = useState<string | null>(null);
  // MCP tool lists start folded so the next server is visible without scrolling.
  const [openToolLists, setOpenToolLists] = useState<Record<string, boolean>>({});
  const [toolArgsJson, setToolArgsJson] = useState<Record<string, string>>({});
  const [toolExecBusy, setToolExecBusy] = useState<string | null>(null);
  const [toolExecResult, setToolExecResult] = useState<Record<string, { text: string; isError: boolean }>>({});
  const [settingsTab, setSettingsTab] = useState<'general' | 'models'>('general');
  // Other screens (Create Studio → Manage) can open a settings tab.
  useEffect(() => {
    const onOpen = (e: Event) => {
      const tab = (e as CustomEvent<string>).detail;
      if (tab === 'models' || tab === 'general') setSettingsTab(tab);
    };
    window.addEventListener('nexus-open-settings', onOpen);
    return () => window.removeEventListener('nexus-open-settings', onOpen);
  }, []);

  useEffect(() => {
    if (section !== 'settings') return;
    let active = true;
    getBuildReadinessInfo()
      .then((data) => {
        if (active && data) setBuildInfo(data);
      })
      .catch(() => {});
    getDesktopTelemetry()
      .then((res) => {
        if (active) setDesktopTelemetry(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [section]);

  const handleAddKnowledge = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKnowTitle.trim() || !newKnowSnippet.trim()) return;
    onAddKnowledge(newKnowTitle.trim(), newKnowSnippet.trim());
    setNewKnowTitle('');
    setNewKnowSnippet('');
  };

  const resetMcpForm = () => {
    setEditingMcpId(null);
    setMcpName('');
    setMcpTransport('stdio');
    setMcpEndpoint('');
    setMcpCwd('');
    setMcpCaps('');
    setMcpEnv('');
    setMcpTimeoutSec('120');
    setMcpError(null);
  };

  const handleSubmitMcpForm = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateMcpServerInput(mcpName, mcpTransport, mcpEndpoint);
    if (!check.valid) {
      setMcpError(check.error || 'Please verify MCP fields.');
      return;
    }
    setMcpError(null);
    const env: Record<string, string> = {};
    for (const line of mcpEnv.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq <= 0) {
        setMcpError(`Environment line "${t}" must look like NAME=value.`);
        return;
      }
      env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
    }
    const timeoutSec = Number(mcpTimeoutSec);
    const parsedCaps = mcpCaps
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    onSaveMcpServer({
      id: editingMcpId || undefined,
      name: mcpName.trim(),
      transport: mcpTransport,
      endpoint: mcpEndpoint.trim(),
      cwd: mcpCwd.trim() || undefined,
      capabilities: parsedCaps.length > 0 ? parsedCaps : ['mcp_tools'],
      env: Object.keys(env).length > 0 ? env : undefined,
      timeoutMs: Number.isFinite(timeoutSec) && timeoutSec >= 5 ? Math.round(timeoutSec * 1000) : 120000,
    });
    resetMcpForm();
  };

  const handleEditMcp = (srv: NexusMcpServer) => {
    setEditingMcpId(srv.id);
    setMcpName(srv.name);
    setMcpTransport(srv.transport);
    setMcpEndpoint(srv.endpoint);
    setMcpCwd(srv.cwd || '');
    setMcpCaps(srv.capabilities.join(', '));
    setMcpEnv(
      Object.entries(srv.env || {})
        .map(([k, v]) => `${k}=${v}`)
        .join('\n'),
    );
    setMcpTimeoutSec(String(Math.round((srv.timeoutMs ?? 120000) / 1000)));
    setMcpError(null);
  };

  const handleConnectMcp = async (id: string) => {
    setConnectingMcpId(id);
    try {
      const detail = await onConnectMcpServer(id);
      setStatusMessage((prev) => ({ ...prev, [id]: detail }));
    } finally {
      setConnectingMcpId((prev) => (prev === id ? null : prev));
    }
  };

  const handleOpenToolRunner = (serverId: string, tool: McpToolSchema) => {
    const key = `${serverId}:${tool.name}`;
    if (expandedToolKey === key) {
      setExpandedToolKey(null);
      return;
    }
    setExpandedToolKey(key);
    if (!toolArgsJson[key]) {
      setToolArgsJson((prev) => ({
        ...prev,
        [key]: buildSampleArgsForSchema(tool.inputSchema),
      }));
    }
  };

  const handleRunMcpTool = async (serverId: string, toolName: string) => {
    const key = `${serverId}:${toolName}`;
    setToolExecBusy(key);
    try {
      let parsedArgs: Record<string, unknown> = {};
      const raw = (toolArgsJson[key] || '{}').trim();
      if (raw) {
        parsedArgs = JSON.parse(raw) as Record<string, unknown>;
      }
      const res = await onExecuteMcpTool(serverId, toolName, parsedArgs);
      setToolExecResult((prev) => ({
        ...prev,
        [key]: { text: res.contentText, isError: res.isError },
      }));
    } catch (err: unknown) {
      setToolExecResult((prev) => ({
        ...prev,
        [key]: {
          text: err instanceof Error ? cleanIpcError(err.message) : 'Tool execution error',
          isError: true,
        },
      }));
    } finally {
      setToolExecBusy(null);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
    } catch {
      // ignore clipboard restrictions
    }
    setCopiedCmd(cmd);
    setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 1500);
  };

  const activeMcpCount = mcpServers.filter((srv) => srv.status === 'connected').length;

  return (
    <main className="studio-scroll relative z-10 min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent px-4 py-4 lg:pl-[255px] xl:pl-[305px]">
      {section === 'explore' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#1b3863]/70 pb-3">
            <Compass className="h-5 w-5 text-sky-400" />
            <div>
              <h1 className="text-[18px] font-semibold text-white">Explore Ideas</h1>
              <p className="text-[12px] text-slate-300">
                Launch a new conversation from curated futures, science, and design prompts.
              </p>
            </div>
          </div>

          <CreateStudio onOpenModelSettings={() => window.dispatchEvent(new CustomEvent('nexus-open-settings', { detail: 'models' }))} />
          <div className="grid gap-3 md:grid-cols-2">
            {EXPLORE_PROMPTS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onStartPromptChat(item.title, item.prompt)}
                className="nexus-card group flex flex-col justify-between rounded-xl border border-[#1a3763]/80 p-4 text-left transition-all hover:border-sky-400/75"
              >
                <div>
                  <div className="text-[10px] font-semibold tracking-[0.18em] text-sky-400">
                    {item.category}
                  </div>
                  <h2 className="mt-1 text-[15px] font-semibold text-white">{item.title}</h2>
                  <p className="mt-1.5 text-[12px] leading-relaxed text-slate-200">
                    {item.prompt}
                  </p>
                </div>
                <div className="mt-3 flex items-center gap-1 text-[11px] font-medium text-sky-400 transition-transform group-hover:translate-x-0.5">
                  <span>Start conversation</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {section === 'projects' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#1b3863]/70 pb-3">
            <FolderKanban className="h-5 w-5 text-sky-400" />
            <div>
              <h1 className="text-[18px] font-semibold text-white">Projects</h1>
              <p className="text-[12px] text-slate-300">
                Active research initiatives linked to conversation threads.
              </p>
            </div>
          </div>
          <div className="space-y-2.5">
            {projects.map((proj) => (
              <div
                key={proj.id}
                className="nexus-card flex flex-col justify-between gap-3 rounded-xl border border-[#1a3763]/80 p-4 sm:flex-row sm:items-center"
              >
                <div>
                  <div className="text-[10px] font-semibold tracking-wider text-sky-400">
                    {proj.domain}
                  </div>
                  <div className="mt-0.5 text-[15px] font-semibold text-white">{proj.name}</div>
                  <p className="mt-1 text-[12px] text-slate-200">{proj.summary}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenThread(proj.threadId)}
                  className="shrink-0 rounded-lg bg-[#0b5ed7] px-3.5 py-2 text-[12px] font-semibold text-white hover:bg-[#1974f5]"
                >
                  Open Thread
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {section === 'models' && (
        <ModelsHubView
          onCloudChanged={onCloudChanged}
          activeModel={activeModel}
          installedModels={installedModels}
          modelsDir={modelsDir}
          llamaConfig={llamaConfig}
          llamaStatus={llamaStatus}
          downloadProgress={downloadProgress}
          onSelectModel={onSelectModel}
          onDownloadModel={onDownloadModel}
          onImportGgufPath={onImportGgufPath}
          onImportGgufFile={onImportGgufFile}
          onSaveModelsDir={onSaveModelsDir}
          onRemoveInstalledModel={onRemoveInstalledModel}
          onOpenChatWithModel={onOpenChatWithModel}
          onUpdateLlamaConfig={onUpdateLlamaConfig}
          onStartLlamaModel={onStartLlamaModel}
          onStopLlamaServer={onStopLlamaServer}
          onDetectLlamaServer={onDetectLlamaServer}
        />
      )}

      {section === 'knowledge' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 border-b border-[#1b3863]/70 pb-3">
            <BookOpen className="h-5 w-5 text-sky-400" />
            <div>
              <h1 className="text-[18px] font-semibold text-white">Knowledge Base</h1>
              <p className="text-[12px] text-slate-300">
                Toggle reference briefs included in NEXUS AI&apos;s live context window.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            {knowledge.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onToggleKnowledge(item.id)}
                className={`nexus-card flex w-full items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                  item.enabled ? 'border-sky-400/70' : 'border-[#172e54]/80 opacity-80'
                }`}
              >
                <div>
                  <div className="text-[13px] font-semibold text-white">{item.title}</div>
                  <p className="mt-0.5 text-[12px] text-slate-200">{item.snippet}</p>
                </div>
                <span
                  className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold ${
                    item.enabled
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'bg-slate-800/80 text-slate-300'
                  }`}
                >
                  {item.enabled ? 'ACTIVE' : 'OFF'}
                </span>
              </button>
            ))}
          </div>

          <form
            onSubmit={handleAddKnowledge}
            className="nexus-card space-y-2.5 rounded-xl border border-[#1a3763]/80 p-4"
          >
            <div className="text-[12px] font-semibold text-slate-100">Add Context Brief</div>
            <input
              type="text"
              value={newKnowTitle}
              onChange={(e) => setNewKnowTitle(e.target.value)}
              placeholder="Title (e.g. Mission Guidelines)"
              className="w-full rounded-lg border border-[#1b3863] bg-[#040a16]/70 px-3 py-2 text-[12px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
            />
            <textarea
              rows={2}
              value={newKnowSnippet}
              onChange={(e) => setNewKnowSnippet(e.target.value)}
              placeholder="Context note for NEXUS AI..."
              className="w-full rounded-lg border border-[#1b3863] bg-[#040a16]/70 px-3 py-2 text-[12px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b5ed7] px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-[#1974f5]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add to Knowledge</span>
            </button>
          </form>
        </div>
      )}

      {section === 'tools' && (
        <div className="space-y-5">
          <div className="flex items-center gap-2 border-b border-[#1b3863]/70 pb-3">
            <Wrench className="h-5 w-5 text-sky-400" />
            <div>
              <h1 className="text-[18px] font-semibold text-white">Cognitive Tools &amp; MCP</h1>
              <p className="text-[12px] text-slate-300">
                Configure reasoning modes and live Model Context Protocol (MCP) tool servers (stdio, HTTP, SSE).
              </p>
            </div>
          </div>

          {/* Cognitive Modes */}
          <div className="space-y-2.5">
            <div className="text-[11px] font-semibold tracking-[0.16em] text-slate-300">
              COGNITIVE MODES
            </div>
            {tools.map((tool) => (
              <button
                key={tool.id}
                type="button"
                onClick={() => onToggleTool(tool.id)}
                className={`nexus-card flex w-full items-center justify-between gap-4 rounded-xl border p-4 text-left transition-colors ${
                  tool.enabled ? 'border-sky-400/75' : 'border-[#172e54]/80'
                }`}
              >
                <div>
                  <div className="text-[14px] font-semibold text-white">{tool.name}</div>
                  <p className="mt-0.5 text-[12px] text-slate-200">{tool.description}</p>
                </div>
                <span
                  className={`shrink-0 rounded px-2.5 py-1 text-[10px] font-semibold ${
                    tool.enabled
                      ? 'bg-sky-500/25 text-sky-200'
                      : 'bg-slate-800/80 text-slate-300'
                  }`}
                >
                  {tool.enabled ? 'ENABLED' : 'DISABLED'}
                </span>
              </button>
            ))}
          </div>

          {/* MCP Servers Integration Section — empty by default */}
          <div data-testid="mcp-servers-section" className="space-y-3 pt-1">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <PlugZap className="h-4 w-4 text-sky-400" />
                <span className="text-[11px] font-semibold tracking-[0.16em] text-slate-200">
                  MCP SERVERS (MODEL CONTEXT PROTOCOL)
                </span>
              </div>
              <span className="rounded bg-sky-500/20 px-2 py-0.5 font-mono-tabular text-[10px] font-semibold text-sky-300">
                {activeMcpCount} CONNECTED
              </span>
            </div>

            <div className="space-y-2.5">
              {mcpServers.length === 0 ? (
                <div
                  data-testid="mcp-empty-state"
                  className="nexus-card rounded-xl border border-dashed border-[#1b3a6b] px-4 py-5 text-center text-[12px] text-slate-300"
                >
                  No MCP servers configured yet. Add a custom stdio, HTTP, or SSE MCP server below (compatible with Blender MCP, Unreal Engine MCP, Filesystem, and GitHub MCP).
                </div>
              ) : (
                mcpServers.map((srv) => {
                  const toolsList = srv.discoveredTools || [];
                  const isConnected = srv.status === 'connected';
                  return (
                    <div
                      key={srv.id}
                      data-testid={`mcp-card-${srv.id}`}
                      className={`nexus-card rounded-xl border p-4 transition-colors ${
                        isConnected ? 'border-emerald-400/65' : 'border-[#1a3763]/80'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[14px] font-semibold text-white">{srv.name}</span>
                            <span className="rounded border border-[#224478] bg-[#08152b] px-1.5 py-0.5 font-mono-tabular text-[9.5px] uppercase text-sky-300">
                              {srv.transport}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold uppercase ${
                                srv.status === 'connected'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : srv.status === 'connecting'
                                    ? 'bg-sky-500/20 text-sky-300'
                                    : srv.status === 'error'
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-slate-800/80 text-slate-300'
                              }`}
                            >
                              {srv.status}
                              {srv.latencyMs && isConnected ? ` · ${srv.latencyMs}ms` : ''}
                              {srv.pid ? ` · PID ${srv.pid}` : ''}
                            </span>
                          </div>

                          <div className="mt-1 truncate font-mono-tabular text-[11px] text-slate-300">
                            {srv.endpoint}
                          </div>

                          {srv.lastError && (
                            <div className="mt-1.5 rounded border border-rose-500/40 bg-rose-950/45 px-2.5 py-1 text-[11px] text-rose-200">
                              {srv.lastError}
                            </div>
                          )}

                          {statusMessage[srv.id] && !srv.lastError && (
                            <div className="mt-1.5 text-[11px] text-sky-300">
                              {statusMessage[srv.id]}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {isConnected ? (
                            <button
                              type="button"
                              onClick={() => void onDisconnectMcpServer(srv.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-400/45 bg-rose-950/40 px-2.5 py-1.5 text-[11px] font-medium text-rose-200 hover:bg-rose-900/50"
                            >
                              <Square className="h-3 w-3" />
                              <span>Stop</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleConnectMcp(srv.id)}
                              disabled={connectingMcpId === srv.id}
                              data-testid={`connect-mcp-${srv.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/50 bg-emerald-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-50"
                            >
                              {connectingMcpId === srv.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Power className="h-3 w-3" />
                              )}
                              <span>{connectingMcpId === srv.id ? 'Connecting...' : 'Connect'}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onToggleMcpServer(srv.id)}
                            className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                              srv.enabled
                                ? 'bg-sky-500/25 text-sky-200 hover:bg-sky-500/35'
                                : 'bg-slate-800/85 text-slate-300 hover:text-white'
                            }`}
                          >
                            {srv.enabled ? 'CHAT: ON' : 'CHAT: OFF'}
                          </button>

                          {srv.pluginId ? (
                            <button
                              type="button"
                              onClick={() => onOpenPlugins?.()}
                              title="Managed by a plugin: change or remove it on the Plugins page"
                              className="rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/10 px-2 py-1.5 text-[10.5px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20"
                            >
                              PLUGIN
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleEditMcp(srv)}
                                aria-label={`Edit ${srv.name}`}
                                className="rounded-lg p-1.5 text-slate-300 hover:bg-[#0e1f3d] hover:text-white"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>

                              <button
                                type="button"
                                onClick={() => onDeleteMcpServer(srv.id)}
                                aria-label={`Remove ${srv.name}`}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Discovered Tools & Live Tool Runner */}
                      {toolsList.length > 0 && (
                        <div className="mt-3 space-y-2 border-t border-[#152e55] pt-2.5">
                          <button
                            type="button"
                            data-testid={`mcp-tools-toggle-${srv.id}`}
                            onClick={() => setOpenToolLists((prev) => ({ ...prev, [srv.id]: !prev[srv.id] }))}
                            aria-expanded={Boolean(openToolLists[srv.id])}
                            className="group/tl flex w-full items-center gap-2 rounded-md text-left"
                          >
                            <span className="shrink-0 text-[10px] font-semibold tracking-wider text-emerald-300">
                              DISCOVERED MCP TOOLS ({toolsList.length})
                            </span>
                            {!openToolLists[srv.id] && (
                              <span className="min-w-0 flex-1 truncate font-mono-tabular text-[10px] text-slate-500">
                                {toolsList.map((t) => t.name).join(' · ')}
                              </span>
                            )}
                            <ChevronDown
                              className={`ml-auto h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-hover/tl:text-emerald-300 ${
                                openToolLists[srv.id] ? 'rotate-180' : ''
                              }`}
                            />
                          </button>
                          {openToolLists[srv.id] && (
                          <div className="space-y-1.5">
                            {toolsList.map((tool) => {
                              const key = `${srv.id}:${tool.name}`;
                              const isExpanded = expandedToolKey === key;
                              const result = toolExecResult[key];
                              return (
                                <div
                                  key={tool.name}
                                  className="rounded-lg border border-[#193561] bg-[#040c1a]/80 p-2.5"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="font-mono-tabular text-[11.5px] font-semibold text-sky-200">
                                        {tool.name}
                                      </div>
                                      {tool.description && (
                                        <div className="text-[10.5px] text-slate-300">
                                          {tool.description}
                                        </div>
                                      )}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenToolRunner(srv.id, tool)}
                                      className="inline-flex shrink-0 items-center gap-1 rounded border border-[#1f4478] bg-[#091833] px-2 py-1 text-[10.5px] font-medium text-sky-300 hover:border-sky-400"
                                    >
                                      <Play className="h-2.5 w-2.5" />
                                      <span>{isExpanded ? 'Close' : 'Test Tool'}</span>
                                    </button>
                                  </div>

                                  {isExpanded && (
                                    <div className="mt-2 space-y-2 border-t border-[#142a4d] pt-2">
                                      {tool.inputSchema && (
                                        <div className="font-mono-tabular text-[10px] text-slate-400">
                                          Schema:{' '}
                                          <code className="text-slate-300">
                                            {JSON.stringify(tool.inputSchema)}
                                          </code>
                                        </div>
                                      )}
                                      <textarea
                                        rows={3}
                                        value={toolArgsJson[key] ?? '{}'}
                                        onChange={(e) =>
                                          setToolArgsJson((prev) => ({
                                            ...prev,
                                            [key]: e.target.value,
                                          }))
                                        }
                                        aria-label={`JSON arguments for ${tool.name}`}
                                        className="w-full rounded border border-[#1b3863] bg-[#030814] p-2 font-mono-tabular text-[11px] text-sky-100 focus:border-sky-400 focus:outline-none"
                                      />
                                      <div className="flex items-center justify-end gap-2">
                                        <button
                                          type="button"
                                          disabled={toolExecBusy === key}
                                          onClick={() => void handleRunMcpTool(srv.id, tool.name)}
                                          className="inline-flex items-center gap-1 rounded bg-[#0b5ed7] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#1974f5] disabled:opacity-50"
                                        >
                                          {toolExecBusy === key ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                          ) : (
                                            <Play className="h-3 w-3" />
                                          )}
                                          <span>Execute Tool</span>
                                        </button>
                                      </div>

                                      {result && (
                                        <pre
                                          className={`studio-scroll max-h-40 overflow-auto whitespace-pre-wrap rounded border p-2 font-mono-tabular text-[10.5px] ${
                                            result.isError
                                              ? 'border-rose-500/45 bg-rose-950/40 text-rose-200'
                                              : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-100'
                                          }`}
                                        >
                                          {result.text}
                                        </pre>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* Add / Edit Custom MCP Server Form */}
            <form
              onSubmit={handleSubmitMcpForm}
              className="nexus-card space-y-2.5 rounded-xl border border-[#1a3763]/80 p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12px] font-semibold text-slate-100">
                  {editingMcpId ? 'Edit MCP Server' : 'Add Custom MCP Server'}
                </div>
                <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                  <button
                    type="button"
                    onClick={() => {
                      setMcpName('Blender MCP');
                      setMcpTransport('stdio');
                      setMcpEndpoint('uvx blender-mcp');
                      setMcpCaps('scene_info, create_object, execute_blender_code');
                      setMcpTimeoutSec('180');
                    }}
                    className="rounded border border-[#1f4478] bg-[#08152b] px-2 py-0.5 text-sky-300 hover:border-sky-400"
                  >
                    Preset: Blender MCP
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMcpName('Unreal Engine MCP');
                      setMcpTransport('stdio');
                      // Template for Python Unreal MCP servers run with uv: replace the folder with yours.
                      setMcpEndpoint('uv --directory "D:\\path\\to\\unreal-mcp\\Python" run unreal_mcp_server.py');
                      setMcpCaps('unreal_scene, spawn_actor, blueprint_exec');
                      setMcpTimeoutSec('300');
                    }}
                    className="rounded border border-[#1f4478] bg-[#08152b] px-2 py-0.5 text-sky-300 hover:border-sky-400"
                  >
                    Preset: Unreal MCP
                  </button>
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  type="text"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  placeholder="Server Name (e.g. Blender MCP)"
                  aria-label="MCP Server Name"
                  className="rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-3 py-2 text-[12px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none sm:col-span-2"
                />
                <select
                  value={mcpTransport}
                  onChange={(e) => setMcpTransport(e.target.value as McpTransport)}
                  aria-label="MCP Transport"
                  className="rounded-lg border border-[#1b3863] bg-[#040a16]/85 px-3 py-2 text-[12px] text-white focus:border-sky-400 focus:outline-none"
                >
                  <option value="stdio">stdio</option>
                  <option value="http">http</option>
                  <option value="sse">sse</option>
                </select>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={mcpEndpoint}
                  onChange={(e) => setMcpEndpoint(e.target.value)}
                  placeholder={
                    mcpTransport === 'stdio'
                      ? 'Command (e.g. uvx blender-mcp or node server.js)'
                      : 'Endpoint URL (e.g. http://127.0.0.1:3001/mcp)'
                  }
                  aria-label="MCP Server Endpoint"
                  className="rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-3 py-2 text-[12px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
                />
                <input
                  type="text"
                  value={mcpTransport === 'stdio' ? mcpCwd : mcpCaps}
                  onChange={(e) =>
                    mcpTransport === 'stdio' ? setMcpCwd(e.target.value) : setMcpCaps(e.target.value)
                  }
                  placeholder={
                    mcpTransport === 'stdio'
                      ? 'Optional Working Directory (cwd)'
                      : 'Notes / Capabilities (comma-separated)'
                  }
                  aria-label={mcpTransport === 'stdio' ? 'Working Directory' : 'MCP Capabilities'}
                  className="rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-3 py-2 text-[12px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
                />
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <textarea
                  value={mcpEnv}
                  rows={2}
                  onChange={(e) => setMcpEnv(e.target.value)}
                  placeholder={'Environment variables, one per line\nBLENDER_PORT=9876'}
                  aria-label="MCP environment variables"
                  className="rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-3 py-2 font-mono-tabular text-[11.5px] text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none sm:col-span-2"
                />
                <label className="flex flex-col gap-1 text-[11px] text-slate-300">
                  Tool timeout (seconds)
                  <input
                    type="number"
                    min={5}
                    value={mcpTimeoutSec}
                    onChange={(e) => setMcpTimeoutSec(e.target.value)}
                    aria-label="MCP tool timeout"
                    className="rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-3 py-1.5 font-mono-tabular text-[12px] text-white focus:border-sky-400 focus:outline-none"
                  />
                </label>
              </div>
              {mcpError && <div className="text-[11px] text-rose-300">{mcpError}</div>}
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0b5ed7] px-3.5 py-1.5 text-[12px] font-semibold text-white hover:bg-[#1974f5]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{editingMcpId ? 'Update MCP Server' : 'Register MCP Server'}</span>
                </button>
                {editingMcpId && (
                  <button
                    type="button"
                    onClick={resetMcpForm}
                    className="rounded-lg px-3 py-1.5 text-[12px] text-slate-300 hover:text-white"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {section === 'settings' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between border-b border-[#1b3863]/70 pb-3">
            <div className="flex items-center gap-2">
              <Settings className="h-5 w-5 text-sky-400" />
              <div>
                <h1 className="text-[18px] font-semibold text-white">
                  System Settings &amp; Overlay
                </h1>
                <p className="text-[12px] text-slate-300">
                  Tune cognitive parameters, Clear-to-Matte overlay transparency across the entire app, motion, and Tauri 2 targets.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onResetDefaults}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#1a345c] bg-[#09152a]/70 px-3 py-1.5 text-[11px] font-medium text-slate-200 hover:border-sky-400"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset defaults</span>
            </button>
          </div>

          <div className="flex gap-1 rounded-lg border border-[#1d3b69] bg-[#050d1e]/70 p-0.5 text-[12px]" role="tablist" data-testid="settings-tabs">
            {([
              ['general', 'General'],
              ['models', 'Models'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={settingsTab === id}
                data-testid={`settings-tab-${id}`}
                onClick={() => setSettingsTab(id)}
                className={`rounded-md px-3 py-1 font-semibold ${settingsTab === id ? 'bg-sky-500/25 text-white' : 'text-slate-400 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </div>

          {settingsTab === 'models' && (
            <SettingsModelsPanel installedModels={installedModels} onRemoveInstalledModel={onRemoveInstalledModel} onLibraryChanged={onLibraryChanged} />
          )}

          {settingsTab === 'general' && (
            <>
          {/* Interface Motion & Clear-to-Matte Overlay Transparency Controls */}
          <div className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4">
            <div className="flex items-center gap-2">
              <Sliders className="h-4 w-4 text-sky-400" />
              <h2 className="text-[14px] font-semibold text-white">
                Overlay Transparency (Clear Glass ↔ Matte Dark)
              </h2>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-slate-100">Overlay Matte Opacity</span>
                <span
                  data-testid="overlay-opacity-value"
                  className="font-mono-tabular font-semibold text-sky-400"
                >
                  {appearance.glassTransparency}% ·{' '}
                  {appearance.glassTransparency <= 32
                    ? 'Ultra Clear'
                    : appearance.glassTransparency >= 72
                      ? 'Deep Matte'
                      : 'Balanced Glass'}
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={92}
                value={appearance.glassTransparency}
                aria-label="Overlay Matte Opacity"
                data-testid="overlay-opacity-slider"
                onChange={(e) =>
                  onUpdateAppearance({
                    ...appearance,
                    glassTransparency: Number(e.target.value),
                  })
                }
                className="studio-slider w-full"
                style={{
                  background: `linear-gradient(to right, #22d3ee 0%, #3b82f6 ${appearance.glassTransparency}%, #0f1f3d ${appearance.glassTransparency}%, #0f1f3d 100%)`,
                }}
              />
              <div className="flex justify-between text-[10px] text-slate-400">
                <span>10% Clear (Show Full Artwork)</span>
                <span>92% Matte Overlay</span>
              </div>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-slate-100">Overlay Backdrop Blur</span>
                <span className="font-mono-tabular font-semibold text-sky-400">
                  {appearance.glassBlurPx}px
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={24}
                value={appearance.glassBlurPx}
                aria-label="Overlay Backdrop Blur"
                data-testid="overlay-blur-slider"
                onChange={(e) =>
                  onUpdateAppearance({
                    ...appearance,
                    glassBlurPx: Number(e.target.value),
                  })
                }
                className="studio-slider w-full"
                style={{
                  background: `linear-gradient(to right, #22d3ee 0%, #a855f7 ${(appearance.glassBlurPx / 24) * 100}%, #0f1f3d ${(appearance.glassBlurPx / 24) * 100}%, #0f1f3d 100%)`,
                }}
              />
            </div>

            <div className="grid gap-2 pt-1 sm:grid-cols-2">
              <button
                type="button"
                onClick={() =>
                  onUpdateAppearance({
                    ...appearance,
                    animationsEnabled: !appearance.animationsEnabled,
                  })
                }
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[12px] transition-colors ${
                  appearance.animationsEnabled
                    ? 'border-sky-400/70 bg-sky-500/15 text-white'
                    : 'border-[#163057] bg-[#040a17]/60 text-slate-300'
                }`}
              >
                <span>Orbital &amp; Spectrum Motion</span>
                <span className="font-mono-tabular text-[10px] font-semibold text-sky-300">
                  {appearance.animationsEnabled ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateAppearance({
                    ...appearance,
                    streamTelemetry: !appearance.streamTelemetry,
                  })
                }
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[12px] transition-colors ${
                  appearance.streamTelemetry
                    ? 'border-sky-400/70 bg-sky-500/15 text-white'
                    : 'border-[#163057] bg-[#040a17]/60 text-slate-300'
                }`}
              >
                <span>Idle Harmonic Waveform</span>
                <span className="font-mono-tabular text-[10px] font-semibold text-sky-300">
                  {appearance.streamTelemetry ? 'LIVE' : 'STATIC'}
                </span>
              </button>
            </div>
          </div>

          <div className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4">
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-slate-100">System prompt</span>
                <span className="text-[10.5px] text-slate-400">Sent to the model at the start of every chat</span>
              </div>
              <textarea
                value={systemPrompt}
                rows={4}
                aria-label="System prompt"
                onChange={(e) => onUpdateSystemPrompt(e.target.value)}
                className="w-full rounded-lg border border-[#1b3863] bg-[#040a16]/70 px-3 py-2 text-[12px] leading-relaxed text-white focus:border-sky-400 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-slate-100">Creativity (temperature)</span>
                <span className="font-mono-tabular font-semibold text-sky-400">
                  {llamaConfig.temperature.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={llamaConfig.temperature}
                aria-label="Creativity (temperature)"
                onChange={(e) => void onUpdateLlamaConfig({ ...llamaConfig, temperature: Number(e.target.value) })}
                className="studio-slider w-full"
                style={{
                  background: `linear-gradient(to right, #22d3ee 0%, #a855f7 ${(llamaConfig.temperature / 1.5) * 100}%, #0f1f3d ${(llamaConfig.temperature / 1.5) * 100}%, #0f1f3d 100%)`,
                }}
              />
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-slate-100">Model thinking</span>
                  <span className="text-[10.5px] text-slate-400">For reasoning models (Qwen3, DeepSeek-R1, …)</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Model thinking">
                  {(
                    [
                      { v: 'limited', label: 'Limited', hint: `Up to ${llamaConfig.thinkingBudget} tokens, then act (recommended)` },
                      { v: 'off', label: 'Off', hint: 'Answer and use tools directly; fastest' },
                      { v: 'on', label: 'Unlimited', hint: 'Think as long as it wants; can run long' },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.v}
                      type="button"
                      role="radio"
                      aria-checked={llamaConfig.thinking === o.v}
                      title={o.hint}
                      onClick={() => void onUpdateLlamaConfig({ ...llamaConfig, thinking: o.v })}
                      className={`rounded-lg border px-2 py-1.5 text-left text-[11px] transition-colors ${
                        llamaConfig.thinking === o.v
                          ? 'border-sky-400 bg-sky-500/20 text-white'
                          : 'border-[#1b3863] bg-[#040a16]/60 text-slate-300 hover:border-sky-400/50'
                      }`}
                    >
                      <div className="font-semibold">{o.label}</div>
                      <div className="text-[10px] leading-snug text-slate-400">{o.hint}</div>
                    </button>
                  ))}
                </div>
              </div>
              <p className="text-[10.5px] text-slate-400">
                Lower = focused and repeatable; higher = more varied. Context size, GPU layers and reply length are in
                Models → Engine settings.
              </p>
            </div>
          </div>

          <div className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4" data-testid="internet-lens-settings">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-sky-400" />
              <h2 className="text-[14px] font-semibold text-white">Internet &amp; Thought Lens</h2>
            </div>
            <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-[#163057] bg-[#040a17]/60 p-2.5">
              <span>
                <span className="block text-[12px] font-medium text-slate-100">Internet access</span>
                <span className="block text-[10.5px] text-slate-400">
                  Lets the AI search the web and read pages (tools web_search and fetch_webpage). Off = fully offline.
                  Also on the globe button next to the message box.
                </span>
              </span>
              <input type="checkbox" checked={webAccess} onChange={onToggleWebAccess} className="mt-1 h-4 w-4 accent-sky-500" />
            </label>
            <div className="space-y-1 rounded-lg border border-[#163057] bg-[#040a17]/60 p-2.5">
              <div className="text-[12px] font-medium text-slate-100">Search provider</div>
              <div className="text-[10.5px] text-slate-300" data-testid="search-provider-status">
                In use:{' '}
                <span className="font-semibold text-sky-200">
                  {hasTavilyKey ? 'Tavily' : hasBraveKey ? 'Brave Search' : 'DuckDuckGo (no key, can be blocked)'}
                </span>
                {hasTavilyKey && hasBraveKey ? ' · Brave as backup' : hasTavilyKey || hasBraveKey ? ' · DuckDuckGo as backup' : ''}
              </div>
              <div className="mt-1.5 space-y-1 rounded-md border border-emerald-500/25 bg-emerald-950/10 p-2" data-testid="tavily-key">
                <div className="flex items-center gap-2 text-[11.5px] font-medium text-emerald-100">
                  Tavily (recommended)
                  {hasTavilyKey && <span className="text-[10px] text-emerald-300">✓ key saved</span>}
                </div>
                <div className="text-[10.5px] text-slate-400">
                  Free: 1,000 searches a month, no credit card. Sign up at{' '}
                  <button type="button" className="text-sky-300 underline" onClick={() => void desktopOpenExternal('https://app.tavily.com')}>
                    app.tavily.com
                  </button>
                  , copy your API key (starts with tvly-) and paste it here.
                </div>
                <div className="flex gap-1.5 pt-1">
                  <input
                    type="password"
                    value={tavilyDraft}
                    onChange={(e) => setTavilyDraft(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && tavilyDraft.trim() && saveTavily(tavilyDraft)}
                    placeholder={hasTavilyKey ? 'Key saved — paste a new one to replace' : 'tvly-…'}
                    aria-label="Tavily API key"
                    autoComplete="off"
                    className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    data-testid="tavily-save"
                    disabled={!tavilyDraft.trim()}
                    onClick={() => saveTavily(tavilyDraft)}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Save
                  </button>
                  {hasTavilyKey && (
                    <button
                      type="button"
                      onClick={() => saveTavily('')}
                      className="rounded-lg border border-rose-500/45 px-2.5 py-1.5 text-[11px] text-rose-200 hover:bg-rose-950/60"
                    >
                      Remove
                    </button>
                  )}
                </div>
                {tavilyMsg && <div className={`text-[10.5px] ${tavilyMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>{tavilyMsg.text}</div>}
              </div>
              <div className="pt-1.5 text-[11.5px] font-medium text-slate-200">Brave Search (optional)</div>
              <div className="text-[10.5px] text-slate-400">
                {hasBraveKey
                  ? 'Brave key saved.'
                  : 'Brave includes $5 of free credit a month (about 1,000 searches); signing up needs a card.'}
              </div>
              <div className="flex gap-1.5 pt-1">
                <input
                  type="password"
                  value={braveDraft}
                  onChange={(e) => setBraveDraft(e.target.value)}
                  placeholder={hasBraveKey ? 'Key saved — paste a new one to replace' : 'Optional: Brave Search API key'}
                  aria-label="Brave Search API key"
                  className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16]/75 px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void desktopSetBraveKey(braveDraft).then((s) => { setHasBraveKey(s.hasBraveKey); setBraveDraft(''); })}
                  className="rounded-lg bg-[#0b5ed7] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1974f5]"
                >
                  Save
                </button>
                {hasBraveKey && (
                  <button
                    type="button"
                    onClick={() => void desktopSetBraveKey('').then((s) => setHasBraveKey(s.hasBraveKey))}
                    className="rounded-lg border border-rose-500/45 px-2.5 py-1.5 text-[11px] text-rose-200 hover:bg-rose-950/60"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
            <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-violet-400/30 bg-violet-950/20 p-2.5">
              <span>
                <span className="block text-[12px] font-medium text-violet-100">Thought Lens</span>
                <span className="block text-[10.5px] text-slate-400">
                  Records how sure the model was about every word so you can open LENS under a reply, see what it almost
                  said, and fork the reply from any word. Works on replies where no tools were offered (llama.cpp can't
                  report this while tools are active).
                </span>
              </span>
              <input type="checkbox" checked={lensEnabled} onChange={onToggleLens} className="mt-1 h-4 w-4 accent-violet-500" />
            </label>
          </div>

          {/* System & Engine: what this PC has and what NEXUS is running on it */}
          {(() => {
            const gb = (mb?: number | null) => (mb ? `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB` : '—');
            const rt = llamaStatus?.runtime ?? null;
            const variantLabel =
              rt?.variant === 'cuda'
                ? `NVIDIA CUDA ${rt.cudaVersion ?? ''}`.trim()
                : rt?.variant === 'vulkan'
                  ? 'Vulkan GPU'
                  : rt?.variant === 'cpu'
                    ? 'CPU only'
                    : rt?.variant === 'custom'
                      ? 'Custom llama-server'
                      : null;
            const phaseLabel =
              llamaStatus?.phase === 'ready' || llamaStatus?.running
                ? 'Running'
                : llamaStatus?.phase === 'loading' || llamaStatus?.phase === 'starting'
                  ? 'Loading model…'
                  : llamaStatus?.phase === 'error'
                    ? 'Error'
                    : 'Standby';
            const offload =
              llamaStatus?.gpuLayersOffloaded != null && llamaStatus.gpuLayersTotal
                ? `${llamaStatus.gpuLayersOffloaded}/${llamaStatus.gpuLayersTotal} layers on GPU`
                : llamaStatus?.running
                  ? 'GPU layers: auto'
                  : null;
            const tiles: { title: string; main: string; sub: string; ok?: boolean; warn?: boolean }[] = [
              {
                title: 'NEXUS AI',
                main: `Version ${desktopTelemetry?.appVersion ?? '2.4.7'}`,
                sub: desktopTelemetry
                  ? `${desktopTelemetry.os === 'win32' ? 'Windows' : desktopTelemetry.os} ${desktopTelemetry.arch} · Electron ${desktopTelemetry.electronVersion ?? ''}`
                  : 'Desktop app',
              },
              {
                title: 'AI ENGINE',
                main: rt ? `llama.cpp ${rt.tag}` : llamaStatus?.binaryFound ? 'llama.cpp (on PATH)' : 'Not installed',
                sub: rt ? `${variantLabel} · ${phaseLabel}` : llamaStatus?.binaryFound ? phaseLabel : 'Install it in Models',
                ok: Boolean(llamaStatus?.running),
                warn: !llamaStatus?.binaryFound,
              },
              {
                title: 'GRAPHICS',
                main: llamaStatus?.gpuName || (llamaStatus?.cudaAvailable ? 'NVIDIA GPU' : 'No NVIDIA GPU detected'),
                sub: llamaStatus?.vramMb ? `${gb(llamaStatus.vramMb)} VRAM` : 'Models run on the CPU',
              },
              {
                title: 'PROCESSOR & MEMORY',
                main: `${llamaStatus?.cpuThreads ?? '—'} CPU threads`,
                sub: `${gb(llamaStatus?.totalRamMb)} RAM`,
              },
              {
                title: 'LOADED MODEL',
                main: llamaStatus?.running && llamaStatus.activeModelName
                  ? llamaStatus.activeModelName.replace(/\.gguf$/i, '')
                  : 'None',
                sub: llamaStatus?.running
                  ? [`${(llamaStatus.contextSize ?? llamaConfig.contextSize).toLocaleString()} token context`, offload]
                      .filter(Boolean)
                      .join(' · ')
                  : 'Chosen model loads on your first message',
                ok: Boolean(llamaStatus?.running),
              },
              {
                title: 'MODEL STORAGE',
                main: desktopTelemetry?.modelsDir ?? '—',
                sub: `${installedModels.filter((m) => m.isLocalGguf || m.format === 'gguf').length} GGUF model(s) in library`,
              },
            ];
            const diagnostics = [
              `NEXUS AI ${desktopTelemetry?.appVersion ?? ''} (${desktopTelemetry?.os ?? '?'}/${desktopTelemetry?.arch ?? '?'}, Electron ${desktopTelemetry?.electronVersion ?? '?'})`,
              `Engine: ${rt ? `${rt.tag} ${variantLabel} ${rt.version ?? ''}` : llamaStatus?.binaryFound ? llamaStatus.binaryPath : 'not installed'} — ${phaseLabel}`,
              `GPU: ${llamaStatus?.gpuName ?? 'none'} ${llamaStatus?.vramMb ? gb(llamaStatus.vramMb) : ''} | CPU threads: ${llamaStatus?.cpuThreads ?? '?'} | RAM: ${gb(llamaStatus?.totalRamMb)}`,
              `Model: ${llamaStatus?.activeModelName ?? 'none'} | ctx ${llamaStatus?.contextSize ?? llamaConfig.contextSize} | ${offload ?? ''}`,
              `Settings: ctx ${llamaConfig.contextSize}, max tokens ${llamaConfig.maxTokens}, gpu layers ${llamaConfig.gpuLayers}, temp ${llamaConfig.temperature}`,
              `MCP: ${mcpServers.map((m) => `${m.name}=${m.status}`).join(', ') || 'none'}`,
              llamaStatus?.lastError ? `Last engine error: ${llamaStatus.lastError}` : '',
            ]
              .filter(Boolean)
              .join('\n');
            return (
              <div className="nexus-card space-y-3 rounded-xl border border-[#1a3763]/80 p-4" data-testid="system-engine-panel">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cpu className="h-4 w-4 text-sky-400" />
                    <h2 className="text-[14px] font-semibold text-white">System &amp; Engine</h2>
                  </div>
                  <span
                    className={`rounded px-2 py-0.5 font-mono-tabular text-[10px] font-semibold ${
                      llamaStatus?.running
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : !llamaStatus?.binaryFound
                          ? 'bg-amber-500/20 text-amber-300'
                          : 'bg-sky-500/20 text-sky-300'
                    }`}
                  >
                    {llamaStatus?.running ? '● LOCAL AI ONLINE' : !llamaStatus?.binaryFound ? 'ENGINE NOT INSTALLED' : 'STANDBY'}
                  </span>
                </div>

                <div className="grid gap-2 text-[11.5px] sm:grid-cols-3">
                  {tiles.map((t) => (
                    <div key={t.title} className="min-w-0 rounded-lg border border-[#163057] bg-[#040a17]/60 p-2.5">
                      <div className="text-[10px] font-semibold tracking-wider text-slate-400">{t.title}</div>
                      <div className="mt-0.5 truncate font-mono-tabular text-slate-100" title={t.main}>
                        {t.main}
                      </div>
                      <div
                        className={`mt-0.5 truncate text-[10.5px] ${
                          t.ok ? 'text-emerald-300' : t.warn ? 'text-amber-300' : 'text-sky-300'
                        }`}
                        title={t.sub}
                      >
                        {t.sub}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void desktopOpenDataFolder()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#1e4074] bg-[#08152b] px-3 py-1.5 text-[11.5px] font-medium text-sky-200 hover:border-sky-400"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>Open NEXUS data folder</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void desktopEngineLogTail().then((log) =>
                        copyCommand(
                          log.trim()
                            ? `${diagnostics}\n--- engine log (last lines) ---\n${log.split(/\r?\n/).slice(-40).join('\n')}`
                            : diagnostics,
                        ).then(() => setCopiedCmd(diagnostics)),
                      )
                    }
                    title="Copies a short system report you can paste when asking for help"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#1e4074] bg-[#08152b] px-3 py-1.5 text-[11.5px] font-medium text-slate-200 hover:border-sky-400"
                  >
                    {copiedCmd === diagnostics ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>{copiedCmd === diagnostics ? 'Copied' : 'Copy diagnostics'}</span>
                  </button>
                </div>
                <p className="text-[10.5px] text-slate-400">
                  Chats, settings, the AI engine and your model list are stored in the NEXUS data folder and are kept when
                  you update or reinstall the app.
                </p>
              </div>
            );
          })()}
            </>
          )}
        </div>
      )}
    </main>
  );
};
