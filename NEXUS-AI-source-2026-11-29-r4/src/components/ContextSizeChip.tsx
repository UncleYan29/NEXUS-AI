import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Layers } from 'lucide-react';

const PRESETS: Array<{ value: number; hint: string }> = [
  { value: 4096, hint: 'Fastest, least memory' },
  { value: 8192, hint: 'Short chats' },
  { value: 16384, hint: 'Default' },
  { value: 32768, hint: 'Long chats, several MCP servers' },
  { value: 65536, hint: 'Long documents, many tools' },
  { value: 131072, hint: 'Very large; needs lots of VRAM/RAM' },
];

export function formatCtx(n: number): string {
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}K` : n.toLocaleString();
}

interface Props {
  /** Configured context size (what the next load will use). */
  value: number;
  /** Context the running engine actually allocated, if loaded. */
  loadedContext?: number | null;
  engineRunning: boolean;
  onChange: (contextSize: number) => Promise<void> | void;
}

/** Composer chip: pick the model context window. The engine reloads with it on the next message. */
export const ContextSizeChip: React.FC<Props> = ({ value, loadedContext, engineRunning, onChange }) => {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(String(value));
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => setCustom(String(value)), [value]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const apply = async (n: number) => {
    const clean = Math.round(Math.min(Math.max(n, 512), 262144));
    if (!Number.isFinite(clean)) return;
    setBusy(true);
    try {
      await onChange(clean);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const pending = engineRunning && loadedContext != null && loadedContext !== value;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="context-size-chip"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Context window: how much conversation, tools and documents the model can see at once"
        className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium text-slate-200 transition-colors hover:bg-[#0e1f3c]/70"
      >
        <Layers className="h-3.5 w-3.5 text-sky-300" />
        <span className="font-mono-tabular">{formatCtx(value)}</span>
        {pending && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Applies on the next message" />}
        <ChevronDown className="h-3 w-3 opacity-70" />
      </button>

      {open && (
        <div
          role="menu"
          className="animate-nexus-msg-in absolute bottom-10 left-0 z-50 w-[310px] rounded-xl border border-[#22477d]/90 bg-[#050d1e]/[0.98] p-2 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
        >
          <div className="px-2 pb-1.5 pt-1 text-[11px] text-slate-400">
            Context size (tokens)
            {engineRunning && loadedContext ? (
              <span className="text-slate-500"> · loaded: {formatCtx(loadedContext)}</span>
            ) : null}
          </div>
          {PRESETS.map((p) => {
            const active = value === p.value;
            return (
              <button
                key={p.value}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                disabled={busy}
                onClick={() => void apply(p.value)}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] ${
                  active ? 'bg-sky-500/12 text-white' : 'text-slate-200 hover:bg-[#0e1f3c]/80'
                }`}
              >
                <span className="w-12 font-mono-tabular font-semibold">{formatCtx(p.value)}</span>
                <span className="flex-1 text-[11px] text-slate-400">{p.hint}</span>
                {active && <Check className="h-3.5 w-3.5 text-sky-300" />}
              </button>
            );
          })}
          <form
            className="mt-1.5 flex items-center gap-1.5 border-t border-[#1b3863]/70 px-2 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              void apply(Number(custom));
            }}
          >
            <input
              type="number"
              min={512}
              max={262144}
              step={1024}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              aria-label="Custom context size"
              className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2 py-1 font-mono-tabular text-[12px] text-white"
            />
            <button
              type="submit"
              disabled={busy}
              className="shrink-0 rounded-md bg-sky-500/25 px-2.5 py-1 text-[11px] font-semibold text-sky-100 hover:bg-sky-500/40"
            >
              Set
            </button>
          </form>
          <p className="px-2 pb-1 pt-2 text-[10.5px] leading-snug text-slate-500">
            {engineRunning
              ? 'The model reloads with the new size on your next message. '
              : ''}
            More context uses more VRAM; if it does not fit, the engine offloads layers to the CPU and gets slower.
          </p>
        </div>
      )}
    </div>
  );
};
