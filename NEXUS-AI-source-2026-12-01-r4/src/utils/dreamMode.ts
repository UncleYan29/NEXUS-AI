import type { NexusThread } from '../types/nexus';

/**
 * Dream Mode: while the computer is idle, the local model re-reads recent conversations and
 * looks for connections the user has not made. Everything stays on this machine.
 */
export interface DreamInsight {
  title: string;
  text: string;
  /** ids of the conversations this insight links */
  threadIds: string[];
}

export interface DreamRecord {
  id: string;
  createdAt: string;
  /** fingerprint of the conversations that were read (no repeat dreams on unchanged history) */
  sourceHash: string;
  insights: DreamInsight[];
  seen: boolean;
}

const MAX_THREADS = 8;
const PER_THREAD_CHARS = 700;

/** Conversations worth dreaming about: at least one real user message, newest first. */
export function dreamableThreads(threads: NexusThread[]): NexusThread[] {
  return threads.filter((t) => t.messages.some((m) => m.role === 'user' && m.content.trim().length > 0)).slice(0, MAX_THREADS);
}

export function dreamSourceHash(threads: NexusThread[]): string {
  const s = dreamableThreads(threads)
    .map((t) => `${t.id}:${t.messages.filter((m) => m.role === 'user').length}`)
    .join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function digest(t: NexusThread): string {
  const lines: string[] = [];
  let used = 0;
  for (const m of t.messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const who = m.role === 'user' ? 'User' : 'AI';
    const text = m.content.replace(/\s+/g, ' ').trim().slice(0, m.role === 'user' ? 220 : 160);
    if (!text) continue;
    if (used + text.length > PER_THREAD_CHARS) break;
    lines.push(`${who}: ${text}`);
    used += text.length;
  }
  return lines.join('\n');
}

export function buildDreamMessages(threads: NexusThread[]): Array<{ role: 'system' | 'user'; content: string }> {
  const list = dreamableThreads(threads);
  const corpus = list.map((t, i) => `[#${i + 1}] "${t.title}"\n${digest(t)}`).join('\n\n');
  return [
    {
      role: 'system',
      content:
        'You are the dreaming mind of NEXUS, a private AI on the user\'s own computer. While the user is away you ' +
        're-read their recent conversations and find surprising, useful connections between them: shared themes, ' +
        'an idea from one that solves a problem in another, a question they never asked. Be specific and concrete, ' +
        'never generic. Reply with JSON only.',
    },
    {
      role: 'user',
      content:
        `Recent conversations:\n\n${corpus}\n\n` +
        'Find up to 3 non-obvious connections. Answer ONLY with JSON in this shape:\n' +
        '{"insights":[{"title":"short title","text":"1-2 sentences, addressed to the user","links":[1,3]}]}\n' +
        '"links" are the conversation numbers involved. Reply in the language the user writes in.',
    },
  ];
}

/** Pull insights out of a model reply (tolerates code fences, prose around the JSON, trailing commas). */
export function parseDreamReply(reply: string, threads: NexusThread[]): DreamInsight[] {
  const list = dreamableThreads(threads);
  const text = reply.replace(/```(?:json)?/gi, '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1'));
  } catch {
    return [];
  }
  const raw = (parsed as { insights?: unknown })?.insights;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r): DreamInsight | null => {
      const o = r as { title?: unknown; text?: unknown; links?: unknown };
      const title = typeof o.title === 'string' ? o.title.trim().slice(0, 80) : '';
      const body = typeof o.text === 'string' ? o.text.trim().slice(0, 400) : '';
      if (!title || !body) return null;
      const ids = Array.isArray(o.links)
        ? o.links
            .map((n) => list[Number(n) - 1]?.id)
            .filter((id): id is string => typeof id === 'string')
        : [];
      return { title, text: body, threadIds: Array.from(new Set(ids)) };
    })
    .filter((x): x is DreamInsight => x !== null)
    .slice(0, 3);
}

const STORE = 'nexus_dreams_v1';
const SETTINGS = 'nexus_dream_settings_v1';

export interface DreamSettings {
  enabled: boolean;
  idleMinutes: number;
}

export function loadDreams(): DreamRecord[] {
  try {
    const v = JSON.parse(window.localStorage.getItem(STORE) || '[]');
    return Array.isArray(v) ? (v as DreamRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveDreams(list: DreamRecord[]): void {
  try {
    window.localStorage.setItem(STORE, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore quota
  }
}

export function loadDreamSettings(): DreamSettings {
  try {
    const v = JSON.parse(window.localStorage.getItem(SETTINGS) || '{}') as Partial<DreamSettings>;
    return {
      enabled: v.enabled !== false,
      idleMinutes: Number.isFinite(v.idleMinutes) ? Math.min(120, Math.max(2, Number(v.idleMinutes))) : 10,
    };
  } catch {
    return { enabled: true, idleMinutes: 10 };
  }
}

export function saveDreamSettings(s: DreamSettings): void {
  try {
    window.localStorage.setItem(SETTINGS, JSON.stringify(s));
  } catch {
    // ignore
  }
}
