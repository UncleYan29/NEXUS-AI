import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Moon, MoonStar, Sparkles, X } from 'lucide-react';
import { desktopDreamComplete, desktopLlamaStopGeneration, isDesktopRuntime } from '@desktop-bridge';
import type { NexusThread } from '../types/nexus';
import {
  buildDreamMessages,
  dreamableThreads,
  dreamSourceHash,
  loadDreams,
  loadDreamSettings,
  parseDreamReply,
  saveDreams,
  saveDreamSettings,
  type DreamRecord,
  type DreamSettings,
} from '../utils/dreamMode';
import { modelPulse } from '../utils/modelPulse';

interface DreamParams {
  threads: NexusThread[];
  engineRunning: boolean;
  /** a user chat is generating: never dream over it */
  busy: boolean;
}

/**
 * Idle detection + dreaming. Dreams only when: enabled, the engine is already loaded (it never
 * loads a model by itself), nothing else is generating, the user has been away for the chosen
 * time, and the conversations changed since the last dream. Any user activity stops a dream.
 */
export function useDreamMode({ threads, engineRunning, busy }: DreamParams) {
  const [dreams, setDreams] = useState<DreamRecord[]>(loadDreams);
  const [settings, setSettingsState] = useState<DreamSettings>(loadDreamSettings);
  const [dreaming, setDreaming] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);
  const lastActive = useRef(Date.now());
  const current = useRef<string | null>(null);
  const manualRef = useRef(false);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  const setSettings = (s: DreamSettings) => {
    setSettingsState(s);
    saveDreamSettings(s);
  };

  const stop = useCallback(() => {
    const id = current.current;
    if (id) {
      current.current = null;
      void desktopLlamaStopGeneration(id).catch(() => undefined);
    }
  }, []);

  const dream = useCallback(
    async (manual = false) => {
      if (current.current || !isDesktopRuntime()) return;
      const list = threadsRef.current;
      if (dreamableThreads(list).length < 2) {
        if (manual) setLastError('Have at least two conversations first: dreams connect them.');
        return;
      }
      const hash = dreamSourceHash(list);
      if (!manual && loadDreams()[0]?.sourceHash === hash) return;
      const id = `dream-${Date.now()}`;
      current.current = id;
      manualRef.current = manual;
      setDreaming(true);
      setLastError(null);
      modelPulse.start();
      try {
        const reply = await desktopDreamComplete(id, buildDreamMessages(list), () => modelPulse.token('reasoning'));
        if (current.current !== id) return; // interrupted by the user
        const insights = parseDreamReply(reply, list);
        if (insights.length === 0) {
          if (manual) setLastError('The model did not find clear connections this time.');
          return;
        }
        const rec: DreamRecord = { id, createdAt: new Date().toISOString(), sourceHash: hash, insights, seen: false };
        const next = [rec, ...loadDreams()];
        saveDreams(next);
        setDreams(next);
      } catch (err: unknown) {
        if (current.current === id && manual) setLastError(err instanceof Error ? err.message : String(err));
      } finally {
        if (current.current === id) current.current = null;
        setDreaming(false);
        modelPulse.end();
      }
    },
    [],
  );

  // Activity tracking: any input marks the user present and wakes NEXUS from a dream.
  useEffect(() => {
    const onActive = () => {
      lastActive.current = Date.now();
      if (current.current && !manualRef.current) stop();
    };
    const evs: Array<keyof WindowEventMap> = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, onActive, { passive: true }));
    return () => evs.forEach((e) => window.removeEventListener(e, onActive));
  }, [stop]);

  useEffect(() => {
    if (!settings.enabled) return;
    const t = window.setInterval(() => {
      const idleMs = Date.now() - lastActive.current;
      if (idleMs >= settings.idleMinutes * 60_000 && engineRunning && !busy && !current.current) void dream(false);
    }, 20_000);
    return () => window.clearInterval(t);
  }, [settings, engineRunning, busy, dream]);

  const markSeen = () => {
    const next = loadDreams().map((d) => ({ ...d, seen: true }));
    saveDreams(next);
    setDreams(next);
  };

  return {
    dreams,
    unseen: dreams.filter((d) => !d.seen),
    settings,
    setSettings,
    dreaming,
    lastError,
    dreamNow: () => void dream(true),
    stop,
    markSeen,
  };
}

interface DreamCardProps {
  state: ReturnType<typeof useDreamMode>;
  threads: NexusThread[];
  open: boolean;
  onClose: () => void;
  onOpenThread: (id: string) => void;
  onExplore: (text: string) => void;
}

/** "While you were away…" card, shown under the conversation header. */
export const DreamCard: React.FC<DreamCardProps> = ({ state, threads, open, onClose, onOpenThread, onExplore }) => {
  const latest = state.unseen[0] ?? (open ? state.dreams[0] : undefined);
  if (!open && !latest) return null;
  if (!isDesktopRuntime()) return null;
  const title = (id: string) => threads.find((t) => t.id === id)?.title;

  return (
    <div
      data-testid="dream-card"
      className="animate-nexus-msg-in relative mb-3 overflow-hidden rounded-xl border border-violet-400/30 bg-gradient-to-br from-[#120a2e]/90 via-[#0a0c24]/85 to-[#050a1c]/85 px-4 py-3 shadow-[0_0_28px_rgba(139,92,246,0.18)] backdrop-blur-md"
    >
      <div className="pointer-events-none absolute -right-8 -top-10 h-32 w-32 rounded-full bg-violet-500/20 blur-2xl" />
      <div className="relative flex items-start justify-between gap-3">
        <div className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.18em] text-violet-200">
          <MoonStar className="h-3.5 w-3.5" />
          {latest ? (latest.seen ? 'LAST DREAM' : 'WHILE YOU WERE AWAY, NEXUS DREAMT') : 'DREAM MODE'}
        </div>
        <button
          type="button"
          onClick={() => {
            state.markSeen();
            onClose();
          }}
          aria-label="Close dreams"
          className="rounded p-1 text-slate-400 hover:bg-white/5 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {latest ? (
        <div className="relative mt-2 grid gap-2 md:grid-cols-3">
          {latest.insights.map((ins, i) => (
            <div key={i} className="rounded-lg border border-white/5 bg-white/[0.03] p-2.5">
              <div className="text-[12px] font-semibold text-white">{ins.title}</div>
              <p className="mt-1 text-[11.5px] leading-snug text-slate-300">{ins.text}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {ins.threadIds.map((id) =>
                  title(id) ? (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onOpenThread(id)}
                      className="max-w-[160px] truncate rounded-full bg-violet-500/15 px-2 py-0.5 text-[10px] text-violet-200 hover:bg-violet-500/30"
                    >
                      {title(id)}
                    </button>
                  ) : null,
                )}
                <button
                  type="button"
                  onClick={() => {
                    state.markSeen();
                    onExplore(`${ins.title}: ${ins.text}`);
                  }}
                  className="ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] text-sky-200 hover:bg-sky-500/15"
                >
                  <Sparkles className="h-3 w-3" /> Explore
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="relative mt-2 text-[11.5px] text-slate-300">
          When you step away, NEXUS re-reads your recent conversations on this computer and finds connections between them.
        </p>
      )}

      {open && (
        <div className="relative mt-2.5 flex flex-wrap items-center gap-3 border-t border-white/5 pt-2 text-[11px] text-slate-300">
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={state.settings.enabled}
              onChange={(e) => state.setSettings({ ...state.settings, enabled: e.target.checked })}
              className="accent-violet-400"
            />
            Dream when idle
          </label>
          <label className="inline-flex items-center gap-1.5">
            after
            <select
              value={state.settings.idleMinutes}
              onChange={(e) => state.setSettings({ ...state.settings, idleMinutes: Number(e.target.value) })}
              className="rounded border border-white/10 bg-[#070a1c] px-1 py-0.5 text-[11px]"
            >
              {[5, 10, 20, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            data-testid="dream-now"
            onClick={state.dreamNow}
            disabled={state.dreaming}
            className="ml-auto inline-flex items-center gap-1 rounded-md bg-violet-500/25 px-2.5 py-1 font-semibold text-violet-100 hover:bg-violet-500/40 disabled:opacity-50"
          >
            <Moon className="h-3 w-3" /> {state.dreaming ? 'Dreaming…' : 'Dream now'}
          </button>
          {state.lastError && <span className="w-full text-[10.5px] text-rose-300">{state.lastError}</span>}
          <span className="w-full text-[10px] text-slate-500">
            Uses the model that is already loaded; never starts one by itself. Moving the mouse stops a dream. Nothing leaves this computer.
          </span>
        </div>
      )}
    </div>
  );
};
