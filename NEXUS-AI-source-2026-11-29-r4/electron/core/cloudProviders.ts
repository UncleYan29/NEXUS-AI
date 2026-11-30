import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * Optional cloud models through OpenAI-compatible APIs (OpenRouter, Claude's compatibility
 * endpoint, OpenAI, Groq, or any custom base URL). API keys are encrypted with the OS keystore
 * (Electron safeStorage → Windows DPAPI) and never sent to the renderer.
 */
export interface CloudProviderPublic {
  id: string;
  name: string;
  baseUrl: string;
  /** Models the user chose to show in the model picker. */
  models: string[];
  hasKey: boolean;
  presetId: string | null;
}

interface CloudProviderStored extends Omit<CloudProviderPublic, 'hasKey'> {
  /** base64 of the encrypted key (or of the plain key when the OS keystore is unavailable). */
  key: string | null;
  keyEncrypted: boolean;
}

export interface CloudPreset {
  id: string;
  name: string;
  baseUrl: string;
  keyUrl: string;
  suggested: string[];
  note?: string;
}

export const CLOUD_PRESETS: CloudPreset[] = [
  {
    id: 'openrouter',
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyUrl: 'https://openrouter.ai/settings/keys',
    suggested: ['~anthropic/claude-sonnet-latest', 'anthropic/claude-sonnet-4.6', 'openai/gpt-4o-mini'],
    note: 'Hundreds of models (Claude, GPT, Gemini, Llama, DeepSeek…) with one key.',
  },
  {
    id: 'anthropic',
    name: 'Claude (Anthropic)',
    baseUrl: 'https://api.anthropic.com/v1',
    keyUrl: 'https://platform.claude.com/',
    suggested: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
    note: "Uses Claude's OpenAI-compatible endpoint (core chat features; Anthropic describes it as mainly for testing).",
  },
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyUrl: 'https://platform.openai.com/api-keys',
    suggested: ['gpt-4o-mini', 'gpt-4o'],
  },
  {
    id: 'groq',
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyUrl: 'https://console.groq.com/keys',
    suggested: [],
    note: 'Very fast open models.',
  },
];

export interface KeyVault {
  available: () => boolean;
  encrypt: (plain: string) => Buffer;
  decrypt: (data: Buffer) => string;
}

/** https only, except http for this computer (local servers such as LM Studio or Ollama). */
export function validateCloudBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    throw new Error('Enter a valid base URL, e.g. https://openrouter.ai/api/v1');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) {
    throw new Error('The base URL must use https:// (http:// is allowed only for localhost).');
  }
  if (u.username || u.password) throw new Error('Put the API key in the key field, not in the URL.');
  return u.toString().replace(/\/+$/, '');
}

export interface CloudToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

/** Incremental parser for OpenAI-style streamed chat completions. */
export class ChatStreamAccumulator {
  content = '';
  reasoning = '';
  finishReason: string | null = null;
  private calls = new Map<number, { id: string; name: string; args: string }>();
  private carry = '';

  /** Feed raw SSE text; returns the text deltas (content / reasoning) found in it. */
  push(text: string): Array<{ kind: 'content' | 'reasoning'; delta: string }> {
    const out: Array<{ kind: 'content' | 'reasoning'; delta: string }> = [];
    const lines = (this.carry + text).split(/\r?\n/);
    this.carry = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let obj: {
        error?: { message?: string };
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          finish_reason?: string | null;
        }>;
      };
      try {
        obj = JSON.parse(data);
      } catch {
        continue;
      }
      if (obj.error) throw new Error(obj.error.message || 'The cloud model returned an error.');
      const ch = obj.choices?.[0];
      if (!ch) continue;
      const d = ch.delta ?? {};
      const r = d.reasoning ?? d.reasoning_content;
      if (typeof r === 'string' && r) {
        this.reasoning += r;
        out.push({ kind: 'reasoning', delta: r });
      }
      if (typeof d.content === 'string' && d.content) {
        this.content += d.content;
        out.push({ kind: 'content', delta: d.content });
      }
      for (const tc of d.tool_calls ?? []) {
        const idx = tc.index ?? this.calls.size;
        const cur = this.calls.get(idx) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        this.calls.set(idx, cur);
      }
      if (ch.finish_reason) this.finishReason = ch.finish_reason;
    }
    return out;
  }

  toolCalls(): CloudToolCall[] {
    return Array.from(this.calls.entries())
      .sort((a, b) => a[0] - b[0])
      .filter(([, c]) => c.name)
      .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, argumentsJson: c.args || '{}' }));
  }
}

export class CloudProviders {
  private file: string;
  private aborts = new Map<string, AbortController>();

  constructor(
    userDataDir: string,
    private vault: KeyVault | null,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.file = path.join(userDataDir, 'cloud-providers.json');
  }

  private read(): CloudProviderStored[] {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      return Array.isArray(v) ? (v as CloudProviderStored[]) : [];
    } catch {
      return [];
    }
  }
  private write(list: CloudProviderStored[]): void {
    fs.writeFileSync(this.file, JSON.stringify(list, null, 2), 'utf-8');
  }

  keystoreAvailable(): boolean {
    return Boolean(this.vault?.available());
  }

  list(): CloudProviderPublic[] {
    return this.read().map(({ key, keyEncrypted: _e, ...p }) => ({ ...p, hasKey: Boolean(key) }));
  }

  save(input: { id?: string; name: string; baseUrl: string; apiKey?: string; models?: string[]; presetId?: string | null }): CloudProviderPublic {
    const name = String(input.name ?? '').trim().slice(0, 60);
    if (!name) throw new Error('Give the provider a name.');
    const baseUrl = validateCloudBaseUrl(input.baseUrl);
    const list = this.read();
    const existing = input.id ? list.find((p) => p.id === input.id) : undefined;
    const models = Array.from(
      new Set((input.models ?? existing?.models ?? []).map((m) => String(m).trim()).filter(Boolean).slice(0, 100)),
    );
    let key = existing?.key ?? null;
    let keyEncrypted = existing?.keyEncrypted ?? false;
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      const plain = input.apiKey.trim();
      if (this.vault?.available()) {
        key = this.vault.encrypt(plain).toString('base64');
        keyEncrypted = true;
      } else {
        key = Buffer.from(plain, 'utf-8').toString('base64');
        keyEncrypted = false;
      }
    }
    const rec: CloudProviderStored = {
      id: existing?.id ?? `cloud-${crypto.randomBytes(4).toString('hex')}`,
      name,
      baseUrl,
      models,
      presetId: input.presetId ?? existing?.presetId ?? null,
      key,
      keyEncrypted,
    };
    this.write(existing ? list.map((p) => (p.id === rec.id ? rec : p)) : [...list, rec]);
    const { key: k, keyEncrypted: _e, ...pub } = rec;
    return { ...pub, hasKey: Boolean(k) };
  }

  remove(id: string): boolean {
    const list = this.read();
    if (!list.some((p) => p.id === id)) return false;
    this.write(list.filter((p) => p.id !== id));
    return true;
  }

  private secret(p: CloudProviderStored): string | null {
    if (!p.key) return null;
    const buf = Buffer.from(p.key, 'base64');
    if (!p.keyEncrypted) return buf.toString('utf-8');
    if (!this.vault?.available()) throw new Error('The OS keystore is unavailable, so the saved API key cannot be read.');
    return this.vault.decrypt(buf);
  }

  private headers(p: CloudProviderStored): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const key = this.secret(p);
    if (key) h.Authorization = `Bearer ${key}`;
    if (/openrouter\.ai/i.test(p.baseUrl)) {
      h['HTTP-Referer'] = 'https://nexus-ai.local';
      h['X-Title'] = 'NEXUS AI';
    }
    return h;
  }

  private get(id: string): CloudProviderStored {
    const p = this.read().find((x) => x.id === id);
    if (!p) throw new Error('This cloud provider no longer exists.');
    return p;
  }

  /** GET {base}/models → ids, sorted. */
  async listModels(id: string): Promise<string[]> {
    const p = this.get(id);
    const r = await this.fetchImpl(`${p.baseUrl}/models`, { headers: this.headers(p), signal: AbortSignal.timeout(20_000) });
    const body = (await r.json().catch(() => ({}))) as { data?: Array<{ id?: string }>; error?: { message?: string } };
    if (!r.ok) throw new Error(body.error?.message || `The provider returned HTTP ${r.status} for its model list.`);
    return (body.data ?? [])
      .map((m) => m.id)
      .filter((x): x is string => typeof x === 'string')
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 2000);
  }

  stop(requestId: string): boolean {
    const a = this.aborts.get(requestId);
    if (!a) return false;
    a.abort();
    this.aborts.delete(requestId);
    return true;
  }

  /** Streamed chat completion with optional tools; same result shape as the local engine. */
  async streamChat(params: {
    requestId: string;
    providerId: string;
    model: string;
    messages: Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>> | null;
    temperature?: number;
    maxTokens?: number;
    onToken: (delta: string, kind: 'content' | 'reasoning') => void;
  }): Promise<{
    content: string;
    reasoning: string;
    toolCalls: CloudToolCall[];
    finishReason: string | null;
    timings: null;
    firstTokenMs: number | null;
    lens: [];
  }> {
    const p = this.get(params.providerId);
    const model = String(params.model ?? '').trim();
    if (!model) throw new Error('Choose a cloud model.');
    const abort = new AbortController();
    this.aborts.get(params.requestId)?.abort();
    this.aborts.set(params.requestId, abort);
    const started = Date.now();
    let firstTokenMs: number | null = null;
    try {
      const body: Record<string, unknown> = {
        model,
        messages: params.messages,
        stream: true,
      };
      if (params.tools && params.tools.length > 0) body.tools = params.tools;
      if (Number.isFinite(params.temperature)) body.temperature = params.temperature;
      if (Number.isFinite(params.maxTokens) && (params.maxTokens as number) > 0) body.max_tokens = params.maxTokens;
      const r = await this.fetchImpl(`${p.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...this.headers(p), Accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (!r.ok || !r.body) {
        const text = await r.text().catch(() => '');
        let msg = text.slice(0, 300);
        try {
          const j = JSON.parse(text) as { error?: { message?: string } | string };
          msg = typeof j.error === 'string' ? j.error : j.error?.message || msg;
        } catch {
          // keep text
        }
        throw new Error(
          r.status === 401 || r.status === 403
            ? `${p.name} rejected the API key (HTTP ${r.status}). Check it in Models → Cloud APIs.`
            : `${p.name} returned HTTP ${r.status}${msg ? `: ${msg}` : ''}`,
        );
      }
      const acc = new ChatStreamAccumulator();
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const ev of acc.push(dec.decode(value, { stream: true }))) {
          if (firstTokenMs === null) firstTokenMs = Date.now() - started;
          params.onToken(ev.delta, ev.kind);
        }
      }
      acc.push('\n');
      return {
        content: acc.content,
        reasoning: acc.reasoning,
        toolCalls: acc.toolCalls(),
        finishReason: acc.finishReason,
        timings: null,
        firstTokenMs,
        lens: [],
      };
    } catch (err: unknown) {
      if (abort.signal.aborted) throw new Error('Generation stopped by user.');
      throw err;
    } finally {
      if (this.aborts.get(params.requestId) === abort) this.aborts.delete(params.requestId);
    }
  }
}
