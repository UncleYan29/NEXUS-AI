import React, { useEffect, useState } from 'react';
import { Check, ExternalLink, KeyRound, Loader2, Trash2 } from 'lucide-react';
import { desktopCivitai, desktopOpenExternal } from '@desktop-bridge';
import type { CivitaiKeyStatus } from '../types/nexus';

/** Civitai API key: needed for most Civitai / Civitai Red downloads. Saved encrypted (Windows DPAPI). */
export const CivitaiKeyCard: React.FC<{ compact?: boolean; highlight?: boolean; onSaved?: () => void }> = ({ compact, highlight, onSaved }) => {
  const api = desktopCivitai();
  const [status, setStatus] = useState<CivitaiKeyStatus | null>(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    void api?.status().then(setStatus).catch(() => undefined);
  }, [api]);

  if (!api) return null;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const st = await api.setKey(value);
      setStatus(st);
      setValue('');
      setEditing(false);
      setMsg({ ok: true, text: st.user ? `Saved. Signed in to Civitai as ${st.user}.` : 'Saved.' });
      onSaved?.();
    } catch (err) {
      setMsg({ ok: false, text: (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
    } finally {
      setBusy(false);
    }
  };

  const showForm = !status?.hasKey || editing;
  return (
    <div
      data-testid="civitai-key"
      className={`space-y-2 rounded-xl border p-3 text-[11.5px] ${
        highlight && !status?.hasKey ? 'border-amber-400/60 bg-amber-500/10' : 'border-[#1a3763]/80 bg-[#050d1e]/60'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <KeyRound className="h-4 w-4 text-amber-300" />
        <span className="font-semibold text-white">Civitai API key</span>
        {status?.hasKey ? (
          <span className="inline-flex items-center gap-1 text-emerald-300">
            <Check className="h-3.5 w-3.5" /> {status.hint}
            {status.user ? ` · ${status.user}` : ''}
          </span>
        ) : (
          <span className="text-slate-400">not set — most Civitai and Civitai Red downloads need it</span>
        )}
        <span className="ml-auto" />
        {status?.hasKey && !editing && (
          <>
            <button type="button" onClick={() => setEditing(true)} className="rounded-md border border-[#1b3863] px-2 py-0.5 text-slate-200 hover:border-sky-400">
              Change
            </button>
            <button
              type="button"
              title="Remove the key"
              onClick={() => void api.clearKey().then(setStatus)}
              className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
      {showForm && (
        <>
          {!compact && (
            <p className="text-slate-300">
              On civitai.com open your avatar → Account settings → API Keys → Add API key, then paste it here. It is stored encrypted on this PC and only sent to Civitai.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && value.trim() && void save()}
              placeholder="Paste your Civitai API key"
              aria-label="Civitai API key"
              autoComplete="off"
              className="min-w-[220px] flex-1 rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 font-mono-tabular text-white outline-none focus:border-sky-400"
            />
            <button
              type="button"
              data-testid="civitai-key-save"
              disabled={busy || !value.trim()}
              onClick={() => void save()}
              className="inline-flex items-center gap-1 rounded-md bg-sky-500/80 px-3 py-1 font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null} Save
            </button>
            <button
              type="button"
              onClick={() => void desktopOpenExternal('https://civitai.com/user/account')}
              className="inline-flex items-center gap-1 text-sky-300 hover:text-sky-200"
            >
              Get a key <ExternalLink className="h-3 w-3" />
            </button>
            {editing && (
              <button type="button" onClick={() => setEditing(false)} className="text-slate-400 hover:text-white">
                Cancel
              </button>
            )}
          </div>
        </>
      )}
      {msg && <p className={msg.ok ? 'text-emerald-300' : 'text-rose-300'}>{msg.text}</p>}
    </div>
  );
};
