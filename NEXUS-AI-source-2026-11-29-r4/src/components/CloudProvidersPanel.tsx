import React, { useCallback, useEffect, useState } from 'react';
import { Check, Cloud, ExternalLink, KeyRound, Loader2, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { desktopCloud, desktopOpenExternal } from '@desktop-bridge';
import type { CloudPresetInfo, CloudProviderInfo } from '../types/nexus';

interface Props {
  onChanged: () => void;
  onUseModel: (modelId: string) => void;
}

interface Draft {
  id?: string;
  presetId: string | null;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: string[];
}

/** Models → Cloud APIs: OpenAI-compatible providers the user adds (keys stay encrypted in the main process). */
export const CloudProvidersPanel: React.FC<Props> = ({ onChanged, onUseModel }) => {
  const api = desktopCloud();
  const [presets, setPresets] = useState<CloudPresetInfo[]>([]);
  const [providers, setProviders] = useState<CloudProviderInfo[]>([]);
  const [keystore, setKeystore] = useState(true);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [available, setAvailable] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [manual, setManual] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!api) return;
    const [p, l] = await Promise.all([api.presets().catch(() => []), api.list().catch(() => null)]);
    setPresets(p);
    if (l) {
      setProviders(l.providers);
      setKeystore(l.keystore);
    }
  }, [api]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!api) return <p className="text-[12px] text-slate-300">Cloud models are configured in the desktop app.</p>;

  const clean = (e: unknown) =>
    (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  const startFromPreset = (pr: CloudPresetInfo | null) => {
    setError(null);
    setAvailable([]);
    setDraft(
      pr
        ? { presetId: pr.id, name: pr.name, baseUrl: pr.baseUrl, apiKey: '', models: [...pr.suggested] }
        : { presetId: null, name: 'Custom', baseUrl: 'https://', apiKey: '', models: [] },
    );
  };

  const save = async (fetchAfter = false): Promise<boolean> => {
    if (!draft) return false;
    setBusy('save');
    setError(null);
    try {
      const saved = await api.save({
        id: draft.id,
        name: draft.name,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey || undefined,
        models: draft.models,
        presetId: draft.presetId,
      });
      setDraft({ ...draft, id: saved.id, apiKey: '' });
      await refresh();
      onChanged();
      if (fetchAfter) {
        setBusy('models');
        setAvailable(await api.models(saved.id));
      }
      return true;
    } catch (e) {
      setError(clean(e));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const toggleModel = (m: string) => {
    if (!draft) return;
    setDraft({ ...draft, models: draft.models.includes(m) ? draft.models.filter((x) => x !== m) : [...draft.models, m] });
  };

  const presetFor = (p: CloudProviderInfo) => presets.find((x) => x.id === p.presetId);
  const shownAvailable = available.filter((m) => !filter || m.toLowerCase().includes(filter.toLowerCase())).slice(0, 200);

  return (
    <div className="space-y-3" data-testid="cloud-panel">
      <div className="nexus-card rounded-xl border border-amber-400/25 p-3 text-[11.5px] leading-snug text-amber-100/90">
        <div className="flex items-center gap-1.5 font-semibold text-amber-200">
          <Cloud className="h-3.5 w-3.5" /> Optional cloud models
        </div>
        With a cloud model, your messages (and tool results) are sent to that provider and billed to your API key. Local models
        keep everything on this computer. Keys are stored {keystore ? 'encrypted with Windows (DPAPI)' : 'on this computer (OS encryption unavailable)'} and
        never leave the app except to the provider you chose.
      </div>

      {/* Saved providers */}
      {providers.length > 0 && (
        <div className="grid gap-2 md:grid-cols-2">
          {providers.map((p) => (
            <div key={p.id} className="nexus-card rounded-xl border border-[#1a3763]/75 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-white">{p.name}</div>
                  <div className="truncate font-mono-tabular text-[10.5px] text-slate-400">{p.baseUrl}</div>
                </div>
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${p.hasKey ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                  {p.hasKey ? 'KEY SAVED' : 'NO KEY'}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {p.models.length === 0 && <span className="text-[10.5px] text-slate-500">No models chosen yet.</span>}
                {p.models.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onUseModel(`cloud:${p.id}:${m}`)}
                    title="Use in chat"
                    className="max-w-full truncate rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 font-mono-tabular text-[10px] text-sky-200 hover:bg-sky-500/25"
                  >
                    {m}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex justify-end gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setAvailable([]);
                    setDraft({ id: p.id, presetId: p.presetId, name: p.name, baseUrl: p.baseUrl, apiKey: '', models: [...p.models] });
                  }}
                  className="rounded-md px-2 py-1 text-[11px] text-sky-200 hover:bg-sky-500/15"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => void api.remove(p.id).then(refresh).then(onChanged)}
                  aria-label={`Remove ${p.name}`}
                  className="rounded-md p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {presetFor(p)?.note && <p className="mt-1 text-[10px] text-slate-500">{presetFor(p)?.note}</p>}
            </div>
          ))}
        </div>
      )}

      {/* Add */}
      {!draft && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400">Add provider:</span>
          {presets.map((pr) => (
            <button
              key={pr.id}
              type="button"
              data-testid={`cloud-preset-${pr.id}`}
              onClick={() => startFromPreset(pr)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1 text-[11px] text-sky-200 hover:border-sky-400"
            >
              <Plus className="h-3 w-3" /> {pr.name}
            </button>
          ))}
          <button
            type="button"
            data-testid="cloud-preset-custom"
            onClick={() => startFromPreset(null)}
            className="inline-flex items-center gap-1 rounded-lg border border-dashed border-[#1e4074] px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400"
          >
            <Plus className="h-3 w-3" /> Custom (any OpenAI-compatible API)
          </button>
        </div>
      )}

      {draft && (
        <div className="nexus-card space-y-2 rounded-xl border border-sky-400/40 p-3.5" data-testid="cloud-editor">
          <div className="grid gap-2 md:grid-cols-[200px_1fr]">
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              aria-label="Provider name"
              placeholder="Name"
              className="rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 text-[12px] text-white outline-none focus:border-sky-400"
            />
            <input
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              aria-label="Base URL"
              placeholder="https://…/v1"
              className="rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-white outline-none focus:border-sky-400"
            />
          </div>
          <div className="flex items-center gap-2">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              type="password"
              autoComplete="off"
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              aria-label="API key"
              placeholder={providers.find((p) => p.id === draft.id)?.hasKey ? 'Key saved: type a new one to replace it' : 'API key'}
              className="flex-1 rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-white outline-none focus:border-sky-400"
            />
            {presets.find((p) => p.id === draft.presetId) && (
              <button
                type="button"
                onClick={() => void desktopOpenExternal(presets.find((p) => p.id === draft.presetId)!.keyUrl)}
                className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-sky-300 hover:text-sky-200"
              >
                Get a key <ExternalLink className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="space-y-1.5 rounded-lg border border-white/5 bg-white/[0.02] p-2">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-300">
              <span className="font-semibold">Models in the picker ({draft.models.length})</span>
              <button
                type="button"
                data-testid="cloud-fetch-models"
                disabled={Boolean(busy)}
                onClick={() => void save(true)}
                className="inline-flex items-center gap-1 rounded-md border border-[#1e4074] px-2 py-0.5 text-[10.5px] text-sky-200 hover:border-sky-400 disabled:opacity-50"
              >
                {busy === 'models' ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                Load models from provider
              </button>
              <input
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && manual.trim()) {
                    toggleModel(manual.trim());
                    setManual('');
                  }
                }}
                aria-label="Add model id"
                placeholder="or type a model id + Enter"
                className="min-w-[200px] flex-1 rounded border border-[#1b3863] bg-[#040a16] px-2 py-0.5 font-mono-tabular text-[10.5px] text-white outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1">
              {draft.models.map((m) => (
                <span key={m} className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-mono-tabular text-[10px] text-sky-100">
                  {m}
                  <button type="button" onClick={() => toggleModel(m)} aria-label={`Remove ${m}`} className="text-sky-300 hover:text-white">
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            </div>
            {available.length > 0 && (
              <div className="space-y-1">
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={`Filter ${available.length} models…`}
                  aria-label="Filter models"
                  className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 text-[11px] text-white outline-none"
                />
                <div className="studio-scroll grid max-h-48 gap-0.5 overflow-y-auto md:grid-cols-2" data-testid="cloud-available-models">
                  {shownAvailable.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => toggleModel(m)}
                      className={`flex items-center gap-1.5 truncate rounded px-1.5 py-0.5 text-left font-mono-tabular text-[10.5px] ${
                        draft.models.includes(m) ? 'bg-sky-500/20 text-white' : 'text-slate-300 hover:bg-white/5'
                      }`}
                    >
                      {draft.models.includes(m) ? <Check className="h-3 w-3 shrink-0 text-sky-300" /> : <Plus className="h-3 w-3 shrink-0 opacity-40" />}
                      <span className="truncate">{m}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {error && <p className="rounded bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDraft(null)} className="rounded-md px-3 py-1 text-[11.5px] text-slate-300 hover:bg-white/5">
              Close
            </button>
            <button
              type="button"
              data-testid="cloud-save"
              disabled={Boolean(busy)}
              onClick={() => void save(false).then((ok) => ok && setDraft(null))}
              className="rounded-md bg-sky-500/30 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-sky-500/45 disabled:opacity-50"
            >
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
