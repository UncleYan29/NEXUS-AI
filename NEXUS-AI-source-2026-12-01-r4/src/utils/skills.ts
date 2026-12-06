import type { NexusSkill } from '../types/nexus';

/** Built-in skills. Users can edit or disable them; "Restore" brings the originals back. */
export const BUILTIN_SKILLS: NexusSkill[] = [
  {
    id: 'builtin-blender',
    slug: 'blender',
    name: 'Blender Scene Builder',
    description: 'Build or change 3D scenes in Blender through the Blender MCP server.',
    instructions: [
      'You control Blender through its MCP tools. Work in small, verifiable steps:',
      '1. First inspect the scene (scene/object info) so you know what exists.',
      '2. Make changes with short Python snippets (bpy). One logical change per call.',
      '3. After each change, check the result (object info or a viewport render) before continuing.',
      '4. Name every object you create clearly; never delete objects you did not create unless asked.',
      '5. If a call fails, read the error, fix the code, and retry once with a simpler approach.',
      'Finish with a short list of what you created or changed.',
    ].join('\n'),
    allowedServerIds: [],
    enabled: true,
    builtIn: true,
  },
  {
    id: 'builtin-unreal',
    slug: 'unreal',
    name: 'Unreal Level Helper',
    description: 'Place actors, lights and materials in Unreal Engine through the Unreal MCP server.',
    instructions: [
      'You control Unreal Engine through its MCP tools.',
      '- List the level\'s actors before changing anything.',
      '- Spawn or modify actors one at a time and confirm each result.',
      '- Use clear actor labels and keep units in centimetres (Unreal default).',
      '- Prefer non-destructive changes; ask before deleting existing actors.',
      'End with a summary of the actors you added or changed and where.',
    ].join('\n'),
    allowedServerIds: [],
    enabled: true,
    builtIn: true,
  },
  {
    id: 'builtin-code',
    slug: 'code',
    name: 'Code Partner',
    description: 'Write, review or debug code with complete, runnable answers.',
    instructions: [
      'Act as a senior engineer pairing with the user.',
      '- Ask at most one clarifying question, only if the task is truly ambiguous.',
      '- Give complete, runnable code (no placeholders), with the file name above each block.',
      '- When debugging: state the likely cause first, then the fix, then how to verify it.',
      '- Point out security or data-loss risks briefly.',
      '- Keep explanations short; the code is the answer.',
    ].join('\n'),
    allowedServerIds: [],
    enabled: true,
    builtIn: true,
  },
  {
    id: 'builtin-summary',
    slug: 'summary',
    name: 'Summarizer',
    description: 'Summarize long text, documents or web pages into key points and actions.',
    instructions: [
      'Summarize what the user gives you (or what you fetch) in this order:',
      '1. One-sentence gist.',
      '2. 3-7 key points, each one line.',
      '3. Decisions, numbers and dates that matter, exactly as written.',
      '4. Open questions or action items, if any.',
      'Never invent facts that are not in the source. Match the user\'s language.',
    ].join('\n'),
    allowedServerIds: [],
    enabled: true,
    builtIn: true,
  },
];

const STORE = 'nexus_skills_v1';

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'skill'
  );
}

export function sanitizeSkill(raw: unknown, existingSlugs: Set<string> = new Set()): NexusSkill | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<NexusSkill>;
  const name = typeof r.name === 'string' ? r.name.trim().slice(0, 60) : '';
  const instructions = typeof r.instructions === 'string' ? r.instructions.trim().slice(0, 8000) : '';
  if (!name || !instructions) return null;
  let slug = slugify(typeof r.slug === 'string' && r.slug.trim() ? r.slug : name);
  if (existingSlugs.has(slug)) {
    let i = 2;
    while (existingSlugs.has(`${slug}-${i}`)) i += 1;
    slug = `${slug}-${i}`;
  }
  return {
    id: typeof r.id === 'string' && r.id ? r.id.slice(0, 64) : `skill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    slug,
    name,
    description: typeof r.description === 'string' ? r.description.trim().slice(0, 200) : '',
    instructions,
    allowedServerIds: Array.isArray(r.allowedServerIds) ? r.allowedServerIds.filter((x): x is string => typeof x === 'string') : [],
    enabled: r.enabled !== false,
    builtIn: Boolean(r.builtIn),
    ...(typeof r.pluginId === 'string' && r.pluginId ? { pluginId: r.pluginId.slice(0, 80) } : {}),
  };
}

export function loadSkills(): NexusSkill[] {
  try {
    const raw = window.localStorage.getItem(STORE);
    if (!raw) return BUILTIN_SKILLS.map((s) => ({ ...s }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return BUILTIN_SKILLS.map((s) => ({ ...s }));
    const slugs = new Set<string>();
    const out: NexusSkill[] = [];
    for (const r of parsed) {
      const s = sanitizeSkill(r, slugs);
      if (s) {
        slugs.add(s.slug);
        out.push(s);
      }
    }
    return out;
  } catch {
    return BUILTIN_SKILLS.map((s) => ({ ...s }));
  }
}

export function saveSkills(list: NexusSkill[]): void {
  try {
    window.localStorage.setItem(STORE, JSON.stringify(list));
  } catch {
    // ignore quota
  }
}

/** Shareable file content. */
export function exportSkillsJson(list: NexusSkill[]): string {
  return JSON.stringify(
    {
      format: 'nexus-skills',
      version: 1,
      skills: list.map(({ slug, name, description, instructions }) => ({ slug, name, description, instructions })),
    },
    null,
    2,
  );
}

/** Accepts a NEXUS skills file, a single skill object, or an array of skills. */
export function importSkillsJson(text: string, existing: NexusSkill[]): NexusSkill[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { skills?: unknown }).skills)
      ? ((parsed as { skills: unknown[] }).skills)
      : [parsed];
  const slugs = new Set(existing.map((s) => s.slug));
  const added: NexusSkill[] = [];
  for (const it of items) {
    const s = sanitizeSkill({ ...(it as object), id: undefined, builtIn: false }, slugs);
    if (s) {
      slugs.add(s.slug);
      added.push(s);
    }
  }
  if (added.length === 0) throw new Error('No skills found in this file (each needs a name and instructions).');
  return added;
}

/** "/blen" → skills whose slug or name starts with / contains the query. */
export function matchSkills(query: string, list: NexusSkill[]): NexusSkill[] {
  const q = query.toLowerCase().replace(/^\//, '').trim();
  const enabled = list.filter((s) => s.enabled);
  if (!q) return enabled.slice(0, 8);
  const starts = enabled.filter((s) => s.slug.startsWith(q) || s.name.toLowerCase().startsWith(q));
  const contains = enabled.filter((s) => !starts.includes(s) && (s.slug.includes(q) || s.name.toLowerCase().includes(q)));
  return [...starts, ...contains].slice(0, 8);
}

/** Text the model reads when a skill is active or loaded. */
export function skillPromptBlock(skill: NexusSkill): string {
  return `Active skill: ${skill.name}\n${skill.instructions}`;
}
