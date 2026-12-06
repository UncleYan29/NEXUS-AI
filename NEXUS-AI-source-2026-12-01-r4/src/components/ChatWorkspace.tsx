import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Globe,
  ScanEye,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  LayoutGrid,
  Loader2,
  Lock,
  Paperclip,
  Send,
  Square,
  ThumbsDown,
  ThumbsUp,
  MoonStar,
  Pencil,
  Trash2,
  Wand2,
  X,
  Wrench,
} from 'lucide-react';
import {
  EXPLORE_PROMPTS,
  FOOTER_QUICK_TOPICS,
} from '../data/nexusSeed';
import {
  ActiveModelDescriptor,
  InstalledExternalModel,
  LlamaServerStatus,
  McpToolCallTrace,
  NexusKnowledgeItem,
  NexusMcpServer,
  NexusMessage,
  NexusModelId,
  NexusNavSection,
  NexusThread,
  NexusToolToggle,
  NexusSkill,
  CloudProviderInfo,
} from '../types/nexus';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ThoughtLens } from './ThoughtLens';
import { ToolApprovalChip } from './ToolApprovalChip';
import { ContextSizeChip, formatCtx } from './ContextSizeChip';
import { MindSlidersChip } from './MindSlidersChip';
import { matchSkills } from '../utils/skills';
import { chatModelBlockReason } from '../utils/nexusLogic';
import { isDesktopRuntime } from '@desktop-bridge';
import { ImageSlotButton, useImageSlot } from './ImageSlots';
import { NexusPrismLogo } from './NexusAssets';

interface ChatWorkspaceProps {
  thread: NexusThread | null;
  activeModel: NexusModelId;
  activeModelDescriptor: ActiveModelDescriptor;
  installedModels: InstalledExternalModel[];
  llamaStatus: LlamaServerStatus | null;
  userAvatarUrl: string | null;
  bannerCityUrl: string | null;
  isThinking: boolean;
  sessionLocked: boolean;
  chatError: string | null;
  contextSize: number;
  onRenameThread?: (title: string, subtitle?: string) => void;
  onEngineReloaded?: () => void;
  dreamSlot?: React.ReactNode;
  skills?: NexusSkill[];
  cloudProviders?: CloudProviderInfo[];
  onSetThreadSkill?: (skillId: string | null) => void;
  onOpenDreams?: () => void;
  dreamUnseen?: boolean;
  onSetContextSize: (contextSize: number) => Promise<void>;
  knowledgeItems: NexusKnowledgeItem[];
  tools: NexusToolToggle[];
  mcpServers: NexusMcpServer[];
  onSelectModel: (modelId: NexusModelId) => void;
  onNavigate: (section: NexusNavSection) => void;
  onSendMessage: (text: string) => void;
  onStopGeneration: () => void;
  onDeleteMessage: (messageId: string) => void;
  onClearThread: () => void;
  onUnlockSession: () => void;
  onToggleFeedback: (messageId: string, vote: 'up' | 'down') => void;
  onToggleKnowledge: (id: string) => void;
  onToggleTool: (id: string) => void;
  onToggleMcpServer: (id: string) => void;
  onRetryLast: () => void;
  webAccess: boolean;
  onToggleWebAccess: () => void;
  onLensFork: (messageId: string, pieceIndex: number, altIndex: number) => void;
  onSelectPath: (messageId: string, pathIndex: number) => void;
}

const ToolCallTraceCard: React.FC<{ trace: McpToolCallTrace }> = ({ trace }) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-testid={`tool-trace-${trace.id}`}
      className="my-2 rounded-lg border border-[#1d3e6f]/85 bg-[#040b18]/80 px-3 py-2 text-[11px]"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-2 text-left"
      >
        <div className="flex min-w-0 items-center gap-2">
          {trace.status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-sky-400" />
          ) : trace.status === 'success' ? (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          ) : trace.status === 'skipped' ? (
            <Wrench className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
          )}
          <span className="truncate font-mono-tabular font-semibold text-sky-200">
            {trace.toolName}
          </span>
          <span className="truncate text-[10px] text-slate-400">
            via {trace.serverName}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span
            className={`rounded px-1.5 py-0.5 font-mono-tabular text-[9.5px] font-semibold uppercase ${
              trace.status === 'running'
                ? 'bg-sky-500/20 text-sky-300'
                : trace.status === 'success'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : trace.status === 'skipped'
                    ? 'bg-slate-500/20 text-slate-300'
                    : 'bg-rose-500/20 text-rose-300'
            }`}
          >
            {trace.status}
            {trace.durationMs ? ` · ${trace.durationMs}ms` : ''}
          </span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
          )}
        </div>
      </button>

      {!expanded && trace.resultPreview && (
        <div className="mt-1 truncate font-mono-tabular text-[10px] text-slate-300">
          {trace.resultPreview}
        </div>
      )}

      {expanded && (
        <div className="mt-2 space-y-1.5 border-t border-[#152d52] pt-2 font-mono-tabular text-[10px]">
          <div>
            <div className="text-slate-400">ARGUMENTS:</div>
            <pre className="studio-scroll mt-0.5 max-h-28 overflow-auto rounded bg-[#030712] p-2 text-sky-200">
              {JSON.stringify(trace.args, null, 2)}
            </pre>
          </div>
          {(trace.fullResult || trace.error) && (
            <div>
              <div className={trace.error ? 'text-rose-400' : 'text-emerald-400'}>
                {trace.error ? 'ERROR:' : 'OUTPUT:'}
              </div>
              <pre className="studio-scroll mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#030712] p-2 text-slate-200">
                {trace.fullResult || trace.error}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  thread,
  activeModel,
  activeModelDescriptor,
  installedModels,
  llamaStatus,
  userAvatarUrl,
  bannerCityUrl,
  isThinking,
  sessionLocked,
  chatError,
  contextSize,
  onSetContextSize,
  onRenameThread,
  onEngineReloaded,
  dreamSlot,
  skills = [],
  cloudProviders = [],
  onSetThreadSkill,
  onOpenDreams,
  dreamUnseen,
  knowledgeItems,
  tools,
  mcpServers,
  onSelectModel,
  onNavigate,
  onSendMessage,
  onStopGeneration,
  onDeleteMessage,
  onClearThread,
  onUnlockSession,
  onToggleFeedback,
  onToggleKnowledge,
  onToggleTool,
  onToggleMcpServer,
  onRetryLast,
  webAccess,
  onToggleWebAccess,
  onLensFork,
  onSelectPath,
}) => {
  const isDesktop = isDesktopRuntime();
  const customBanner = useImageSlot('widget:banner');
  const bannerSrc = customBanner || bannerCityUrl;
  // "This message needs N tokens but the model's context window is M" → offer the next size that fits.
  const overflowFix = (() => {
    const m = chatError ? /needs (\d+) tokens/.exec(chatError) : null;
    if (!m) return null;
    const need = Number(m[1]) * 1.15;
    const next = [8192, 16384, 32768, 65536, 131072].find((v) => v >= need && v > contextSize);
    return next ?? null;
  })();
  const [draft, setDraft] = useState('');
  const [skillPick, setSkillPick] = useState(0);
  const activeSkill = skills.find((sk) => sk.id === thread?.skillId && sk.enabled) ?? null;
  // "/bl" (no space yet) opens the skill picker.
  const skillQuery = /^\/[\w-]*$/.test(draft) && onSetThreadSkill ? draft : null;
  const skillMatches = skillQuery !== null ? matchSkills(skillQuery, skills) : [];
  const chooseSkill = (id: string) => {
    onSetThreadSkill?.(id);
    setDraft('');
    setSkillPick(0);
  };
  const [editingHeader, setEditingHeader] = useState<{ title: string; subtitle: string } | null>(null);
  const startHeaderEdit = () =>
    setEditingHeader({
      title: thread ? thread.title : '',
      subtitle: thread ? thread.subtitle : 'Ideas today. A darker, brighter tomorrow.',
    });
  const saveHeaderEdit = () => {
    if (editingHeader && editingHeader.title.trim()) {
      onRenameThread?.(editingHeader.title.trim().slice(0, 80), editingHeader.subtitle.trim().slice(0, 140));
    }
    setEditingHeader(null);
  };
  const [lensOpen, setLensOpen] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showAttachDrawer, setShowAttachDrawer] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showPersonaDrawer, setShowPersonaDrawer] = useState(false);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const modelPickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: isThinking ? 'auto' : 'smooth', block: 'end' });
  }, [thread?.messages.length, thread?.messages[thread.messages.length - 1]?.content, isThinking]);

  useEffect(() => {
    if (!showModelPicker) return;
    const handleOutside = (e: MouseEvent) => {
      if (modelPickerRef.current && !modelPickerRef.current.contains(e.target as Node)) {
        setShowModelPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showModelPicker]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    let trimmed = draft.trim();
    if (!trimmed || isThinking || sessionLocked) return;
    if (skillQuery !== null && skillMatches.length > 0) {
      chooseSkill(skillMatches[Math.min(skillPick, skillMatches.length - 1)].id);
      return;
    }
    // "/blender make a cube": switch skill and send the rest.
    const cmd = /^\/([\w-]+)\s+([\s\S]+)$/.exec(trimmed);
    const cmdSkill = cmd ? skills.find((sk) => sk.enabled && sk.slug === cmd[1].toLowerCase()) : undefined;
    if (cmd && cmdSkill && onSetThreadSkill) {
      onSetThreadSkill(cmdSkill.id);
      trimmed = cmd[2].trim();
    }
    onSendMessage(trimmed);
    setDraft('');
    setShowAttachDrawer(false);
    setShowTemplates(false);
    setShowModelPicker(false);
    setShowPersonaDrawer(false);
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    } catch {
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1600);
    }
  };

  const activeKnowledgeCount = knowledgeItems.filter((k) => k.enabled).length;
  const messages = thread?.messages ?? [];
  const isLocalActive = activeModelDescriptor.provider === 'llamacpp';
  const isExternalActive = activeModelDescriptor.provider !== 'nexus';
  const localGgufModels = installedModels.filter(
    (m) => m.isLocalGguf || m.format === 'gguf' || m.fileName.toLowerCase().endsWith('.gguf'),
  );
  const otherExternalModels = installedModels.filter(
    (m) => !(m.isLocalGguf || m.format === 'gguf' || m.fileName.toLowerCase().endsWith('.gguf')),
  );

  return (
    <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-transparent px-3 py-3">
      {/* Main Translucent Conversation Container */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col">
        {/* Top Conversation Hero Banner — trash button hidden until hover/focus */}
        <div
          data-testid="conversation-hero-banner"
          className="group group/slot nexus-surface relative mb-3 shrink-0 overflow-hidden rounded-xl border border-[#1d3b69]/75 px-5 py-4 shadow-[0_8px_28px_rgba(0,0,0,0.38)]"
        >
          {bannerSrc && (
            <img
              src={bannerSrc}
              alt=""
              aria-hidden="true"
              className={`pointer-events-none absolute inset-0 h-full w-full object-cover object-center ${customBanner ? 'opacity-70' : 'opacity-50'}`}
            />
          )}
          <ImageSlotButton slot="widget:banner" label="header image" maxWidth={1920} className="absolute bottom-2 left-1/2 -translate-x-1/2" />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#040917]/70 via-[#07132c]/35 to-[#040917]/65" />

          <div className="relative flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[10px] font-semibold tracking-[0.2em] text-slate-200">
                <span>CONVERSATION</span>
                {onRenameThread && editingHeader === null && (
                  <button
                    type="button"
                    onClick={startHeaderEdit}
                    data-testid="edit-conversation-header"
                    aria-label="Edit conversation title and description"
                    title="Edit title and description"
                    className="rounded p-0.5 text-slate-300 opacity-0 transition-opacity hover:bg-sky-500/20 hover:text-sky-200 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-1 focus-visible:outline-sky-400"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
                {onOpenDreams && (
                  <button
                    type="button"
                    onClick={onOpenDreams}
                    data-testid="open-dreams"
                    aria-label="Dream Mode"
                    title="Dream Mode: what NEXUS found while you were away"
                    className={`relative rounded p-0.5 transition-opacity hover:bg-violet-500/20 hover:text-violet-200 focus-visible:opacity-100 ${
                      dreamUnseen ? 'text-violet-300 opacity-100' : 'text-slate-300 opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <MoonStar className="h-3 w-3" />
                    {dreamUnseen && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-violet-400" />}
                  </button>
                )}
                {thread && messages.length > 0 && (
                  <button
                    type="button"
                    onClick={onClearThread}
                    data-testid="subtle-clear-chat"
                    aria-label="Clear chat messages"
                    title="Clear conversation messages"
                    className="rounded p-0.5 text-slate-300 opacity-0 transition-opacity hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-1 focus-visible:outline-rose-400"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
              {editingHeader !== null ? (
                <div
                  className="mt-1 flex max-w-[560px] flex-col gap-1"
                  onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) saveHeaderEdit();
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveHeaderEdit();
                    if (e.key === 'Escape') setEditingHeader(null);
                  }}
                >
                  <input
                    autoFocus
                    value={editingHeader.title}
                    onChange={(e) => setEditingHeader({ ...editingHeader, title: e.target.value })}
                    placeholder="Conversation title"
                    aria-label="Conversation title"
                    className="w-full rounded-md border border-sky-400/50 bg-[#040a16]/80 px-2 py-0.5 text-[22px] font-semibold tracking-tight text-white outline-none sm:text-[25px]"
                  />
                  <input
                    value={editingHeader.subtitle}
                    onChange={(e) => setEditingHeader({ ...editingHeader, subtitle: e.target.value })}
                    placeholder="Description (optional)"
                    aria-label="Conversation description"
                    className="w-full rounded-md border border-sky-400/30 bg-[#040a16]/80 px-2 py-0.5 text-[12px] text-slate-200 outline-none"
                  />
                  <span className="text-[10px] text-slate-400">Enter to save · Esc to cancel</span>
                </div>
              ) : (
                <>
                  <h1
                    data-testid="conversation-title"
                    onDoubleClick={() => onRenameThread && startHeaderEdit()}
                    title={onRenameThread ? 'Double-click to edit' : undefined}
                    className="mt-1 truncate text-[22px] font-semibold tracking-tight text-white sm:text-[25px]"
                  >
                    {thread ? thread.title : 'New Conversation'}
                  </h1>
                  <p className="mt-0.5 truncate text-[12px] text-slate-200">
                    {thread
                      ? thread.subtitle
                      : 'All previous conversations deleted. Type below to begin a new thread.'}
                  </p>
                </>
              )}
            </div>

            {/* 1:1 Reference Right Manifesto Lockup */}
            <div className="hidden shrink-0 flex-col items-end text-right sm:flex">
              <div className="space-y-0.5 text-[10px] font-medium tracking-[0.22em] text-slate-200/90">
                <div>PEOPLE</div>
                <div>PLANET</div>
                <div>POSSIBILITIES</div>
              </div>
              <div className="mt-2.5 flex flex-col items-end text-[9px] tracking-[0.18em] text-slate-300">
                <span>A MORE</span>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-semibold tracking-[0.16em] text-white">
                    HUMAN
                  </span>
                  <span className="h-px w-10 bg-sky-300/65" />
                </div>
                <span>TOMORROW</span>
              </div>
            </div>
          </div>
        </div>

        {dreamSlot}

        {/* Scrollable Chat Message Feed */}
        <div
          role="log"
          aria-label="Conversation messages"
          aria-live="polite"
          className="studio-scroll flex-1 space-y-3.5 overflow-y-auto px-1 pr-2 lg:pl-[255px] xl:pl-[305px]"
        >
          {messages.length === 0 ? (
            <div className="nexus-surface animate-nexus-msg-in ml-auto max-w-[460px] rounded-xl border border-[#1b3966]/75 p-4 text-[12.5px] text-slate-200">
              Ready for a fresh start with{' '}
              <span className="font-semibold text-sky-300">{activeModelDescriptor.name}</span>. Send
              a message below to begin chatting.
            </div>
          ) : (
            messages.map((msg: NexusMessage) => {
              if (msg.role === 'user') {
                return (
                  <div
                    key={msg.id}
                    data-testid={`chat-msg-${msg.id}`}
                    className="group animate-nexus-msg-in flex items-start justify-end gap-2.5"
                  >
                    <div className="nexus-surface max-w-[78%] rounded-xl border border-[#1f3e6e]/80 px-4 py-2.5 shadow-[0_4px_18px_rgba(0,0,0,0.3)]">
                      <div className="mb-1 flex items-center justify-between gap-3 text-[11px]">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-100">You</span>
                          <span className="font-mono-tabular text-[10px] text-slate-300">
                            {msg.timestamp}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeleteMessage(msg.id)}
                          aria-label={`Delete message ${msg.id}`}
                          title="Delete message"
                          className="rounded p-0.5 text-slate-400 opacity-0 transition-opacity hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                      <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-slate-100">
                        {msg.content}
                      </p>
                    </div>

                    <div className="mt-0.5 h-8 w-8 shrink-0 overflow-hidden rounded-full border border-sky-400/60 bg-[#0a1830]">
                      {userAvatarUrl ? (
                        <img
                          src={userAvatarUrl}
                          alt="You"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-sky-300">
                          YOU
                        </span>
                      )}
                    </div>
                  </div>
                );
              }

              return (
                <div
                  key={msg.id}
                  data-testid={`chat-msg-${msg.id}`}
                  className="group animate-nexus-msg-in flex items-start gap-2.5"
                >
                  <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/60 bg-[#07152e]/75 shadow-[0_0_18px_rgba(14,165,233,0.32)] backdrop-blur-md">
                    <NexusPrismLogo size={22} thinking={Boolean(msg.isStreaming)} />
                  </div>

                  <div className="nexus-surface max-w-[82%] rounded-xl border border-[#1b3966]/80 px-4 py-3 shadow-[0_6px_24px_rgba(0,0,0,0.35)]">
                    <div className="mb-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-semibold tracking-wide text-sky-400">
                        {msg.modelLabel || 'NEXUS AI'}
                      </span>
                      {msg.providerUsed && (
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono-tabular text-[9px] font-semibold uppercase ${
                            msg.providerUsed === 'local-llamacpp'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-sky-500/15 text-sky-300'
                          }`}
                        >
                          {msg.providerUsed === 'local-llamacpp' ? 'local' : 'legacy cloud'}
                        </span>
                      )}
                      <span className="font-mono-tabular text-[10px] text-slate-300">
                        {msg.timestamp}
                      </span>
                    </div>

                    {Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0 && (
                      <div className="mb-2 space-y-1.5">
                        {msg.toolCalls.map((tc) => (
                          <ToolCallTraceCard key={tc.id} trace={tc} />
                        ))}
                      </div>
                    )}

                    {msg.reasoning && msg.reasoning.trim() && (
                      <details
                        className="mb-2 rounded-lg border border-[#1b3966]/70 bg-[#050d1e]/55 px-2.5 py-1.5"
                        open={Boolean(msg.isStreaming && !msg.content)}
                      >
                        <summary className="cursor-pointer select-none text-[10.5px] font-semibold tracking-wider text-violet-300">
                          {msg.isStreaming && !msg.content ? 'THINKING…' : 'MODEL REASONING'}
                        </summary>
                        <div className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap text-[11.5px] leading-relaxed text-slate-400">
                          {msg.reasoning}
                        </div>
                      </details>
                    )}

                    {msg.lens && msg.lens.length > 0 && lensOpen[msg.id] ? (
                      <ThoughtLens
                        lens={msg.lens}
                        paths={msg.paths}
                        activePath={msg.activePath}
                        busy={isThinking}
                        onFork={(pi, ai) => onLensFork(msg.id, pi, ai)}
                        onSelectPath={(i) => onSelectPath(msg.id, i)}
                      />
                    ) : msg.content ? (
                      <MarkdownRenderer content={msg.content} />
                    ) : msg.isStreaming ? (
                      <span className="text-[12px] text-slate-300">
                        {msg.reasoning ? 'Thinking…' : 'Synthesizing...'}
                      </span>
                    ) : null}

                    {msg.timings && !msg.isStreaming && (
                      <div className="mt-1.5 font-mono-tabular text-[9.5px] tracking-wide text-slate-500">
                        {msg.timings.predictedTokens} tokens · {msg.timings.tokensPerSecond.toFixed(1)} t/s · prompt{' '}
                        {msg.timings.promptTokens} tok in {(msg.timings.promptMs / 1000).toFixed(2)}s
                      </div>
                    )}

                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[#183157]/70 pt-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onToggleFeedback(msg.id, 'up')}
                          aria-label="Mark helpful"
                          aria-pressed={msg.feedback === 'up'}
                          className={`rounded p-1 transition-colors ${
                            msg.feedback === 'up'
                              ? 'bg-sky-500/25 text-sky-300'
                              : 'text-slate-300 hover:bg-[#0e1e38]/70 hover:text-white'
                          }`}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleFeedback(msg.id, 'down')}
                          aria-label="Mark unhelpful"
                          aria-pressed={msg.feedback === 'down'}
                          className={`rounded p-1 transition-colors ${
                            msg.feedback === 'down'
                              ? 'bg-rose-500/25 text-rose-300'
                              : 'text-slate-300 hover:bg-[#0e1e38]/70 hover:text-white'
                          }`}
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                        </button>
                        {msg.lens && msg.lens.length > 0 && !msg.isStreaming && (
                          <button
                            type="button"
                            onClick={() => setLensOpen((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))}
                            aria-pressed={Boolean(lensOpen[msg.id])}
                            data-testid={`lens-toggle-${msg.id}`}
                            title="Thought Lens: see how sure the AI was about each word, and fork the reply"
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-1 text-[10.5px] font-semibold tracking-wide transition-colors ${
                              lensOpen[msg.id]
                                ? 'bg-violet-500/25 text-violet-200'
                                : 'text-violet-300 hover:bg-violet-500/15'
                            }`}
                          >
                            <ScanEye className="h-3.5 w-3.5" />
                            <span>LENS</span>
                            {msg.paths && msg.paths.length > 1 && (
                              <span className="font-mono-tabular text-[9.5px] text-violet-200">{msg.paths.length} paths</span>
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleCopy(msg.id, msg.content)}
                          aria-label="Copy response"
                          className="rounded p-1 text-slate-300 transition-colors hover:bg-[#0e1e38]/70 hover:text-white"
                        >
                          {copiedId === msg.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => onDeleteMessage(msg.id)}
                        aria-label={`Delete message ${msg.id}`}
                        title="Delete message"
                        className="rounded p-1 text-slate-400 opacity-0 transition-opacity hover:bg-rose-500/20 hover:text-rose-300 group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}

          {/* Thinking Indicator — gentle color-pulsing triangle without 3 loading dots */}
          {isThinking && (
            <div
              data-testid="thinking-indicator"
              className="animate-nexus-msg-in flex items-center gap-2.5"
            >
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-sky-400/75 bg-[#061126]/88 shadow-[0_0_24px_rgba(139,92,246,0.5)] backdrop-blur-md">
                <NexusPrismLogo size={23} thinking />
              </div>
              <div className="nexus-surface flex items-center gap-3 rounded-xl border border-[#1d3f70] px-4 py-2 text-[12px]">
                <div>
                  <span className="font-semibold text-sky-400">{activeModelDescriptor.name}</span>{' '}
                  <span className="text-slate-200">
                    {isLocalActive ? 'streaming local inference' : 'synthesizing response'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onStopGeneration}
                  data-testid="stop-generation-button"
                  className="inline-flex items-center gap-1 rounded-md border border-rose-400/50 bg-rose-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-rose-200 hover:bg-rose-500/35"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            </div>
          )}

          {/* Session Locked Banner */}
          {sessionLocked && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/45 bg-amber-950/55 px-4 py-2.5 text-[12px] text-amber-100 backdrop-blur-md">
              <div className="flex items-center gap-2">
                <Lock className="h-4 w-4 shrink-0 text-amber-400" />
                <span>Operator session is locked. Unlock to resume chatting.</span>
              </div>
              <button
                type="button"
                onClick={onUnlockSession}
                className="shrink-0 rounded-md bg-amber-500/30 px-3 py-1 text-[11px] font-semibold text-white hover:bg-amber-500/45"
              >
                Unlock
              </button>
            </div>
          )}

          {/* Error Banner with Retry */}
          {chatError && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/45 bg-rose-950/55 px-4 py-2.5 text-[12px] text-rose-100 backdrop-blur-md">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{chatError}</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {overflowFix && (
                  <button
                    type="button"
                    data-testid="ctx-fix"
                    onClick={() => {
                      void onSetContextSize(overflowFix).then(onRetryLast);
                    }}
                    className="rounded-md bg-sky-500/30 px-3 py-1 text-[11px] font-semibold text-white hover:bg-sky-500/45"
                  >
                    Use {formatCtx(overflowFix)} and retry
                  </button>
                )}
                <button
                  type="button"
                  onClick={onRetryLast}
                  className="rounded-md bg-rose-500/30 px-3 py-1 text-[11px] font-semibold text-white hover:bg-rose-500/45"
                >
                  Retry
                </button>
              </div>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Optional Attachment / Knowledge Drawer */}
        {showAttachDrawer && (
          <div className="nexus-surface animate-nexus-msg-in mb-2 rounded-xl border border-[#1a345c]/80 p-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-200">
              <span>ATTACHED KNOWLEDGE CONTEXT ({activeKnowledgeCount} ACTIVE)</span>
              <button
                type="button"
                onClick={() => setShowAttachDrawer(false)}
                className="text-sky-400 hover:text-sky-300"
              >
                Done
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {knowledgeItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onToggleKnowledge(item.id)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    item.enabled
                      ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                      : 'border-[#183056] bg-[#0a1529]/60 text-slate-300 hover:text-white'
                  }`}
                >
                  {item.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Persona, Cognitive Modes & Active MCP Drawer */}
        {showPersonaDrawer && (
          <div className="nexus-surface animate-nexus-msg-in mb-2 rounded-xl border border-[#1a345c]/80 p-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-200">
              <span>PERSONA MODES &amp; MCP CONNECTIONS</span>
              <button
                type="button"
                onClick={() => setShowPersonaDrawer(false)}
                className="text-sky-400 hover:text-sky-300"
              >
                Done
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {tools.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => onToggleTool(tool.id)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                    tool.enabled
                      ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                      : 'border-[#183056] bg-[#0a1529]/60 text-slate-300 hover:text-white'
                  }`}
                >
                  {tool.name}
                </button>
              ))}
              {mcpServers.length === 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowPersonaDrawer(false);
                    onNavigate('tools');
                  }}
                  className="rounded-md border border-dashed border-[#244a84] bg-[#0a1529]/50 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400/70 hover:text-sky-300"
                >
                  + Add MCP Server
                </button>
              ) : (
                mcpServers.map((srv) => (
                  <button
                    key={srv.id}
                    type="button"
                    onClick={() => onToggleMcpServer(srv.id)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] transition-colors ${
                      srv.enabled
                        ? 'border-emerald-400/65 bg-emerald-500/15 text-emerald-200'
                        : 'border-[#183056] bg-[#0a1529]/60 text-slate-300 hover:text-white'
                    }`}
                  >
                    MCP: {srv.name} ({srv.discoveredTools?.length ?? 0} tools)
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {showTemplates && (
          <div className="nexus-surface animate-nexus-msg-in mb-2 grid grid-cols-1 gap-1.5 rounded-xl border border-[#1a345c]/80 p-2.5 sm:grid-cols-2">
            {EXPLORE_PROMPTS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setDraft(item.prompt);
                  setShowTemplates(false);
                }}
                className="rounded-lg border border-[#162b4d]/80 bg-[#0a152a]/65 p-2 text-left transition-colors hover:border-sky-400/60"
              >
                <div className="text-[11px] font-semibold text-sky-300">{item.title}</div>
                <div className="mt-0.5 truncate text-[10px] text-slate-300">{item.prompt}</div>
              </button>
            ))}
          </div>
        )}

        {/* Translucent Message Composer Bar with Whisper-Subtle Local & Cloud Model Selector */}
        <form
          onSubmit={handleSubmit}
          className="nexus-surface relative mt-2.5 flex items-center gap-2 rounded-xl border border-[#1f3e6e]/80 px-3 py-2 shadow-[0_8px_28px_rgba(0,0,0,0.45)] focus-within:border-sky-400/80"
        >
          <button
            type="button"
            onClick={() => {
              setShowAttachDrawer((v) => !v);
              setShowTemplates(false);
              setShowModelPicker(false);
              setShowPersonaDrawer(false);
            }}
            aria-label="Toggle knowledge context attachments"
            title="Attach knowledge context"
            className={`rounded-lg p-1.5 transition-colors ${
              showAttachDrawer || activeKnowledgeCount > 0
                ? 'text-sky-400 hover:bg-[#0e1f3c]/60'
                : 'text-slate-300 hover:bg-[#0e1f3c]/60 hover:text-white'
            }`}
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <ToolApprovalChip />
          {isDesktop && (
            <ContextSizeChip
              value={contextSize}
              loadedContext={llamaStatus?.running ? llamaStatus.requestedContextSize ?? llamaStatus.contextSize : null}
              engineRunning={Boolean(llamaStatus?.running)}
              onChange={onSetContextSize}
            />
          )}
          {isDesktop && (
            <MindSlidersChip engineRunning={Boolean(llamaStatus?.running)} onEngineReloaded={onEngineReloaded} />
          )}
          {activeSkill && (
            <span
              data-testid="active-skill-chip"
              title={activeSkill.description}
              className="inline-flex max-w-[180px] items-center gap-1 rounded-lg bg-sky-500/15 py-1 pl-2 pr-1 text-[11.5px] font-medium text-sky-100"
            >
              <Wand2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{activeSkill.name}</span>
              <button
                type="button"
                onClick={() => onSetThreadSkill?.(null)}
                aria-label="Turn off skill"
                className="rounded p-0.5 text-sky-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          )}

          {skillQuery !== null && (
            <div
              role="listbox"
              data-testid="skill-picker"
              className="animate-nexus-msg-in absolute bottom-[calc(100%+8px)] left-3 z-50 w-[360px] rounded-xl border border-[#22477d]/90 bg-[#050d1e]/[0.98] p-1.5 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
            >
              <div className="px-2 pb-1 pt-0.5 text-[10.5px] text-slate-400">Skills · ↑↓ to choose, Enter to use</div>
              {skillMatches.length === 0 ? (
                <div className="px-2 py-1.5 text-[11.5px] text-slate-400">No matching skill. Create one in the Skills tab.</div>
              ) : (
                skillMatches.map((sk, i) => (
                  <button
                    key={sk.id}
                    type="button"
                    role="option"
                    aria-selected={i === skillPick}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      chooseSkill(sk.id);
                    }}
                    className={`flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left ${
                      i === skillPick ? 'bg-sky-500/15' : 'hover:bg-white/5'
                    }`}
                  >
                    <Wand2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-300" />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold text-white">
                        {sk.name} <span className="font-mono-tabular text-[10.5px] font-normal text-sky-300">/{sk.slug}</span>
                      </span>
                      <span className="block truncate text-[10.5px] text-slate-400">{sk.description}</span>
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
          <input
            type="text"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setSkillPick(0);
            }}
            onKeyDown={(e) => {
              if (skillQuery === null || skillMatches.length === 0) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSkillPick((i) => (i + 1) % skillMatches.length);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSkillPick((i) => (i - 1 + skillMatches.length) % skillMatches.length);
              } else if (e.key === 'Tab') {
                e.preventDefault();
                chooseSkill(skillMatches[skillPick].id);
              } else if (e.key === 'Escape') {
                setDraft('');
              }
            }}
            placeholder={
              sessionLocked
                ? 'Session locked — unlock in header or banner above...'
                : skills.length > 0 && onSetThreadSkill
                  ? 'Type your message...  ( / for skills )'
                  : 'Type your message...'
            }
            aria-label="Type your message"
            disabled={isThinking || sessionLocked}
            className="min-w-0 flex-1 bg-transparent text-[13px] text-slate-100 placeholder:text-slate-300 focus:outline-none disabled:opacity-60"
          />

          <div ref={modelPickerRef} className="relative flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleWebAccess}
              data-testid="toggle-web-access"
              aria-pressed={webAccess}
              aria-label={webAccess ? 'Internet access on' : 'Internet access off'}
              title={webAccess ? 'Internet access ON: the AI can search the web' : 'Internet access OFF (fully offline)'}
              className={`relative rounded-lg p-1.5 transition-colors ${
                webAccess ? 'text-emerald-300 hover:bg-[#0e1f3c]/60' : 'text-slate-400 hover:bg-[#0e1f3c]/60 hover:text-sky-300'
              }`}
            >
              <Globe className="h-4 w-4" />
              {webAccess && (
                <span aria-hidden="true" className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-emerald-400" />
              )}
            </button>
            {/* Whisper-subtle Local/Cloud Model Switcher icon inside composer cluster */}
            <button
              type="button"
              onClick={() => {
                setShowModelPicker((v) => !v);
                setShowTemplates(false);
                setShowAttachDrawer(false);
                setShowPersonaDrawer(false);
              }}
              data-testid="subtle-model-trigger"
              aria-label={`Select local or cloud model (${activeModelDescriptor.name})`}
              aria-expanded={showModelPicker}
              title={`Model: ${activeModelDescriptor.name}`}
              className={`relative rounded-lg p-1.5 transition-colors ${
                showModelPicker || isExternalActive
                  ? 'text-sky-300 hover:bg-[#0e1f3c]/60'
                  : 'text-slate-400 hover:bg-[#0e1f3c]/60 hover:text-sky-300'
              }`}
            >
              <Cpu className="h-4 w-4" />
              {isExternalActive && (
                <span
                  aria-hidden="true"
                  className={`absolute right-1 top-1 h-1.5 w-1.5 rounded-full ${
                    isLocalActive
                      ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]'
                      : 'bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.9)]'
                  }`}
                />
              )}
            </button>

            {showModelPicker && (
              <div
                data-testid="subtle-model-popover"
                className="animate-nexus-msg-in absolute bottom-11 right-0 z-40 w-80 rounded-xl border border-[#1f4478]/90 bg-[#060f22]/[0.98] p-3 shadow-[0_16px_38px_rgba(0,0,0,0.75)] backdrop-blur-xl"
              >
                <div className="mb-2 flex items-center justify-between border-b border-[#152d54] pb-1.5">
                  <span className="text-[10px] font-semibold tracking-[0.16em] text-slate-300">
                    LOCAL LLAMA.CPP &amp; CLOUD MODELS
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowModelPicker(false);
                      onNavigate('models');
                    }}
                    className="text-[10px] font-medium text-sky-400 hover:text-sky-300"
                  >
                    Manage Hub
                  </button>
                </div>

                <div className="studio-scroll max-h-72 space-y-1.5 overflow-y-auto pr-0.5">
                  {/* Section 1: Local llama.cpp Inference */}
                  <div className="flex items-center justify-between pt-0.5 text-[9.5px] font-semibold tracking-wider text-emerald-300">
                    <span>LOCAL LLAMA.CPP (GGUF)</span>
                    <span className="font-mono-tabular">
                      {llamaStatus?.running ? 'ONLINE' : 'OFFLINE'}
                    </span>
                  </div>

                  {llamaStatus?.running && (
                    <button
                      type="button"
                      onClick={() => {
                        onSelectModel('llamacpp:active');
                        setShowModelPicker(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                        activeModel === 'llamacpp:active'
                          ? 'border-emerald-400/80 bg-emerald-500/20 text-white'
                          : 'border-[#162d52] bg-[#09152a]/70 text-slate-200 hover:border-emerald-400/50'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[11.5px] font-semibold">
                          {llamaStatus.activeModelName || 'Running llama-server'}
                        </div>
                        <div className="truncate text-[10px] text-emerald-300">
                          {llamaStatus.url} · {llamaStatus.cudaAvailable ? 'CUDA' : 'CPU'}
                        </div>
                      </div>
                      {activeModel === 'llamacpp:active' && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      )}
                    </button>
                  )}

                  {localGgufModels.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowModelPicker(false);
                        onNavigate('models');
                      }}
                      className="w-full rounded-lg border border-dashed border-[#1f3d6e] bg-[#081326]/65 px-2.5 py-2 text-left text-[11px] text-slate-300 hover:border-sky-400/60 hover:text-sky-200"
                    >
                      No local GGUF models yet — download or import a .gguf file in Models Hub.
                    </button>
                  ) : (
                    localGgufModels.map((ext) => {
                      const selected = activeModel === ext.id;
                      const blockReason = chatModelBlockReason(ext);
                      return (
                        <button
                          key={ext.id}
                          type="button"
                          disabled={Boolean(blockReason)}
                          title={blockReason ? `Not usable for chat: ${blockReason}` : undefined}
                          onClick={() => {
                            onSelectModel(ext.id);
                            setShowModelPicker(false);
                          }}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                            selected
                              ? 'border-emerald-400/75 bg-emerald-500/20 text-white'
                              : 'border-[#162d52] bg-[#09152a]/70 text-slate-200 hover:border-emerald-400/45'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[11.5px] font-semibold">{ext.name}</div>
                            <div className={`truncate text-[10px] ${blockReason ? 'text-amber-300/90' : 'text-emerald-300/90'}`}>
                              GGUF · {ext.sizeLabel}
                              {blockReason ? ' · not a chat model' : ''}
                            </div>
                          </div>
                          {selected && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
                        </button>
                      );
                    })
                  )}

                  {/* Section 2: optional cloud models */}
                  <div className="flex items-center justify-between pt-2 text-[9.5px] font-semibold tracking-wider text-amber-300">
                    <span>CLOUD MODELS (API)</span>
                    <span className="font-normal normal-case tracking-normal text-slate-400">data leaves this PC</span>
                  </div>
                  {cloudProviders.filter((p) => p.models.length > 0).length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowModelPicker(false);
                        onNavigate('models');
                      }}
                      className="w-full rounded-lg border border-dashed border-[#3d3420] bg-[#140f06]/40 px-2.5 py-2 text-left text-[11px] text-slate-300 hover:border-amber-400/60 hover:text-amber-200"
                    >
                      Add OpenRouter, Claude, OpenAI or a custom API in Models → Cloud APIs.
                    </button>
                  ) : (
                    cloudProviders.flatMap((p) =>
                      p.models.map((m) => {
                        const id = `cloud:${p.id}:${m}`;
                        const selected = activeModel === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            data-testid="cloud-model-option"
                            onClick={() => {
                              onSelectModel(id);
                              setShowModelPicker(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              selected
                                ? 'border-amber-400/75 bg-amber-500/15 text-white'
                                : 'border-[#2a2416] bg-[#120e06]/60 text-slate-200 hover:border-amber-400/45'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate font-mono-tabular text-[11px] font-semibold">{m}</div>
                              <div className="truncate text-[10px] text-amber-300/90">
                                {p.name}
                                {p.hasKey ? '' : ' · no API key'}
                              </div>
                            </div>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-amber-300" />}
                          </button>
                        );
                      }),
                    )
                  )}

                  {otherExternalModels.length > 0 && (
                    <>
                      <div className="pt-1.5 text-[9.5px] font-semibold tracking-wider text-slate-400">
                        NOT RUNNABLE AS CHAT (non-GGUF files) ({otherExternalModels.length})
                      </div>
                      {otherExternalModels.map((ext) => {
                        const selected = activeModel === ext.id;
                        return (
                          <button
                            key={ext.id}
                            type="button"
                            disabled
                            title="llama.cpp runs GGUF language models only. This file stays in your library."
                            onClick={() => {
                              onSelectModel(ext.id);
                              setShowModelPicker(false);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              selected
                                ? 'border-sky-400/75 bg-sky-500/20 text-white'
                                : 'border-[#162d52] bg-[#09152a]/70 text-slate-200 hover:border-sky-400/40'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="truncate text-[11.5px] font-semibold">{ext.name}</div>
                              <div className="truncate text-[10px] text-sky-300/85">
                                {ext.provider} · {ext.modelType} · {ext.sizeLabel}
                              </div>
                            </div>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                          </button>
                        );
                      })}
                    </>
                  )}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                setShowTemplates((v) => !v);
                setShowAttachDrawer(false);
                setShowModelPicker(false);
                setShowPersonaDrawer(false);
              }}
              aria-label="Prompt templates"
              title="Prompt templates"
              className={`rounded-lg p-1.5 transition-colors ${
                showTemplates
                  ? 'text-sky-300 hover:bg-[#0e1f3c]/60'
                  : 'text-slate-300 hover:bg-[#0e1f3c]/60 hover:text-sky-300'
              }`}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowPersonaDrawer((v) => !v);
                setShowAttachDrawer(false);
                setShowTemplates(false);
                setShowModelPicker(false);
              }}
              aria-label="Persona and MCP modes"
              title="Persona modes & MCP connections"
              className={`rounded-lg p-1.5 transition-colors ${
                showPersonaDrawer
                  ? 'text-sky-300 hover:bg-[#0e1f3c]/60'
                  : 'text-slate-300 hover:bg-[#0e1f3c]/60 hover:text-sky-300'
              }`}
            >
              <Bot className="h-4 w-4" />
            </button>
          </div>

          {isThinking ? (
            <button
              type="button"
              onClick={onStopGeneration}
              aria-label="Stop generation"
              title="Stop generation"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-500/85 text-white shadow-[0_0_16px_rgba(244,63,94,0.55)] transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-rose-300"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={sessionLocked || !draft.trim()}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[#22d3ee] to-[#0284c7] text-[#031226] shadow-[0_0_18px_rgba(34,211,238,0.55)] transition-transform hover:scale-105 disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none focus-visible:outline-2 focus-visible:outline-sky-300"
            >
              <Send className="h-4 w-4" />
            </button>
          )}
        </form>

        {/* Bottom Footer Topic Links */}
        <div className="mt-2 flex items-center justify-center gap-3 text-[10px] font-medium tracking-[0.2em] text-slate-300">
          {(['IDEAS', 'DISCOVERY', 'REAL-WORLD IMPACT'] as const).map((topic, idx) => (
            <React.Fragment key={topic}>
              {idx > 0 && <span aria-hidden="true">·</span>}
              <button
                type="button"
                disabled={isThinking || sessionLocked}
                onClick={() => onSendMessage(FOOTER_QUICK_TOPICS[topic])}
                className="transition-colors hover:text-sky-300 disabled:opacity-50"
              >
                {topic}
              </button>
            </React.Fragment>
          ))}
        </div>
      </div>
    </main>
  );
};
