import React from 'react';
import {
  ActiveModelDescriptor,
  LiveActivityState,
  LlamaRuntimeConfig,
  LlamaServerStatus,
  NexusAppearanceSettings,
  NexusCapabilities,
  NexusNavSection,
} from '../types/nexus';
import { deriveActivitySteps } from '../utils/nexusLogic';
import { LiveActivityWaveform } from './LiveActivityWaveform';
import { NexusPrismLogo } from './NexusAssets';
import { ImageSlotButton, useImageSlot } from './ImageSlots';

interface StatusRightPanelProps {
  isThinking: boolean;
  hasError: boolean;
  liveActivity: LiveActivityState;
  llamaConfig: LlamaRuntimeConfig;
  activeModelDescriptor: ActiveModelDescriptor;
  llamaStatus: LlamaServerStatus | null;
  capabilities: NexusCapabilities;
  appearance: NexusAppearanceSettings;
  planetEdgeUrl: string | null;
  onUpdateCapabilities: (next: NexusCapabilities) => void;
  onNavigate: (section: NexusNavSection) => void;
}

export const StatusRightPanel: React.FC<StatusRightPanelProps> = ({
  isThinking,
  hasError,
  liveActivity,
  llamaConfig,
  activeModelDescriptor,
  llamaStatus,
  appearance,
  planetEdgeUrl,
  onNavigate,
}) => {
  const activitySteps = deriveActivitySteps(liveActivity, llamaStatus);
  const customPromo = useImageSlot('widget:promo');

  // Every bar is a real engine value: the temperature setting, context actually used by the
  // last request, layers llama.cpp really put on the GPU, and the measured generation speed.
  const ctxSize = llamaStatus?.contextSize || llamaConfig.contextSize;
  const ctxPct =
    liveActivity.totalTokens && ctxSize ? Math.min(100, Math.round((liveActivity.totalTokens / ctxSize) * 100)) : 0;
  const offloadPct =
    llamaStatus?.gpuLayersOffloaded != null && llamaStatus.gpuLayersTotal
      ? Math.round((llamaStatus.gpuLayersOffloaded / llamaStatus.gpuLayersTotal) * 100)
      : llamaStatus?.runtime?.variant === 'cpu'
        ? 0
        : null;
  const tps = liveActivity.tokensPerSecond || 0;
  const capabilityRows: { label: string; value: number; text: string; title: string }[] = [
    {
      label: 'CREATIVITY',
      value: Math.round((Math.min(llamaConfig.temperature, 1.5) / 1.5) * 100),
      text: llamaConfig.temperature.toFixed(2),
      title: 'Sampling temperature used for replies',
    },
    {
      label: 'CONTEXT',
      value: ctxPct,
      text: `${ctxPct}%`,
      title: liveActivity.totalTokens
        ? `${liveActivity.totalTokens} of ${ctxSize} tokens used by the last request`
        : `Context window: ${ctxSize} tokens`,
    },
    {
      label: 'GPU LOAD',
      value: offloadPct ?? 0,
      text: offloadPct === null ? (llamaStatus?.running ? 'AUTO' : '—') : `${offloadPct}%`,
      title:
        llamaStatus?.gpuLayersOffloaded != null
          ? `${llamaStatus.gpuLayersOffloaded} of ${llamaStatus.gpuLayersTotal} layers on the GPU`
          : 'Layers on the GPU (reported by the engine once a model loads)',
    },
    {
      label: 'SPEED',
      value: Math.min(100, Math.round(tps)),
      text: tps ? `${Math.round(tps)}t/s` : '—',
      title: 'Measured generation speed of the last reply (tokens per second)',
    },
  ];

  const isLocalLlama = activeModelDescriptor.provider === 'llamacpp';
  const llamaReady = Boolean(llamaStatus?.running);
  const engineLoading = llamaStatus?.phase === 'loading' || llamaStatus?.phase === 'starting';
  const engineMissing = llamaStatus ? !llamaStatus.binaryFound : false;
  const backendLabel = (() => {
    const v = llamaStatus?.runtime?.variant;
    const gpu = llamaStatus?.gpuName;
    if (engineMissing) return 'ENGINE NOT INSTALLED';
    if (!llamaReady) return engineLoading ? 'LOADING MODEL…' : 'NO MODEL LOADED';
    if (v === 'cuda') return `CUDA · ${gpu || 'NVIDIA GPU'}`;
    if (v === 'vulkan') return `VULKAN · ${gpu || 'GPU'}`;
    if (v === 'cpu') return 'CPU ENGINE';
    return llamaStatus?.cudaAvailable && gpu ? `LLAMA.CPP · ${gpu}` : 'LLAMA.CPP · LOCAL';
  })();

  return (
    <aside
      aria-label="AI Status and Telemetry"
      className="nexus-panel flex w-[274px] shrink-0 flex-col gap-3 border-l border-[#162d54]/70 p-3"
    >
      {/* Card 1: AI STATUS */}
      <section className="nexus-card rounded-xl border border-[#1a3763]/75 p-3.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-[0.14em] text-slate-200">
            AI STATUS
          </span>
          <span className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wider text-emerald-400">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                hasError
                  ? 'bg-rose-400'
                  : isThinking
                    ? 'animate-ping bg-sky-400'
                    : !llamaReady
                      ? 'bg-amber-400'
                      : 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
              }`}
            />
            <span
              className={
                hasError
                  ? 'text-rose-400'
                  : isThinking
                    ? 'text-sky-300'
                    : !llamaReady
                      ? 'text-amber-300'
                      : 'text-emerald-400'
              }
            >
              {hasError
                ? 'ATTN'
                : isThinking
                  ? 'ACTIVE'
                  : engineLoading
                    ? 'LOADING'
                    : llamaReady
                      ? 'ONLINE'
                      : 'OFFLINE'}
            </span>
          </span>
        </div>

        <div className="flex items-center gap-3.5">
          {/* Dual-Arc Animated Orbital Ring Emblem matching reference */}
          <div className="nx-emblem-beat relative flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#040d20]/85 shadow-[0_0_24px_rgba(14,165,233,0.34)]">
            {/* Pulse wave */}
            <span aria-hidden="true" className="nexus-ring-pulse absolute inset-0 rounded-full border border-sky-400/50" />
            {/* Outer sweeping arc with a glowing comet head */}
            <svg
              aria-hidden="true"
              viewBox="0 0 64 64"
              data-testid="ai-status-ring"
              className={`nexus-ring-spin absolute inset-0 h-full w-full ${isThinking ? 'nexus-ring-fast' : ''}`}
            >
              <defs>
                <linearGradient id="nexusArc" x1="0" y1="0" x2="1" y2="1">
                  <stop offset="0" stopColor="#22d3ee" stopOpacity="0" />
                  <stop offset="0.6" stopColor="#22d3ee" stopOpacity="0.7" />
                  <stop offset="1" stopColor="#a5f3fc" />
                </linearGradient>
              </defs>
              <circle cx="32" cy="32" r="29" fill="none" stroke="#0e3a5c" strokeWidth="1.2" opacity="0.7" />
              <circle
                cx="32"
                cy="32"
                r="29"
                fill="none"
                stroke="url(#nexusArc)"
                strokeWidth="2.4"
                strokeDasharray="120 62"
                strokeLinecap="round"
              />
              <circle cx="61" cy="32" r="2.4" fill="#e0f7ff" style={{ filter: 'drop-shadow(0 0 4px #22d3ee)' }} />
            </svg>
            {/* Inner counter-rotating dashes */}
            <svg
              aria-hidden="true"
              viewBox="0 0 64 64"
              className={`nexus-ring-spin-reverse absolute inset-0 h-full w-full ${isThinking ? 'nexus-ring-fast' : ''}`}
            >
              <circle
                cx="32"
                cy="32"
                r="24"
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.2"
                strokeDasharray="6 9"
                strokeLinecap="round"
                opacity="0.6"
              />
            </svg>
            <div className={`${isThinking ? '' : 'animate-nexus-breathe'} relative z-10 flex items-center justify-center`}>
              <NexusPrismLogo size={26} thinking={isThinking} />
            </div>
          </div>

          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold tracking-wide text-sky-400">
              NEXUS AI
            </div>
            <div className="truncate font-mono-tabular text-[11px] text-slate-200">
              {llamaReady && llamaStatus?.activeModelName
                ? llamaStatus.activeModelName.replace(/\.gguf$/i, '')
                : isLocalLlama
                  ? 'v2.4.7 · local'
                  : activeModelDescriptor.version}
            </div>
            <div className="mt-0.5 truncate text-[9.5px] font-medium tracking-[0.12em] text-slate-300">
              {backendLabel}
            </div>
          </div>
        </div>
      </section>

      {/* Card 2: CAPABILITIES */}
      <section className="nexus-card rounded-xl border border-[#1a3763]/75 p-3.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]">
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[11px] font-semibold tracking-[0.14em] text-slate-300">
            CAPABILITIES
          </span>
          <button
            type="button"
            onClick={() => onNavigate('models')}
            className="text-[10px] font-medium text-sky-400 hover:text-sky-300"
          >
            Tune
          </button>
        </div>

        <div className="space-y-2.5">
          {capabilityRows.map((row) => (
            <div key={row.label} className="flex items-center gap-2.5" title={row.title}>
              <span className="w-[74px] shrink-0 text-[9.5px] font-medium tracking-[0.1em] text-slate-300">
                {row.label}
              </span>
              <div className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[#0d1c36]">
                <div
                  style={{ width: `${row.value}%` }}
                  className="animate-nexus-shimmer h-full rounded-full bg-gradient-to-r from-[#22d3ee] via-[#3b82f6] to-[#a855f7] shadow-[0_0_10px_rgba(56,189,248,0.55)] transition-all duration-300"
                />
              </div>
              <span className="w-9 shrink-0 text-right font-mono-tabular text-[10px] font-semibold text-sky-300">
                {row.text}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Card 3: LIVE ACTIVITY */}
      <section className="nexus-card rounded-xl border border-[#1a3763]/75 p-3.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]">
        <div className="mb-2 text-[11px] font-semibold tracking-[0.14em] text-slate-200">
          LIVE ACTIVITY
        </div>

        {/* High-density symmetric mirrored neural waveform matching reference image */}
        <LiveActivityWaveform
          isThinking={isThinking}
          animationsEnabled={appearance.animationsEnabled}
          streamTelemetry={appearance.streamTelemetry}
          level={
            liveActivity.phase === 'generating'
              ? 0.55 + Math.min(0.45, (liveActivity.tokensPerSecond || 30) / 80)
              : liveActivity.phase === 'processing-prompt' || liveActivity.phase === 'tool'
                ? 0.6
                : liveActivity.phase === 'starting-engine' || engineLoading
                  ? 0.45
                  : llamaReady
                    ? 0.5
                    : 0.08
          }
        />

        {/* Pipeline Step List */}
        <div className="space-y-1.5">
          {activitySteps.map((step) => (
            <div
              key={step.id}
              className="flex items-center justify-between text-[10px] leading-tight"
            >
              <span className="truncate font-mono-tabular tracking-wide text-slate-300">
                {step.label}
              </span>
              <span
                className={`shrink-0 font-mono-tabular font-semibold ${
                  step.statusText === '✓'
                    ? 'text-emerald-400'
                    : step.statusText === 'ERR' || step.statusText === '!'
                      ? 'text-rose-400'
                      : step.statusText === '…'
                        ? 'animate-pulse text-sky-300'
                        : 'text-slate-200'
                }`}
              >
                {step.statusText}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* Card 4: Bottom Planet Identity Card */}
      <section className="group/slot nexus-card relative mt-auto flex min-h-[124px] flex-col justify-between overflow-hidden rounded-xl border border-[#1a3763]/75 p-3.5 shadow-[0_4px_20px_rgba(0,0,0,0.3)]">
        <ImageSlotButton slot="widget:promo" label="card image" maxWidth={1000} className="absolute right-2 top-2" />
        {customPromo ? (
          <img
            src={customPromo}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-80"
          />
        ) : planetEdgeUrl ? (
          <img
            src={planetEdgeUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 h-full w-[58%] object-cover object-left opacity-90"
          />
        ) : (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-10 -right-10 h-36 w-36 rounded-full border border-sky-400/50 bg-gradient-to-tl from-sky-500/25 via-blue-700/15 to-transparent shadow-[0_0_32px_rgba(14,165,233,0.35)]"
          />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#050d1e]/85 via-[#050d1e]/60 to-transparent" />

        <div className="relative z-10 text-[10px] font-medium leading-relaxed tracking-[0.16em] text-slate-300">
          INTELLIGENCE
          <br />
          FOR A BRIGHTER
          <br />
          TOMORROW
        </div>

        <div className="relative z-10 mt-2">
          <div className="mb-2.5 h-px w-11 bg-sky-300/60" />
          <div className="flex items-start gap-1">
            <span className="text-[16px] font-bold tracking-[0.15em] text-white">
              NEXUS
            </span>
            <span className="text-[8px] font-semibold text-sky-400">AI</span>
          </div>
        </div>
      </section>
    </aside>
  );
};
