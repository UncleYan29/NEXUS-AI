import React, { useRef, useState } from 'react';
import { Download, Pencil, Plus, RotateCcw, Trash2, Upload, Wand2 } from 'lucide-react';
import type { NexusMcpServer, NexusSkill } from '../types/nexus';
import { BUILTIN_SKILLS, exportSkillsJson, importSkillsJson, sanitizeSkill, slugify } from '../utils/skills';

interface Props {
  skills: NexusSkill[];
  onChange: (next: NexusSkill[]) => void;
  mcpServers: NexusMcpServer[];
}

type Draft = Pick<NexusSkill, 'name' | 'slug' | 'description' | 'instructions' | 'allowedServerIds'> & { id?: string };

const EMPTY: Draft = { name: '', slug: '', description: '', instructions: '', allowedServerIds: [] };

/** Skills tab: reusable know-how the model loads only when a task needs it. */
export const SkillsView: React.FC<Props> = ({ skills, onChange, mcpServers }) => {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((n) => (n === msg ? null : n)), 3500);
  };

  const save = () => {
    if (!draft) return;
    const others = skills.filter((s) => s.id !== draft.id);
    const clean = sanitizeSkill(
      {
        ...draft,
        slug: draft.slug || slugify(draft.name),
        enabled: true,
        builtIn: skills.find((s) => s.id === draft.id)?.builtIn,
      },
      new Set(others.map((s) => s.slug)),
    );
    if (!clean) {
      flash('A skill needs a name and instructions.');
      return;
    }
    const enabled = skills.find((s) => s.id === draft.id)?.enabled ?? true;
    onChange(draft.id ? skills.map((s) => (s.id === draft.id ? { ...clean, enabled } : s)) : [...skills, clean]);
    setDraft(null);
    flash(`Saved. Use it in chat with /${clean.slug}`);
  };

  const download = () => {
    const blob = new Blob([exportSkillsJson(skills)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'nexus-skills.json';
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const restoreBuiltIns = () => {
    const custom = skills.filter((s) => !s.builtIn);
    const slugs = new Set(custom.map((s) => s.slug));
    onChange([...BUILTIN_SKILLS.filter((b) => !slugs.has(b.slug)).map((b) => ({ ...b })), ...custom]);
    flash('Built-in skills restored.');
  };

  return (
    <main className="studio-scroll relative z-10 min-h-0 min-w-0 flex-1 overflow-y-auto bg-transparent px-4 py-4 lg:pl-[255px] xl:pl-[305px]">
      <div className="space-y-4" data-testid="skills-view">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#1b3863]/70 pb-3">
          <Wand2 className="h-5 w-5 text-sky-400" />
          <div className="min-w-0 flex-1">
            <h1 className="text-[18px] font-semibold text-white">Skills</h1>
            <p className="text-[12px] text-slate-300">
              Reusable know-how for specific tasks. Type <code className="text-sky-300">/name</code> in chat to use one; with tools
              on, the model can also load a matching skill by itself. Only names and descriptions take context until a skill is used.
            </p>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            aria-label="Import skills file"
            data-testid="skills-import-input"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              try {
                const added = importSkillsJson(await f.text(), skills);
                onChange([...skills, ...added]);
                flash(`Imported ${added.length} skill${added.length === 1 ? '' : 's'}.`);
              } catch (err: unknown) {
                flash(err instanceof Error ? err.message : 'Import failed.');
              }
            }}
          />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1 text-[11px] text-sky-200 hover:border-sky-400"
          >
            <Upload className="h-3 w-3" /> Import
          </button>
          <button
            type="button"
            onClick={download}
            className="inline-flex items-center gap-1 rounded-lg border border-[#1e4074] bg-[#08152b] px-2.5 py-1 text-[11px] text-sky-200 hover:border-sky-400"
          >
            <Download className="h-3 w-3" /> Export
          </button>
          <button
            type="button"
            data-testid="skills-new"
            onClick={() => setDraft({ ...EMPTY })}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-500/25 px-2.5 py-1 text-[11px] font-semibold text-sky-100 hover:bg-sky-500/40"
          >
            <Plus className="h-3 w-3" /> New skill
          </button>
        </div>

        {notice && <div className="rounded-lg bg-sky-500/10 px-3 py-1.5 text-[11.5px] text-sky-200">{notice}</div>}

        {draft && (
          <div className="nexus-card space-y-2 rounded-xl border border-sky-400/40 p-3.5" data-testid="skill-editor">
            <div className="grid gap-2 sm:grid-cols-[1fr_180px]">
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value, slug: draft.id ? draft.slug : slugify(e.target.value) })}
                placeholder="Skill name (e.g. Blender Lighting Artist)"
                aria-label="Skill name"
                className="rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 text-[12.5px] text-white outline-none focus:border-sky-400"
              />
              <div className="flex items-center rounded border border-[#1b3863] bg-[#040a16]/80 px-2 text-[12px] text-slate-400">
                /
                <input
                  value={draft.slug}
                  onChange={(e) => setDraft({ ...draft, slug: slugify(e.target.value) })}
                  placeholder="command"
                  aria-label="Skill command"
                  className="w-full bg-transparent py-1.5 font-mono-tabular text-white outline-none"
                />
              </div>
            </div>
            <input
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              placeholder="When to use it, in one line (the model reads this to decide)"
              aria-label="Skill description"
              className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 px-2.5 py-1.5 text-[12px] text-white outline-none focus:border-sky-400"
            />
            <textarea
              value={draft.instructions}
              onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
              rows={8}
              placeholder={'Instructions the model follows when this skill is active.\nSteps, style, what to check, what never to do…'}
              aria-label="Skill instructions"
              className="w-full rounded border border-[#1b3863] bg-[#040a16]/80 p-2.5 font-mono-tabular text-[11.5px] leading-relaxed text-sky-50 outline-none focus:border-sky-400"
            />
            {mcpServers.length > 0 && (
              <div className="text-[11px] text-slate-300">
                <div className="mb-1 text-slate-400">MCP servers this skill uses (none selected = all enabled servers):</div>
                <div className="flex flex-wrap gap-1.5">
                  {mcpServers.map((srv) => {
                    const on = draft.allowedServerIds.includes(srv.id);
                    return (
                      <button
                        key={srv.id}
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            allowedServerIds: on ? draft.allowedServerIds.filter((x) => x !== srv.id) : [...draft.allowedServerIds, srv.id],
                          })
                        }
                        className={`rounded-full border px-2 py-0.5 text-[10.5px] ${
                          on ? 'border-emerald-400/60 bg-emerald-500/15 text-emerald-200' : 'border-white/10 text-slate-300 hover:border-sky-400/50'
                        }`}
                      >
                        {srv.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setDraft(null)} className="rounded-md px-3 py-1 text-[11.5px] text-slate-300 hover:bg-white/5">
                Cancel
              </button>
              <button
                type="button"
                data-testid="skill-save"
                onClick={save}
                className="rounded-md bg-sky-500/30 px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-sky-500/45"
              >
                Save skill
              </button>
            </div>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2" data-testid="skills-list">
          {skills.map((sk) => (
            <div
              key={sk.id}
              className={`nexus-card rounded-xl border p-3.5 transition-opacity ${sk.enabled ? 'border-[#1a3763]/75' : 'border-[#1a3763]/40 opacity-55'}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[13.5px] font-semibold text-white">{sk.name}</span>
                    {sk.builtIn && <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] tracking-wider text-slate-400">BUILT-IN</span>}
                  </div>
                  <div className="font-mono-tabular text-[11px] text-sky-300">/{sk.slug}</div>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-[10.5px] text-slate-300" title="Enable or disable">
                  <input
                    type="checkbox"
                    checked={sk.enabled}
                    onChange={(e) => onChange(skills.map((s) => (s.id === sk.id ? { ...s, enabled: e.target.checked } : s)))}
                    className="accent-sky-400"
                    aria-label={`Enable ${sk.name}`}
                  />
                  {sk.enabled ? 'On' : 'Off'}
                </label>
              </div>
              <p className="mt-1.5 text-[11.5px] leading-snug text-slate-300">{sk.description || 'No description.'}</p>
              <p className="mt-1.5 line-clamp-3 whitespace-pre-line font-mono-tabular text-[10.5px] leading-snug text-slate-500">
                {sk.instructions}
              </p>
              <div className="mt-2 flex items-center gap-1.5">
                {sk.allowedServerIds.length > 0 && (
                  <span className="truncate text-[10px] text-emerald-300/80">
                    Uses: {sk.allowedServerIds.map((id) => mcpServers.find((m) => m.id === id)?.name ?? id).join(', ')}
                  </span>
                )}
                <span className="ml-auto" />
                <button
                  type="button"
                  onClick={() => setDraft({ ...sk })}
                  aria-label={`Edit ${sk.name}`}
                  className="rounded p-1 text-slate-400 hover:bg-sky-500/15 hover:text-sky-200"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChange(skills.filter((s) => s.id !== sk.id))}
                  aria-label={`Delete ${sk.name}`}
                  className="rounded p-1 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={restoreBuiltIns}
          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
        >
          <RotateCcw className="h-3 w-3" /> Restore built-in skills
        </button>
      </div>
    </main>
  );
};
