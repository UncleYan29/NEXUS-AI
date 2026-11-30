import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  CircleAlert,
  Copy,
  ExternalLink,
  FileArchive,
  Loader2,
  Plug,
  Power,
  Puzzle,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  Wand2,
  Wrench,
  X,
} from 'lucide-react';
import type { InstalledPlugin, NexusMcpServer, NexusSkill, PluginConfigField } from '../types/nexus';
import { PLUGIN_CATALOG, defaultConfig, validateConfig, type CatalogPlugin } from '../utils/plugins';
import { desktopOpenExternal, desktopPlugins } from '../utils/electronBridge';

interface Props {
  plugins: InstalledPlugin[];
  mcpServers: NexusMcpServer[];
  skills: NexusSkill[];
  onInstallCatalog: (entry: CatalogPlugin, config: Record<string, string>) => Promise<string>;
  onInstallBundleFile: (entry: CatalogPlugin | null) => Promise<string | null>;
  onReconfigure: (pluginId: string, config: Record<string, string>) => Promise<string>;
  onUninstall: (pluginId: string) => Promise<void>;
  onToggle: (pluginId: string, enabled: boolean) => void;
  onConnect: (serverId: string) => Promise<string>;
  onNavigate: (section: 'skills' | 'tools') => void;
}

type Tab = 'browse' | 'installed';
type Selected = { kind: 'catalog'; id: string } | { kind: 'bundle'; id: string } | null;

const PluginIcon: React.FC<{ accent: string; glyph: string; img?: string | null; size?: 'sm' | 'lg' }> = ({
  accent,
  glyph,
  img,
  size = 'sm',
}) => {
  const dim = size === 'lg' ? 'h-14 w-14 text-[24px] rounded-2xl' : 'h-10 w-10 text-[17px] rounded-xl';
  if (img) return <img src={img} alt="" className={`${dim} shrink-0 object-cover`} />;
  return (
    <div
      className={`${dim} flex shrink-0 items-center justify-center font-bold text-white shadow-lg`}
      style={{ background: `linear-gradient(135deg, ${accent}, ${accent}66)`, boxShadow: `0 0 18px ${accent}33` }}
    >
      {glyph}
    </div>
  );
};

const statusDot = (s?: NexusMcpServer['status']) =>
  s === 'connected' ? 'bg-emerald-400' : s === 'connecting' ? 'bg-amber-300 animate-pulse' : s === 'error' ? 'bg-rose-400' : 'bg-slate-500';

const ConfigForm: React.FC<{
  fields: Record<string, PluginConfigField>;
  value: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}> = ({ fields, value, onChange }) => {
  const entries = Object.entries(fields);
  if (entries.length === 0) return <p className="text-[11.5px] text-slate-400">This plugin has no settings.</p>;
  return (
    <div className="grid gap-2.5 sm:grid-cols-2">
      {entries.map(([k, f]) => (
        <label key={k} className="block text-[11px] text-slate-300">
          <span className="mb-1 flex items-center gap-1 font-semibold text-slate-200">
            {f.title}
            {f.required && <span className="text-rose-300">*</span>}
          </span>
          {f.type === 'boolean' ? (
            <input
              type="checkbox"
              checked={value[k] === 'true'}
              onChange={(e) => onChange({ ...value, [k]: e.target.checked ? 'true' : 'false' })}
              className="h-4 w-4 accent-sky-400"
            />
          ) : (
            <input
              type={f.sensitive ? 'password' : f.type === 'number' ? 'number' : 'text'}
              value={value[k] ?? ''}
              min={f.min}
              max={f.max}
              placeholder={f.type === 'directory' ? 'Folder path' : f.type === 'file' ? 'File path' : undefined}
              onChange={(e) => onChange({ ...value, [k]: e.target.value })}
              className="w-full rounded-lg border border-[#1f3d6e] bg-[#06101f]/80 px-2.5 py-1.5 font-mono-tabular text-[11.5px] text-white outline-none focus:border-sky-400/70"
            />
          )}
          {f.description && <span className="mt-0.5 block text-[10.5px] text-slate-400">{f.description}</span>}
        </label>
      ))}
    </div>
  );
};

/** Plugins page, modelled on Claude Desktop's directory: browse, install, configure, enable/disable. */
export const PluginsView: React.FC<Props> = ({
  plugins,
  mcpServers,
  skills,
  onInstallCatalog,
  onInstallBundleFile,
  onReconfigure,
  onUninstall,
  onToggle,
  onConnect,
  onNavigate,
}) => {
  const [tab, setTab] = useState<Tab>('browse');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [selected, setSelected] = useState<Selected>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [draftConfig, setDraftConfig] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<Record<string, { found: boolean; path: string | null } | 'checking'>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const api = desktopPlugins();

  const installedById = useMemo(() => new Map(plugins.map((p) => [p.id, p])), [plugins]);
  const categories = ['All', ...Array.from(new Set(PLUGIN_CATALOG.map((p) => p.category)))];

  const q = query.trim().toLowerCase();
  const browseList = PLUGIN_CATALOG.filter(
    (p) =>
      (category === 'All' || p.category === category) &&
      (!q || `${p.name} ${p.author} ${p.tagline}`.toLowerCase().includes(q)),
  );
  const installedList = plugins.filter((p) => !q || `${p.name} ${p.author}`.toLowerCase().includes(q));

  const entry = selected?.kind === 'catalog' ? PLUGIN_CATALOG.find((p) => p.id === selected.id) ?? null : null;
  const installed = selected ? installedById.get(selected.id) ?? null : null;
  const server = installed ? mcpServers.find((s) => s.id === installed.mcpServerId) ?? null : null;
  const pluginSkills = installed ? skills.filter((s) => s.pluginId === installed.id) : [];
  const fields: Record<string, PluginConfigField> =
    installed?.bundle?.manifest.userConfig && Object.keys(installed.bundle.manifest.userConfig).length > 0
      ? installed.bundle.manifest.userConfig
      : entry?.configFields ?? {};

  useEffect(() => {
    setMessage(null);
    setConfirmRemove(false);
    if (!selected) return;
    const inst = installedById.get(selected.id);
    const e = PLUGIN_CATALOG.find((p) => p.id === selected.id);
    const f = inst?.bundle?.manifest.userConfig && Object.keys(inst.bundle.manifest.userConfig).length > 0 ? inst.bundle.manifest.userConfig : e?.configFields ?? {};
    setDraftConfig({ ...defaultConfig(f), ...(inst?.config ?? {}) });
    // Requirement checks (launchers on PATH).
    if (e && api) {
      for (const cmd of e.checkCommands) {
        setChecks((c) => ({ ...c, [cmd]: 'checking' }));
        void api
          .checkCommand(cmd)
          .then((r) => setChecks((c) => ({ ...c, [cmd]: r })))
          .catch(() => setChecks((c) => ({ ...c, [cmd]: { found: false, path: null } })));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id]);

  const run = async (key: string, fn: () => Promise<string | null | void>) => {
    setBusy(key);
    setMessage(null);
    try {
      const text = await fn();
      if (text) setMessage({ tone: /fail|error|refused|not |couldn|cannot|denied|approved/i.test(text) ? 'err' : 'ok', text });
    } catch (err) {
      setMessage({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(null);
    }
  };

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(text);
      window.setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500);
    });
  };

  const install = () =>
    run('install', async () => {
      if (!entry) return null;
      if (entry.source === 'bundle') {
        if (!api) throw new Error('Installing bundles needs the NEXUS desktop app.');
        return await onInstallBundleFile(entry);
      }
      const err = validateConfig(entry.configFields, draftConfig);
      if (err) throw new Error(err);
      return await onInstallCatalog(entry, draftConfig);
    });

  const installFromFile = () =>
    run('file', async () => {
      if (!api) throw new Error('Installing bundles needs the NEXUS desktop app.');
      const res = await onInstallBundleFile(null);
      if (res) setTab('installed');
      return res;
    });

  // ------------------------------------------------------------------ detail page
  if (selected && (entry || installed)) {
    const name = entry?.name ?? installed!.name;
    const author = entry?.author ?? installed!.author;
    const accent = entry?.accent ?? '#38bdf8';
    const glyph = entry?.glyph ?? name.slice(0, 1).toUpperCase();
    const description = entry?.description ?? installed?.bundle?.manifest.longDescription ?? installed?.description ?? '';
    const homepage = entry?.homepage ?? installed?.bundle?.manifest.homepage ?? null;
    const tools = server?.discoveredTools ?? [];
    const declaredTools = installed?.bundle?.manifest.tools ?? [];
    return (
      <main className="studio-scroll relative z-10 min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent px-4 py-4 lg:pl-[255px] xl:pl-[305px]">
        <div className="mx-auto max-w-4xl space-y-4" data-testid="plugin-detail">
          <button
            type="button"
            data-testid="plugin-back"
            onClick={() => setSelected(null)}
            className="flex items-center gap-1.5 text-[12px] text-slate-300 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Plugins
          </button>

          <div className="flex flex-wrap items-start gap-4 rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
            <PluginIcon accent={accent} glyph={glyph} img={installed?.bundle?.iconDataUrl} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-[20px] font-semibold text-white">{name}</h1>
                {entry?.official && (
                  <span className="flex items-center gap-1 rounded-full border border-sky-400/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-200">
                    <BadgeCheck className="h-3 w-3" /> Official
                  </span>
                )}
                {installed && (
                  <span className="rounded-full border border-emerald-400/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                    Installed · {/^\d/.test(installed.version) ? `v${installed.version}` : installed.version}
                  </span>
                )}
              </div>
              <p className="text-[12px] text-slate-400">{author}</p>
              <p className="mt-1.5 text-[12.5px] text-slate-200">{entry?.tagline ?? installed?.description}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-2">
              {!installed ? (
                <button
                  type="button"
                  data-testid="plugin-install"
                  disabled={busy !== null}
                  onClick={install}
                  className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-[12.5px] font-semibold text-white hover:bg-sky-400 disabled:opacity-60"
                >
                  {busy === 'install' ? <Loader2 className="h-4 w-4 animate-spin" /> : entry?.source === 'bundle' ? <FileArchive className="h-4 w-4" /> : <Plug className="h-4 w-4" />}
                  {entry?.source === 'bundle' ? 'Install from .mcpb…' : 'Install'}
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-slate-300">{installed.enabled ? 'Enabled' : 'Disabled'}</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={installed.enabled}
                    data-testid="plugin-toggle"
                    onClick={() => onToggle(installed.id, !installed.enabled)}
                    className={`relative h-5 w-9 rounded-full transition-colors ${installed.enabled ? 'bg-sky-500' : 'bg-slate-600'}`}
                  >
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${installed.enabled ? 'left-[18px]' : 'left-0.5'}`} />
                  </button>
                </div>
              )}
              {homepage && (
                <button
                  type="button"
                  onClick={() => void desktopOpenExternal(homepage)}
                  className="flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
                >
                  Website <ExternalLink className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {message && (
            <div
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[12px] ${
                message.tone === 'ok' ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100' : 'border-rose-400/40 bg-rose-500/10 text-rose-100'
              }`}
            >
              {message.tone === 'ok' ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{message.text}</span>
              <button type="button" onClick={() => setMessage(null)} className="opacity-70 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {installed && server && (
            <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
              <div className="flex flex-wrap items-center gap-2">
                <Plug className="h-4 w-4 text-sky-300" />
                <h2 className="flex-1 text-[13px] font-semibold text-white">Connection</h2>
                <span className={`h-2 w-2 rounded-full ${statusDot(server.status)}`} />
                <span className="text-[11px] capitalize text-slate-300" data-testid="plugin-status">
                  {server.status === 'standby' ? 'Not connected' : server.status}
                </span>
                <button
                  type="button"
                  data-testid="plugin-connect"
                  disabled={busy !== null || !installed.enabled}
                  onClick={() => run('connect', () => onConnect(server.id))}
                  className="flex items-center gap-1.5 rounded-lg border border-sky-400/50 bg-sky-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
                >
                  {busy === 'connect' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                  {server.status === 'connected' ? 'Reconnect' : 'Connect'}
                </button>
              </div>
              <p className="mt-1.5 break-all font-mono-tabular text-[10.5px] text-slate-400">
                {server.transport === 'stdio' ? [server.endpoint, ...(server.args ?? [])].join(' ') : server.endpoint}
              </p>
              {server.lastError && server.status === 'error' && (
                <p className="mt-1.5 text-[11.5px] text-rose-200">{server.lastError}</p>
              )}
            </section>
          )}

          <div className="grid gap-4 md:grid-cols-[1.35fr_1fr]">
            <div className="space-y-4">
              <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
                <h2 className="mb-1.5 text-[13px] font-semibold text-white">Overview</h2>
                <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-slate-300">{description}</p>
              </section>

              {entry && entry.setup.length > 0 && (
                <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
                  <h2 className="mb-2 text-[13px] font-semibold text-white">Setup</h2>
                  <ol className="space-y-3">
                    {entry.setup.map((st, i) => (
                      <li key={st.title} className="flex gap-2.5">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-500/20 text-[10.5px] font-bold text-sky-200">
                          {i + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[12px] font-semibold text-slate-100">{st.title}</div>
                          <p className="text-[11.5px] text-slate-300">{st.body}</p>
                          {st.copy && (
                            <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-[#1f3d6e] bg-[#040b16]/80 px-2 py-1">
                              <code className="min-w-0 flex-1 truncate font-mono-tabular text-[11px] text-sky-100">{st.copy}</code>
                              <button type="button" onClick={() => copy(st.copy!)} className="text-slate-400 hover:text-white" title="Copy">
                                {copied === st.copy ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                              </button>
                            </div>
                          )}
                          {st.link && (
                            <button
                              type="button"
                              onClick={() => void desktopOpenExternal(st.link!.url)}
                              className="mt-1 flex items-center gap-1 text-[11px] text-sky-300 hover:text-sky-200"
                            >
                              {st.link.label} <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {(Object.keys(fields).length > 0 || installed) && (
                <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
                  <div className="mb-2 flex items-center gap-2">
                    <Settings2 className="h-4 w-4 text-sky-300" />
                    <h2 className="flex-1 text-[13px] font-semibold text-white">Settings</h2>
                  </div>
                  <ConfigForm fields={fields} value={draftConfig} onChange={setDraftConfig} />
                  {installed && Object.keys(fields).length > 0 && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() =>
                        run('save', async () => {
                          const err = validateConfig(fields, draftConfig);
                          if (err) throw new Error(err);
                          return await onReconfigure(installed.id, draftConfig);
                        })
                      }
                      className="mt-3 rounded-lg border border-sky-400/50 bg-sky-500/15 px-3 py-1.5 text-[11.5px] font-semibold text-sky-100 hover:bg-sky-500/25 disabled:opacity-50"
                    >
                      {busy === 'save' ? 'Saving…' : 'Save settings'}
                    </button>
                  )}
                </section>
              )}
            </div>

            <div className="space-y-4">
              {entry && (
                <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
                  <h2 className="mb-2 text-[13px] font-semibold text-white">Requirements</h2>
                  <ul className="space-y-1.5">
                    {entry.requirements.map((r) => (
                      <li key={r} className="flex items-start gap-1.5 text-[11.5px] text-slate-300">
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-400" />
                        {r}
                      </li>
                    ))}
                    {entry.checkCommands.map((cmd) => {
                      const st = checks[cmd];
                      return (
                        <li key={cmd} className="flex items-center gap-1.5 text-[11.5px]" data-testid={`req-${cmd}`}>
                          {st === 'checking' || st === undefined ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />
                          ) : st.found ? (
                            <Check className="h-3.5 w-3.5 text-emerald-300" />
                          ) : (
                            <CircleAlert className="h-3.5 w-3.5 text-amber-300" />
                          )}
                          <code className="text-slate-200">{cmd}</code>
                          <span className="truncate text-slate-400">
                            {st === 'checking' || st === undefined ? 'checking…' : st.found ? 'found' : 'not found on PATH'}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              <section className="rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-4 backdrop-blur-md">
                <h2 className="mb-2 text-[13px] font-semibold text-white">Includes</h2>
                <div className="space-y-2 text-[11.5px]">
                  <div className="flex items-center gap-1.5 text-slate-200">
                    <Wrench className="h-3.5 w-3.5 text-sky-300" /> MCP server
                    <span className="text-slate-400">
                      · {tools.length > 0 ? `${tools.length} tools` : declaredTools.length > 0 ? `${declaredTools.length} tools declared` : 'tools load on connect'}
                    </span>
                  </div>
                  {(tools.length > 0 ? tools.map((t) => t.name) : declaredTools.length > 0 ? declaredTools.map((t) => t.name) : entry?.toolHints ?? [])
                    .slice(0, 14)
                    .map((t) => (
                      <code key={t} className="mr-1 inline-block rounded border border-[#1f3d6e] bg-[#040b16]/70 px-1.5 py-0.5 text-[10.5px] text-slate-300">
                        {t}
                      </code>
                    ))}
                  {(installed ? pluginSkills.map((s) => ({ slug: s.slug, name: s.name })) : entry?.skills.map((s) => ({ slug: s.slug, name: s.name })) ?? []).map((s) => (
                    <div key={s.slug} className="flex items-center gap-1.5 pt-1 text-slate-200">
                      <Wand2 className="h-3.5 w-3.5 text-fuchsia-300" /> Skill <code className="text-fuchsia-200">/{s.slug}</code>
                      <span className="truncate text-slate-400">{s.name}</span>
                    </div>
                  ))}
                  {installed && pluginSkills.length > 0 && (
                    <button type="button" onClick={() => onNavigate('skills')} className="pt-1 text-[11px] text-sky-300 hover:text-sky-200">
                      Edit skills →
                    </button>
                  )}
                </div>
              </section>

              {installed && (
                <section className="rounded-2xl border border-rose-500/25 bg-[#07101f]/55 p-4 backdrop-blur-md">
                  {!confirmRemove ? (
                    <button
                      type="button"
                      data-testid="plugin-uninstall"
                      onClick={() => setConfirmRemove(true)}
                      className="flex items-center gap-1.5 text-[12px] font-semibold text-rose-200 hover:text-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Uninstall
                    </button>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-[11.5px] text-slate-300">
                        Remove {name}, its MCP server and its skills{installed.bundle ? ' and the bundle files' : ''}? Your Blender/Unreal projects are not touched.
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          data-testid="plugin-uninstall-confirm"
                          onClick={() =>
                            run('remove', async () => {
                              await onUninstall(installed.id);
                              setSelected(null);
                            })
                          }
                          className="rounded-lg bg-rose-500/80 px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-rose-500"
                        >
                          Uninstall
                        </button>
                        <button type="button" onClick={() => setConfirmRemove(false)} className="rounded-lg px-3 py-1.5 text-[11.5px] text-slate-300 hover:text-white">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        </div>
      </main>
    );
  }

  // ------------------------------------------------------------------ directory
  const card = (opts: {
    key: string;
    sel: Selected;
    name: string;
    author: string;
    tagline: string;
    accent: string;
    glyph: string;
    img?: string | null;
    official?: boolean;
    inst?: InstalledPlugin;
  }) => {
    const srv = opts.inst ? mcpServers.find((s) => s.id === opts.inst!.mcpServerId) : undefined;
    return (
      <button
        key={opts.key}
        type="button"
        data-testid="plugin-card"
        onClick={() => setSelected(opts.sel)}
        className="group flex min-h-[132px] flex-col rounded-2xl border border-[#1b3863]/70 bg-[#07101f]/55 p-3.5 text-left backdrop-blur-md transition-all hover:-translate-y-0.5 hover:border-sky-400/50 hover:bg-[#0a1830]/70"
      >
        <div className="flex items-start gap-3">
          <PluginIcon accent={opts.accent} glyph={opts.glyph} img={opts.img} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-semibold text-white">{opts.name}</span>
              {opts.official && <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-sky-300" />}
            </div>
            <div className="truncate text-[11px] text-slate-400">{opts.author}</div>
          </div>
          {opts.inst ? (
            <span className="flex items-center gap-1 rounded-full border border-[#1f3d6e] px-2 py-0.5 text-[10px] text-slate-300">
              {opts.inst.enabled ? <span className={`h-1.5 w-1.5 rounded-full ${statusDot(srv?.status)}`} /> : <Power className="h-3 w-3" />}
              {opts.inst.enabled ? 'Installed' : 'Off'}
            </span>
          ) : null}
        </div>
        <p className="mt-2.5 line-clamp-2 text-[11.5px] leading-snug text-slate-300">{opts.tagline}</p>
      </button>
    );
  };

  return (
    <main className="studio-scroll relative z-10 min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent px-4 py-4 lg:pl-[255px] xl:pl-[305px]">
      <div className="space-y-4" data-testid="plugins-view">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#1b3863]/70 pb-3">
          <Puzzle className="h-5 w-5 text-sky-400" />
          <div className="min-w-0 flex-1">
            <h1 className="text-[18px] font-semibold text-white">Plugins</h1>
            <p className="text-[12px] text-slate-300">
              Connect NEXUS to your apps. A plugin adds an MCP server plus the skills that teach the model to use it.
            </p>
          </div>
          <button
            type="button"
            data-testid="plugin-install-file"
            disabled={busy !== null}
            onClick={installFromFile}
            className="flex items-center gap-1.5 rounded-lg border border-[#1f3d6e] bg-[#081326]/70 px-3 py-1.5 text-[11.5px] font-semibold text-slate-200 hover:border-sky-400/60 hover:text-white disabled:opacity-60"
          >
            {busy === 'file' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileArchive className="h-3.5 w-3.5" />}
            Install from file (.mcpb)
          </button>
        </div>

        {message && !selected && (
          <div
            className={`rounded-xl border px-3 py-2 text-[12px] ${
              message.tone === 'ok' ? 'border-emerald-400/40 bg-emerald-500/10 text-emerald-100' : 'border-rose-400/40 bg-rose-500/10 text-rose-100'
            }`}
          >
            {message.text}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-[#1f3d6e] bg-[#06101f]/70 p-0.5">
            {(['browse', 'installed'] as Tab[]).map((t) => (
              <button
                key={t}
                type="button"
                data-testid={`plugins-tab-${t}`}
                onClick={() => setTab(t)}
                className={`rounded-md px-3 py-1 text-[11.5px] font-semibold capitalize transition-colors ${
                  tab === t ? 'bg-sky-500/25 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {t === 'installed' ? `Installed (${plugins.length})` : 'Browse'}
              </button>
            ))}
          </div>
          <div className="relative min-w-[180px] flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search plugins"
              className="w-full rounded-lg border border-[#1f3d6e] bg-[#06101f]/70 py-1.5 pl-8 pr-2.5 text-[12px] text-white outline-none placeholder:text-slate-500 focus:border-sky-400/60"
            />
          </div>
          {tab === 'browse' &&
            categories.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  category === c ? 'border-sky-400/60 bg-sky-500/15 text-sky-100' : 'border-[#1f3d6e] text-slate-400 hover:text-slate-200'
                }`}
              >
                {c}
              </button>
            ))}
        </div>

        {tab === 'browse' ? (
          browseList.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-slate-400">No plugins match “{query}”.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {browseList.map((p) =>
                card({
                  key: p.id,
                  sel: { kind: 'catalog', id: p.id },
                  name: p.name,
                  author: p.author,
                  tagline: p.tagline,
                  accent: p.accent,
                  glyph: p.glyph,
                  official: p.official,
                  inst: installedById.get(p.id),
                }),
              )}
            </div>
          )
        ) : installedList.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#1f3d6e] p-8 text-center text-[12px] text-slate-400">
            No plugins installed yet. Pick one in Browse, or install a .mcpb bundle file.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {installedList.map((p) => {
              const cat = p.catalogId ? PLUGIN_CATALOG.find((c) => c.id === p.catalogId) : undefined;
              return card({
                key: p.id,
                sel: cat ? { kind: 'catalog', id: p.id } : { kind: 'bundle', id: p.id },
                name: p.name,
                author: p.author,
                tagline: p.description,
                accent: cat?.accent ?? '#38bdf8',
                glyph: cat?.glyph ?? p.name.slice(0, 1).toUpperCase(),
                img: p.bundle?.iconDataUrl,
                official: cat?.official,
                inst: p,
              });
            })}
          </div>
        )}
      </div>
    </main>
  );
};
