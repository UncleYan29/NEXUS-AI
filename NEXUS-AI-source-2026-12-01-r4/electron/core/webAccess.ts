/**
 * Internet access for the local AI: web search + reading web pages.
 *
 * Runs in the main process only, and only when the user turns "Internet access" on.
 * Search providers:
 *   - DuckDuckGo HTML pages (default, no account or key; unofficial, so it can break or be rate-limited)
 *   - Brave Search API (optional, more reliable; needs the user's own free API key)
 * Page reading blocks local / private network addresses so a model can't be used to probe the LAN.
 */
import dns from 'dns/promises';
import net from 'net';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebPage {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 NEXUS-AI/2.4.7';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  copy: '©',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

function stripTags(s: string): string {
  return decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo wraps result links as //duckduckgo.com/l/?uddg=<encoded target>. */
export function unwrapDuckDuckGoHref(href: string): string | null {
  const h = decodeEntities(href.trim());
  try {
    const u = new URL(h.startsWith('//') ? `https:${h}` : h, 'https://duckduckgo.com');
    if (/duckduckgo\.com$/i.test(u.hostname) && u.pathname.startsWith('/l/')) {
      const target = u.searchParams.get('uddg');
      return target ? decodeURIComponent(target) : null;
    }
    if (/duckduckgo\.com$/i.test(u.hostname) && u.pathname.startsWith('/y.js')) return null; // ads
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Parse results from html.duckduckgo.com (and the lite.duckduckgo.com fallback layout). */
export function parseDuckDuckGoHtml(html: string, max = 8): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();
  const push = (href: string, titleHtml: string, snippetHtml: string) => {
    const url = unwrapDuckDuckGoHref(href);
    if (!url || seen.has(url)) return;
    seen.add(url);
    results.push({ url, title: stripTags(titleHtml), snippet: stripTags(snippetHtml) });
  };

  // Standard layout: <a class="result__a" href="...">Title</a> … <a|div class="result__snippet">…</a|div>
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/i).slice(1);
  for (const block of blocks) {
    if (/result--ad\b/.test(block.slice(0, 200))) continue;
    const a = /<a[^>]+class="[^"]*\bresult__a\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block)
      ?? /<a[^>]+href="([^"]+)"[^>]*class="[^"]*\bresult__a\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!a) continue;
    const sn = /class="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td)>/i.exec(block);
    push(a[1], a[2], sn ? sn[1] : '');
    if (results.length >= max) return results;
  }

  if (results.length === 0) {
    // Lite layout: <a class="result-link" href="…">Title</a> … <td class="result-snippet">…</td>
    const linkRe = /<a[^>]+(?:class="result-link"[^>]*href="([^"]+)"|href="([^"]+)"[^>]*class="result-link")[^>]*>([\s\S]*?)<\/a>/gi;
    const snippets = Array.from(html.matchAll(/<td[^>]+class="result-snippet"[^>]*>([\s\S]*?)<\/td>/gi)).map((m) => m[1]);
    let i = 0;
    for (const m of html.matchAll(linkRe)) {
      push(m[1] || m[2], m[3], snippets[i++] ?? '');
      if (results.length >= max) break;
    }
  }
  return results;
}

export function isDuckDuckGoChallenge(html: string): boolean {
  return /anomaly-modal|bots use DuckDuckGo too|challenge-form/i.test(html);
}

/** Turn an HTML page into readable plain text (headings, paragraphs and list items kept on their own lines). */
export function htmlToText(html: string): { title: string; text: string } {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  let body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  body = body
    .replace(/<(script|style|noscript|svg|iframe|template|head|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|blockquote|pre|header)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ')
    .replace(/<h([1-6])[^>]*>/gi, '\n\n');
  const text = decodeEntities(body.replace(/<[^>]+>/g, ' '))
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n');
  return { title, text };
}

function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
}

/** Only public http(s) sites may be read by the model. */
export async function assertPublicUrl(raw: string, lookup = dns.lookup): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Not a valid URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https pages can be opened.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal|.*\.lan)$/i.test(host)) throw new Error('Local network addresses are blocked.');
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if ((addrs as Array<{ address: string }>).some((a) => isPrivateAddress(a.address))) {
    throw new Error('Local network addresses are blocked.');
  }
  return u;
}

export interface WebAccessOptions {
  braveApiKey?: string | null;
  tavilyApiKey?: string | null;
  /** Minimum gap between two keyless searches (ms); bursts are what trigger DuckDuckGo's bot check. */
  minGapMs?: number;
  fetchImpl?: typeof fetch;
  lookup?: typeof dns.lookup;
}

export class WebAccess {
  private fetchImpl: typeof fetch;
  private lookup: typeof dns.lookup;
  braveApiKey: string | null;
  tavilyApiKey: string | null;
  private minGapMs: number;
  private cache = new Map<string, { at: number; value: { provider: string; results: WebSearchResult[] } }>();
  private queue: Promise<unknown> = Promise.resolve();
  private inflight = new Map<string, Promise<{ provider: string; results: WebSearchResult[] }>>();
  private lastKeyless = 0;
  /** After DuckDuckGo asks for a bot check, don't keep hitting it: it only makes the block longer. */
  private ddgBlockedUntil = 0;

  constructor(opts: WebAccessOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.lookup = opts.lookup ?? dns.lookup;
    this.braveApiKey = opts.braveApiKey ?? null;
    this.tavilyApiKey = opts.tavilyApiKey ?? null;
    this.minGapMs = opts.minGapMs ?? 1200;
  }

  /** Keyless searches run one at a time with a short gap, results cached for 15 minutes. */
  /** Tavily Search API (search built for AI agents). https://docs.tavily.com */
  private async searchTavily(q: string, n: number): Promise<{ provider: string; results: WebSearchResult[] }> {
    const resp = await this.fetchImpl('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${this.tavilyApiKey}` },
      body: JSON.stringify({ query: q, max_results: n, search_depth: 'basic', include_answer: false }),
      signal: AbortSignal.timeout(20_000),
    });
    if (resp.status === 401 || resp.status === 403) throw new Error('Tavily did not accept the API key (Settings → Internet access).');
    if (resp.status === 429) throw new Error('Tavily rate limit reached; try again in a minute.');
    if (resp.status === 432 || resp.status === 433) throw new Error('The free Tavily credits for this month are used up (they reset on the 1st).');
    if (!resp.ok) throw new Error(`Tavily returned HTTP ${resp.status}.`);
    const j = (await resp.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
    const results = (j.results ?? [])
      .filter((r) => typeof r.url === 'string' && /^https?:/i.test(r.url))
      .slice(0, n)
      .map((r) => ({ title: stripTags(r.title ?? ''), url: r.url!, snippet: stripTags(r.content ?? '').slice(0, 600) }));
    return { provider: 'Tavily', results };
  }

  private keyless(q: string, n: number): Promise<{ provider: string; results: WebSearchResult[] }> {
    const key = `${n}|${q.toLowerCase()}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < 15 * 60_000) return Promise.resolve(hit.value);
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const run = this.queue.catch(() => undefined).then(async () => {
      const wait = this.lastKeyless + this.minGapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        const value = await this.keylessNow(q, n);
        this.cache.set(key, { at: Date.now(), value });
        if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value as string);
        return value;
      } finally {
        this.lastKeyless = Date.now();
      }
    });
    this.queue = run;
    this.inflight.set(key, run);
    void run.finally(() => this.inflight.delete(key)).catch(() => undefined);
    return run;
  }

  private async keylessNow(q: string, n: number): Promise<{ provider: string; results: WebSearchResult[] }> {
    const advice =
      'For reliable search add a free Tavily API key in Settings → Internet access (1,000 searches a month, no card), or try again in a few minutes.';
    if (Date.now() < this.ddgBlockedUntil) {
      const mins = Math.max(1, Math.ceil((this.ddgBlockedUntil - Date.now()) / 60_000));
      throw new Error(`DuckDuckGo asked NEXUS to slow down; searching again in about ${mins} min. ${advice}`);
    }
    const resp = await this.fetchImpl('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Accept: 'text/html' },
      body: `q=${encodeURIComponent(q)}`,
      signal: AbortSignal.timeout(15_000),
    });
    const html = await resp.text();
    if (!resp.ok || isDuckDuckGoChallenge(html)) {
      // Back off instead of retrying: repeated requests while blocked keep the block going.
      this.ddgBlockedUntil = Date.now() + 3 * 60_000;
      throw new Error(`DuckDuckGo is refusing automated searches for now. ${advice}`);
    }
    return { provider: 'DuckDuckGo', results: parseDuckDuckGoHtml(html, n) };
  }


  async search(query: string, max = 6): Promise<{ provider: string; results: WebSearchResult[] }> {
    const q = query.trim().slice(0, 400);
    if (!q) throw new Error('Empty search query.');
    const n = Math.min(Math.max(1, max), 10);

    // Providers with your own key come first; if one fails (limit reached, key revoked) the next is tried.
    const problems: string[] = [];
    if (this.tavilyApiKey) {
      try {
        return await this.searchTavily(q, n);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
        if (!this.braveApiKey) {
          // Fall back to DuckDuckGo, but keep the Tavily reason in the message if that fails too.
          try {
            return await this.keyless(q, n);
          } catch (ddgErr) {
            throw new Error(`${problems[0]} DuckDuckGo fallback: ${ddgErr instanceof Error ? ddgErr.message.split('. ')[0] : ddgErr}.`);
          }
        }
      }
    }

    if (this.braveApiKey) {
      const resp = await this.fetchImpl(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${n}`,
        {
          headers: { Accept: 'application/json', 'X-Subscription-Token': this.braveApiKey },
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!resp.ok) throw new Error(`Brave Search returned HTTP ${resp.status}. Check your API key in Settings.`);
      const j = (await resp.json()) as { web?: { results?: Array<{ title?: string; url?: string; description?: string }> } };
      const results = (j.web?.results ?? [])
        .filter((r) => r.url)
        .slice(0, n)
        .map((r) => ({ title: stripTags(r.title ?? ''), url: r.url!, snippet: stripTags(r.description ?? '') }));
      return { provider: 'Brave Search', results };
    }

    return this.keyless(q, n);
  }

  async fetchPage(rawUrl: string, maxChars = 12_000): Promise<WebPage> {
    let url = await assertPublicUrl(rawUrl, this.lookup);
    let resp: Response | null = null;
    // Follow redirects manually so every hop is checked against the local-network block.
    for (let hop = 0; hop < 5; hop++) {
      resp = await this.fetchImpl(url.toString(), {
        redirect: 'manual',
        headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
        signal: AbortSignal.timeout(20_000),
      });
      const loc = resp.status >= 300 && resp.status < 400 ? resp.headers.get('location') : null;
      if (!loc) break;
      url = await assertPublicUrl(new URL(loc, url).toString(), this.lookup);
    }
    if (!resp || !resp.ok) throw new Error(`The page returned HTTP ${resp?.status ?? '?'}.`);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    if (!/text\/|html|xml|json/.test(ct)) throw new Error(`Can't read this kind of content (${ct || 'unknown type'}).`);

    // Read at most 3 MB.
    const reader = resp.body?.getReader();
    let raw = '';
    if (reader) {
      const dec = new TextDecoder();
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        raw += dec.decode(value, { stream: true });
        if (total > 3 * 1024 * 1024) {
          await reader.cancel().catch(() => undefined);
          break;
        }
      }
    }
    const { title, text } = /html|xml/.test(ct) ? htmlToText(raw) : { title: '', text: raw.trim() };
    const truncated = text.length > maxChars;
    return { url: url.toString(), title, text: truncated ? `${text.slice(0, maxChars)}…` : text, truncated };
  }
}
