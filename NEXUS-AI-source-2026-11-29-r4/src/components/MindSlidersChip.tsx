import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Brain, Loader2, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import {
  desktopMindCreate,
  desktopMindList,
  desktopMindReload,
  desktopMindRemove,
  desktopMindSetScale,
  desktopOnMindProgress,
  isDesktopRuntime,
} from '@desktop-bridge';
import type { MindSliderProgress, MindSlidersState } from '../types/nexus';

const PRESETS: Array<{ name: string; positive: string; negative: string }> = [
  { name: 'Warmth', positive: 'warm, kind, emotional and caring', negative: 'cold, detached, clinical and impersonal' },
  { name: 'Brevity', positive: 'extremely concise, short and to the point', negative: 'very detailed, long and elaborate' },
  { name: 'Imagination', positive: 'wildly creative, imaginative and poetic', negative: 'strictly literal, precise and factual' },
  { name: 'Mood', positive: 'optimistic, cheerful and hopeful', negative: 'pessimistic, gloomy and cynical' },
  { name: 'Tone', positive: 'casual, playful and full of slang', negative: 'formal, polite and professional' },
];

interface Props {
  engineRunning: boolean;
  onEngineReloaded?: () => void;
}

/**
 * Mind Sliders: steer the loaded model from the inside with control vectors computed on the
 * user's own GPU from two style descriptions.
 */
export const MindSlidersChip: React.FC<Props> = ({ engineRunning, onEngineReloaded }) => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<MindSlidersState | null>(null);
  const [applied, setApplied] = useState<Record<string, number>>({});
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', positive: '', negative: '' });
  const [progress, setProgress] = useState<MindSliderProgress | null>(null);
  const [busy, setBusy] = useState<'create' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async (markApplied = false) => {
    const st = await desktopMindList().catch(() => null);
    setState(st);
    if (st && markApplied) setApplied(Object.fromEntries(st.sliders.map((s) => [s.id, s.scale])));
  }, []);

  useEffect(() => {
    void refresh(true);
  }, [refresh, engineRunning]);
  useEffect(() => desktopOnMindProgress(setProgress), []);
  useEffect(() => {
    if (!open) return;
    void refresh(false);
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !busy) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open, busy, refresh]);

  if (!isDesktopRuntime()) return null;
  const sliders = state?.sliders ?? [];
  const activeCount = sliders.filter((s) => s.scale !== 0).length;
  const pending = sliders.some((s) => (applied[s.id] ?? 0) !== s.scale);

  const setScale = (id: string, scale: number) => {
    setState((st) => (st ? { ...st, sliders: st.sliders.map((s) => (s.id === id ? { ...s, scale } : s)) } : st));
    void desktopMindSetScale(id, scale);
  };

  const apply = async () => {
    setBusy('apply');
    setError(null);
    try {
      await desktopMindReload();
      await refresh(true);
      onEngineReloaded?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    setBusy('create');
    setError(null);
    setProgress({ stage: 'formatting' });
    try {
      await desktopMindCreate(form);
      setForm({ name: '', positive: '', negative: '' });
      setCreating(false);
      await refresh(true);
      onEngineReloaded?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err));
      await refresh(false);
      onEngineReloaded?.();
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const remove = async (id: string) => {
    await desktopMindRemove(id);
    await refresh(false);
  };

  const pct = progress?.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : null;
  const stageText =
    progress?.stage === 'formatting'
      ? 'Writing contrast prompts with the model’s own template…'
      : progress?.stage === 'computing'
        ? `Reading the model’s mind on your GPU… ${progress.done ?? 0}/${progress.total ?? '?'}`
        : progress?.stage === 'reloading'
          ? 'Reloading the model with the new slider…'
          : '';

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="mind-sliders-chip"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Mind Sliders: steer how the model thinks, from the inside"
        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition-colors ${
          activeCount ? 'bg-fuchsia-500/15 text-fuchsia-200 hover:bg-fuchsia-500/25' : 'text-slate-200 hover:bg-[#0e1f3c]/70'
        }`}
      >
        <Brain className="h-3.5 w-3.5" />
        <span>Mind{activeCount ? ` · ${activeCount}` : ''}</span>
        {pending && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Mind Sliders"
          className="animate-nexus-msg-in absolute bottom-10 left-0 z-50 w-[400px] rounded-xl border border-[#3b2a6b]/90 bg-[#070a1c]/[0.98] p-3 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-white">
                <Brain className="h-3.5 w-3.5 text-fuchsia-300" /> Mind Sliders
              </div>
              <div className="mt-0.5 text-[10.5px] leading-snug text-slate-400">
                Steer the model from the inside (control vectors computed on your GPU).
                {state?.modelName ? ` Model: ${state.modelName}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => !busy && setOpen(false)}
              aria-label="Close Mind Sliders"
              className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          {!state?.supported ? (
            <p className="mt-3 rounded-lg bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
              The control-vector generator is missing from this NEXUS installation. Reinstall NEXUS AI.
            </p>
          ) : !state.modelPath ? (
            <p className="mt-3 rounded-lg bg-sky-500/10 px-2.5 py-2 text-[11px] text-sky-200">
              Load a model first. Sliders are computed for the model that is running.
            </p>
          ) : (
            <>
              <div className="mt-3 space-y-2.5" data-testid="mind-slider-list">
                {sliders.length === 0 && !creating && (
                  <p className="text-[11px] text-slate-400">No sliders for this model yet. Create one below.</p>
                )}
                {sliders.map((s) => (
                  <div key={s.id} className="rounded-lg border border-white/5 bg-white/[0.02] px-2.5 py-2">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-semibold text-slate-100">{s.name}</span>
                      <span className="flex items-center gap-1.5">
                        <span className={`font-mono-tabular text-[11px] ${s.scale === 0 ? 'text-slate-500' : 'text-fuchsia-200'}`}>
                          {s.scale > 0 ? '+' : ''}
                          {s.scale.toFixed(1)}
                        </span>
                        <button
                          type="button"
                          onClick={() => void remove(s.id)}
                          disabled={Boolean(busy)}
                          aria-label={`Delete slider ${s.name}`}
                          className="rounded p-0.5 text-slate-500 hover:text-rose-300"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-2}
                      max={2}
                      step={0.1}
                      value={s.scale}
                      disabled={Boolean(busy)}
                      onChange={(e) => setScale(s.id, Number(e.target.value))}
                      onDoubleClick={() => setScale(s.id, 0)}
                      aria-label={`${s.name} strength`}
                      className="mt-1 w-full accent-fuchsia-400"
                    />
                    <div className="flex justify-between gap-3 text-[9.5px] text-slate-400">
                      <span className="truncate" title={s.negative}>← {s.negative}</span>
                      <span className="truncate text-right" title={s.positive}>{s.positive} →</span>
                    </div>
                  </div>
                ))}
              </div>

              {pending && (
                <button
                  type="button"
                  data-testid="mind-apply"
                  onClick={() => void apply()}
                  disabled={Boolean(busy)}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-fuchsia-500/25 py-1.5 text-[11.5px] font-semibold text-fuchsia-100 hover:bg-fuchsia-500/40"
                >
                  {busy === 'apply' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  Apply (reloads the model)
                </button>
              )}

              {creating ? (
                <div className="mt-3 space-y-1.5 border-t border-white/5 pt-2.5">
                  <div className="flex flex-wrap gap-1">
                    {PRESETS.map((p) => (
                      <button
                        key={p.name}
                        type="button"
                        onClick={() => setForm(p)}
                        disabled={Boolean(busy)}
                        className="rounded-full border border-white/10 px-2 py-0.5 text-[10px] text-slate-300 hover:border-fuchsia-400/60 hover:text-white"
                      >
                        {p.name}
                      </button>
                    ))}
                  </div>
                  <input
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Slider name (e.g. Warmth)"
                    aria-label="Slider name"
                    disabled={Boolean(busy)}
                    className="w-full rounded border border-[#2b2459] bg-[#05071a] px-2 py-1 text-[11.5px] text-white outline-none focus:border-fuchsia-400"
                  />
                  <input
                    value={form.positive}
                    onChange={(e) => setForm({ ...form, positive: e.target.value })}
                    placeholder="Right side → style (e.g. warm, poetic, emotional)"
                    aria-label="Right side style"
                    disabled={Boolean(busy)}
                    className="w-full rounded border border-[#2b2459] bg-[#05071a] px-2 py-1 text-[11.5px] text-white outline-none focus:border-fuchsia-400"
                  />
                  <input
                    value={form.negative}
                    onChange={(e) => setForm({ ...form, negative: e.target.value })}
                    placeholder="← Left side style (e.g. cold, technical, detached)"
                    aria-label="Left side style"
                    disabled={Boolean(busy)}
                    className="w-full rounded border border-[#2b2459] bg-[#05071a] px-2 py-1 text-[11.5px] text-white outline-none focus:border-fuchsia-400"
                  />
                  {busy === 'create' && (
                    <div className="space-y-1">
                      <div className="h-1 overflow-hidden rounded-full bg-white/5">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-fuchsia-500 to-sky-400 transition-all"
                          style={{ width: `${pct ?? (progress?.stage === 'reloading' ? 100 : 8)}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-slate-400">{stageText}</div>
                    </div>
                  )}
                  <div className="flex justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={() => setCreating(false)}
                      disabled={Boolean(busy)}
                      className="rounded-md px-2.5 py-1 text-[11px] text-slate-300 hover:bg-white/5"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="mind-create"
                      onClick={() => void create()}
                      disabled={Boolean(busy) || !form.name.trim() || !form.positive.trim() || !form.negative.trim()}
                      className="inline-flex items-center gap-1 rounded-md bg-fuchsia-500/30 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-fuchsia-500/45 disabled:opacity-40"
                    >
                      {busy === 'create' && <Loader2 className="h-3 w-3 animate-spin" />}
                      Create slider
                    </button>
                  </div>
                  <p className="text-[9.5px] leading-snug text-slate-500">
                    Takes a few minutes: the model is briefly unloaded while NEXUS measures the difference between the
                    two styles inside it (on the CPU), then reloads.
                  </p>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setCreating(true)}
                  disabled={Boolean(busy)}
                  className="mt-2.5 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-fuchsia-200 hover:bg-fuchsia-500/10"
                >
                  <Plus className="h-3.5 w-3.5" /> New slider
                </button>
              )}
            </>
          )}
          {error && <p className="mt-2 text-[11px] text-rose-300">{error}</p>}
        </div>
      )}
    </div>
  );
};
