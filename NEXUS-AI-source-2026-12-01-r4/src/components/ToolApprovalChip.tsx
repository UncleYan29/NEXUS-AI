import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Hand, OctagonAlert } from 'lucide-react';
import { desktopGetApprovalMode, desktopSetApprovalMode, isDesktopRuntime } from '@desktop-bridge';

type Mode = 'restricted' | 'full';

const OPTIONS: Array<{ id: Mode; label: string; hint: string }> = [
  {
    id: 'restricted',
    label: 'Restricted',
    hint: 'Always ask before the AI runs a tool (Blender, Unreal, files, MCP) or uses the internet',
  },
  {
    id: 'full',
    label: 'Full access',
    hint: 'Runs every tool call without asking, including app control, files and the internet',
  },
];

/** Composer chip: how AI tool calls are approved. Enforced in the main process. */
export const ToolApprovalChip: React.FC = () => {
  const [mode, setMode] = useState<Mode>('restricted');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void desktopGetApprovalMode()
      .then(setMode)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!isDesktopRuntime()) return null;
  const Icon = mode === 'full' ? OctagonAlert : Hand;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="tool-approval-chip"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="How should tool calls be approved?"
        className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition-colors ${
          mode === 'full'
            ? 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
            : 'text-slate-200 hover:bg-[#0e1f3c]/70'
        }`}
      >
        <Icon className="h-3.5 w-3.5" />
        <span>{mode === 'full' ? 'Full access' : 'Restricted'}</span>
        <ChevronDown className="h-3 w-3 opacity-70" />
      </button>

      {open && (
        <div
          role="menu"
          className="animate-nexus-msg-in absolute bottom-10 left-0 z-50 w-[340px] rounded-xl border border-[#22477d]/90 bg-[#050d1e]/[0.98] p-2 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
        >
          <div className="px-2 pb-1.5 pt-1 text-[11px] text-slate-400">How should tool calls be approved?</div>
          {OPTIONS.map((o) => {
            const OIcon = o.id === 'full' ? OctagonAlert : Hand;
            const active = mode === o.id;
            return (
              <button
                key={o.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                onClick={() => {
                  setOpen(false);
                  void desktopSetApprovalMode(o.id).then(setMode);
                }}
                className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left hover:bg-[#0e1f3c]/80"
              >
                <OIcon className={`mt-0.5 h-4 w-4 shrink-0 ${o.id === 'full' ? 'text-amber-300' : 'text-slate-300'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12.5px] font-medium text-slate-100">{o.label}</span>
                  <span className="block text-[11px] leading-snug text-slate-400">{o.hint}</span>
                </span>
                {active && <Check className="mt-0.5 h-4 w-4 shrink-0 text-sky-300" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
