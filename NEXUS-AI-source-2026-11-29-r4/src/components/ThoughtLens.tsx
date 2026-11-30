import React, { useMemo, useState } from 'react';
import { GitBranch, Sparkles } from 'lucide-react';
import type { LensToken, MessagePath } from '../types/nexus';

/**
 * Thought Lens: shows how sure the local model was about every piece of its reply, what else it
 * almost said, and lets the user fork the reply from any word ("what if it had said X here?").
 * Only possible because the model runs locally and exposes its token probabilities.
 */

function tone(p: number): { cls: string; label: string } {
  if (p >= 0.8) return { cls: 'text-slate-100', label: 'sure' };
  if (p >= 0.5) return { cls: 'text-sky-200 decoration-sky-400/60 underline decoration-dotted underline-offset-4', label: 'fairly sure' };
  if (p >= 0.25) return { cls: 'text-amber-200 bg-amber-500/10 decoration-amber-400/80 underline decoration-wavy underline-offset-4', label: 'unsure' };
  return { cls: 'text-rose-200 bg-rose-500/15 decoration-rose-400 underline decoration-wavy underline-offset-4', label: 'guessing' };
}

const pct = (p: number) => `${p >= 0.995 ? 99 : Math.max(1, Math.round(p * 100))}%`;
const show = (t: string) => (t.trim() ? t : t.replace(/\n/g, '↵').replace(/ /g, '␣') || '∅');

export interface ThoughtLensProps {
  lens: LensToken[];
  paths?: MessagePath[];
  activePath?: number;
  busy: boolean;
  onFork: (pieceIndex: number, altIndex: number) => void;
  onSelectPath: (index: number) => void;
}

export const ThoughtLens: React.FC<ThoughtLensProps> = ({ lens, paths, activePath = 0, busy, onFork, onSelectPath }) => {
  const [selected, setSelected] = useState<number | null>(null);

  const stats = useMemo(() => {
    if (lens.length === 0) return { avg: 0, unsure: 0, crossroads: 0 };
    const avg = lens.reduce((a, l) => a + l.p, 0) / lens.length;
    const unsure = lens.filter((l) => l.p < 0.5).length;
    // A crossroads: the runner-up was almost as likely as the chosen word.
    const crossroads = lens.filter((l) => l.alts[0] && l.alts[0].p >= l.p * 0.6 && l.t.trim()).length;
    return { avg, unsure, crossroads };
  }, [lens]);

  const sel = selected !== null ? lens[selected] : null;

  return (
    <div data-testid="thought-lens" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-violet-400/30 bg-violet-950/25 px-2.5 py-1.5 font-mono-tabular text-[10px] tracking-wide text-violet-200">
        <span className="inline-flex items-center gap-1 font-semibold">
          <Sparkles className="h-3 w-3" /> THOUGHT LENS
        </span>
        <span>confidence {pct(stats.avg)}</span>
        <span>{stats.unsure} unsure words</span>
        <span>{stats.crossroads} crossroads</span>
        <span className="text-slate-400">click a word to see what else it almost said</span>
      </div>

      {paths && paths.length > 1 && (
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Reply paths">
          {paths.map((p, i) => (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={i === activePath}
              disabled={busy}
              onClick={() => {
                setSelected(null);
                onSelectPath(i);
              }}
              className={`inline-flex max-w-[260px] items-center gap-1 truncate rounded-md border px-2 py-0.5 text-[10.5px] ${
                i === activePath
                  ? 'border-violet-400 bg-violet-500/25 text-white'
                  : 'border-[#1b3863] bg-[#050d1e]/70 text-slate-300 hover:border-violet-400/60'
              }`}
              title={p.label}
            >
              <GitBranch className="h-3 w-3 shrink-0" />
              <span className="truncate">{p.label}</span>
            </button>
          ))}
        </div>
      )}

      <div className="whitespace-pre-wrap text-[13.5px] leading-[1.75]">
        {lens.map((l, i) => {
          const t = tone(l.p);
          return (
            <span
              key={i}
              role="button"
              tabIndex={0}
              onClick={() => setSelected(i === selected ? null : i)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') setSelected(i === selected ? null : i);
              }}
              title={`${pct(l.p)} ${t.label}`}
              className={`cursor-pointer rounded-sm transition-colors hover:bg-violet-500/25 ${t.cls} ${
                i === selected ? 'outline outline-1 outline-violet-300 bg-violet-500/30' : ''
              }`}
            >
              {l.t}
            </span>
          );
        })}
      </div>

      {sel && selected !== null && (
        <div className="animate-nexus-msg-in rounded-lg border border-violet-400/40 bg-[#0a0820]/90 p-2.5" data-testid="lens-inspector">
          <div className="mb-1.5 text-[11px] text-slate-300">
            At this point the model chose{' '}
            <code className="rounded bg-violet-500/25 px-1 text-violet-100">{show(sel.t)}</code> with{' '}
            <b className="text-white">{pct(sel.p)}</b> confidence.
            {sel.alts.length > 0 ? ' It also considered:' : ' It had no real alternative.'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {sel.alts.map((a, ai) => (
              <button
                key={ai}
                type="button"
                disabled={busy}
                onClick={() => {
                  setSelected(null);
                  onFork(selected, ai);
                }}
                className="group inline-flex items-center gap-1.5 rounded-md border border-violet-400/50 bg-violet-500/10 px-2 py-1 text-[11px] text-violet-100 hover:bg-violet-500/30 disabled:opacity-50"
                title="Rewrite the rest of the reply as if the model had picked this"
              >
                <code>{show(a.t)}</code>
                <span className="font-mono-tabular text-[10px] text-violet-300">{pct(a.p)}</span>
                <GitBranch className="h-3 w-3 opacity-70 group-hover:opacity-100" />
                <span className="text-[10px] text-violet-300">fork</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
