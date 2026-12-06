import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertPublicUrl,
  htmlToText,
  isDuckDuckGoChallenge,
  parseDuckDuckGoHtml,
  unwrapDuckDuckGoHref,
  WebAccess,
} from './core/webAccess';

const DDG_HTML = `
<div class="serp__results"><div id="links" class="results">
  <div class="result results_links results_links_deep result--ad">
    <a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x">Sponsored</a>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <div class="links_main links_deep result__body">
      <h2 class="result__title">
        <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fggml-org%2Fllama.cpp&amp;rut=abc">ggml-org/<b>llama.cpp</b>: LLM inference in C/C++</a>
      </h2>
      <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">The main goal of <b>llama.cpp</b> is to enable LLM inference &amp; more.</a>
    </div>
  </div>
  <div class="result results_links results_links_deep web-result ">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://en.wikipedia.org/wiki/Llama_(language_model)">Llama (language model) - Wikipedia</a></h2>
    <a class="result__snippet">Llama is a family of large language models&#x27; text.</a>
  </div>
</div></div>`;

const LITE_HTML = `<table>
<tr><td><a rel="nofollow" href="https://example.org/page" class='result-link'>Example page</a></td></tr>
<tr><td class="result-snippet">An example snippet</td></tr>
</table>`;

test('web: DuckDuckGo results are parsed, unwrapped and ads skipped', () => {
  const r = parseDuckDuckGoHtml(DDG_HTML);
  assert.equal(r.length, 2);
  assert.deepEqual(r[0], {
    url: 'https://github.com/ggml-org/llama.cpp',
    title: 'ggml-org/ llama.cpp : LLM inference in C/C++',
    snippet: 'The main goal of llama.cpp is to enable LLM inference & more.',
  });
  assert.equal(r[1].snippet, "Llama is a family of large language models' text.");
  assert.equal(unwrapDuckDuckGoHref('//duckduckgo.com/y.js?ad=1'), null);
  assert.equal(isDuckDuckGoChallenge('<div class="anomaly-modal">'), true);
});

test('web: page text extraction keeps structure and drops scripts and menus', () => {
  const { title, text } = htmlToText(
    '<html><head><title>T &amp; X</title><script>evil()</script></head><body><nav>menu</nav><h1>Head</h1><p>One<br>Two</p><ul><li>a</li><li>b</li></ul><footer>f</footer></body></html>',
  );
  assert.equal(title, 'T & X');
  assert.equal(text, 'Head\nOne\nTwo\n• a\n• b');
});

test('web: the AI cannot open local-network addresses', async () => {
  const lookup = (async (host: string) =>
    host === 'intranet.example' ? [{ address: '192.168.1.5', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]) as never;
  await assert.rejects(assertPublicUrl('http://127.0.0.1:8080/', lookup), /blocked/);
  await assert.rejects(assertPublicUrl('http://localhost/', lookup), /blocked/);
  await assert.rejects(assertPublicUrl('http://intranet.example/', lookup), /blocked/);
  await assert.rejects(assertPublicUrl('file:///C:/secret.txt', lookup), /http/);
  assert.equal((await assertPublicUrl('https://example.com/a', lookup)).hostname, 'example.com');
});

test('web: search uses DuckDuckGo by default and Brave when a key is set; redirects to LAN are refused', async () => {
  const lookup = (async (host: string) =>
    host === 'evil.example' ? [{ address: '10.0.0.1', family: 4 }] : [{ address: '93.184.216.34', family: 4 }]) as never;
  const calls: string[] = [];
  const fetchImpl = (async (u: string | URL | Request) => {
    const url = String(u);
    calls.push(url);
    if (url.includes('duckduckgo')) return new Response(DDG_HTML, { status: 200, headers: { 'content-type': 'text/html' } });
    if (url.includes('brave.com'))
      return new Response(JSON.stringify({ web: { results: [{ title: 'B', url: 'https://b.example', description: 'd' }] } }), { status: 200 });
    if (url.includes('redirect.example')) return new Response('', { status: 302, headers: { location: 'http://evil.example/' } });
    return new Response('<title>P</title><p>Hello</p>', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const web = new WebAccess({ fetchImpl, lookup });
  const ddg = await web.search('llama.cpp');
  assert.equal(ddg.provider, 'DuckDuckGo');
  assert.equal(ddg.results.length, 2);
  web.braveApiKey = 'k';
  const brave = await web.search('x');
  assert.equal(brave.provider, 'Brave Search');
  assert.equal(brave.results[0].url, 'https://b.example');
  const page = await web.fetchPage('https://site.example/');
  assert.equal(page.title, 'P');
  assert.equal(page.text, 'Hello');
  await assert.rejects(web.fetchPage('https://redirect.example/'), /blocked/);
});

test('chat loop: with Internet access on, the model can search and the result reaches it', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const { DEFAULT_LLAMA_CONFIG } = await import('../src/data/nexusSeed');
  let step = 0;
  let seenToolResult = '';
  let offeredTools: string[] = [];
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      llama: {
        serverStatus: async () => ({ running: true, activeModelName: 'm', managedByNexus: true }),
        stopGeneration: async () => true,
        onToken: () => () => {},
        streamChat: async (p: { messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }) => {
          step++;
          if (step === 1) {
            offeredTools = (p.tools ?? []).map((t) => t.function.name);
            return { content: '', reasoning: '', lens: [], timings: null, firstTokenMs: 1, toolCalls: [{ id: 'c1', name: 'web_search', argumentsJson: '{"query":"llama.cpp latest"}' }] };
          }
          seenToolResult = p.messages.at(-1)!.content;
          return { content: 'Answer [source](https://github.com/ggml-org/llama.cpp)', reasoning: '', lens: [], timings: null, firstTokenMs: 1, toolCalls: [] };
        },
      },
      web: {
        search: async () => ({ provider: 'DuckDuckGo', results: [{ title: 'llama.cpp', url: 'https://github.com/ggml-org/llama.cpp', snippet: 's' }] }),
        fetch: async () => ({ url: '', title: '', text: '', truncated: false }),
      },
    },
  };
  const res = await runDesktopLlamaMcpChatLoop({
    requestId: 'r', prompt: 'latest llama.cpp?', history: [], systemPrompt: 's', knowledgeNotes: [], styleInstructions: [],
    mcpServers: [], llamaConfig: DEFAULT_LLAMA_CONFIG, signal: new AbortController().signal,
    onMeta: () => {}, onToken: () => {}, onToolStart: () => {}, onToolResult: () => {}, webAccess: true,
  });
  assert.deepEqual(offeredTools, ['web_search', 'fetch_webpage']);
  assert.match(seenToolResult, /github\.com\/ggml-org\/llama\.cpp/);
  assert.equal(res.toolCalls[0].serverName, 'Internet');
  assert.equal(res.toolCalls[0].status, 'success');
  delete (globalThis as unknown as { window?: unknown }).window;
});

test('keyless search: cached, one at a time, and backs off after a bot check instead of retrying', async () => {
  let calls = 0;
  let challenge = false;
  const fetchImpl = (async () => {
    calls += 1;
    const html = challenge
      ? '<div class="anomaly-modal">bots use DuckDuckGo too</div>'
      : '<div class="result results_links"><a class="result__a" href="https://example.com/a">A</a><a class="result__snippet">snip</a></div>';
    return new Response(html, { status: 200 });
  }) as unknown as typeof fetch;
  const web = new WebAccess({ fetchImpl, minGapMs: 50 });
  const [a, b] = await Promise.all([web.search('blender bmesh'), web.search('blender bmesh')]);
  assert.equal(a.results[0].url, 'https://example.com/a');
  assert.deepEqual(a, b);
  assert.equal(calls, 1, 'same query served from cache');
  challenge = true;
  await assert.rejects(web.search('other query'), /refusing automated searches.*Tavily/s);
  const before = calls;
  await assert.rejects(web.search('third query'), /slow down.*min/s);
  assert.equal(calls, before, 'no request sent while backing off');
});

test('Tavily is used first with the key in the Authorization header; when its credits run out DuckDuckGo is the backup', async () => {
  const calls: Array<{ url: string; auth?: string; body?: string }> = [];
  let tavilyStatus = 200;
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(url), auth: headers.Authorization, body: init.body as string });
    if (String(url).startsWith('https://api.tavily.com/search')) {
      if (tavilyStatus !== 200) return new Response('{}', { status: tavilyStatus });
      return new Response(JSON.stringify({ results: [{ title: 'Blender bmesh', url: 'https://docs.blender.org/api/current/bmesh.html', content: 'BMesh module' }, { title: 'bad', url: 'javascript:alert(1)', content: '' }] }), { status: 200 });
    }
    return new Response('<div class="result results_links"><a class="result__a" href="https://example.com/d">D</a></div>', { status: 200 });
  }) as unknown as typeof fetch;
  const web = new WebAccess({ fetchImpl, tavilyApiKey: 'tvly-test123456', minGapMs: 1 });
  const r = await web.search('blender bmesh', 3);
  assert.equal(r.provider, 'Tavily');
  assert.deepEqual(r.results.map((x) => x.url), ['https://docs.blender.org/api/current/bmesh.html']);
  assert.equal(calls[0].auth, 'Bearer tvly-test123456');
  assert.deepEqual(JSON.parse(calls[0].body!), { query: 'blender bmesh', max_results: 3, search_depth: 'basic', include_answer: false });
  tavilyStatus = 432;
  const b = await web.search('unreal mcp', 3);
  assert.equal(b.provider, 'DuckDuckGo');
  tavilyStatus = 401;
  web.tavilyApiKey = 'tvly-bad12345678';
  // DuckDuckGo result for this query is cached? use a new query
  const c = await web.search('another query', 3);
  assert.equal(c.provider, 'DuckDuckGo');
});
