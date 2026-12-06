import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ChatStreamAccumulator, CloudProviders, validateCloudBaseUrl } from './core/cloudProviders';

const vault = {
  available: () => true,
  encrypt: (s: string) => Buffer.from(`enc:${Buffer.from(s).toString('hex')}`),
  decrypt: (b: Buffer) => Buffer.from(b.toString().slice(4), 'hex').toString(),
};

test('cloud: base URL rules', () => {
  assert.equal(validateCloudBaseUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1');
  assert.equal(validateCloudBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  assert.throws(() => validateCloudBaseUrl('http://example.com/v1'), /https/);
  assert.throws(() => validateCloudBaseUrl('https://user:key@example.com/v1'), /key field/);
});

test('cloud: streamed text, reasoning and split tool-call arguments are reassembled', () => {
  const acc = new ChatStreamAccumulator();
  const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  const a = ev({ choices: [{ delta: { reasoning: 'think ' } }] }) + ev({ choices: [{ delta: { content: 'Hel' } }] });
  const out = acc.push(a.slice(0, 30));
  out.push(...acc.push(a.slice(30)));
  out.push(...acc.push(ev({ choices: [{ delta: { content: 'lo' } }] })));
  acc.push(ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'get_', arguments: '{"a":' } }] } }] }));
  acc.push(ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'scene', arguments: '1}' } }] }, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n');
  assert.equal(acc.content, 'Hello');
  assert.equal(acc.reasoning, 'think ');
  assert.deepEqual(out.map((o) => o.kind), ['reasoning', 'content', 'content']);
  assert.deepEqual(acc.toolCalls(), [{ id: 'c1', name: 'get_scene', argumentsJson: '{"a":1}' }]);
  assert.equal(acc.finishReason, 'tool_calls');
  assert.throws(() => new ChatStreamAccumulator().push('data: {"error":{"message":"quota exceeded"}}\n'), /quota exceeded/);
});

test('cloud: provider keys are encrypted at rest, never returned, and used as Bearer tokens', async () => {
  const seen: Array<{ url: string; auth?: string; body?: string }> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url || '', auth: req.headers.authorization, body });
      if (req.headers.authorization !== 'Bearer sk-test-123') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        return res.end('{"error":{"message":"invalid key"}}');
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"data":[{"id":"z-model"},{"id":"a-model"}]}');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi ' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'there' }, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cloud-'));
  try {
    const cloud = new CloudProviders(dir, vault);
    const p = cloud.save({ name: 'Local test', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'sk-test-123', models: ['a-model'] });
    assert.equal(p.hasKey, true);
    assert.equal(JSON.stringify(cloud.list()).includes('sk-test-123'), false, 'key not returned');
    assert.equal(fs.readFileSync(path.join(dir, 'cloud-providers.json'), 'utf-8').includes('sk-test-123'), false, 'key not stored in plain text');
    assert.deepEqual(await cloud.listModels(p.id), ['a-model', 'z-model']);
    const tokens: string[] = [];
    const res = await cloud.streamChat({ requestId: 'r1', providerId: p.id, model: 'a-model', messages: [{ role: 'user', content: 'hi' }], tools: null, onToken: (d) => tokens.push(d) });
    assert.equal(res.content, 'Hi there');
    assert.deepEqual(tokens, ['Hi ', 'there']);
    assert.equal(JSON.parse(seen[seen.length - 1].body!).model, 'a-model');
    // Editing without a new key keeps the saved one.
    cloud.save({ id: p.id, name: 'Renamed', baseUrl: `http://127.0.0.1:${port}/v1` });
    assert.equal((await cloud.streamChat({ requestId: 'r2', providerId: p.id, model: 'a-model', messages: [], onToken: () => {} })).content, 'Hi there');
    cloud.save({ id: p.id, name: 'Renamed', baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'wrong' });
    await assert.rejects(cloud.streamChat({ requestId: 'r3', providerId: p.id, model: 'a-model', messages: [], onToken: () => {} }), /rejected the API key/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat loop: a cloud model is used without starting the local engine, tools still work', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const { DEFAULT_LLAMA_CONFIG: cfg } = await import('../src/data/nexusSeed');
  const cloudCalls: Array<{ providerId: string; model: string; tools: unknown }> = [];
  let localStarted = false;
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      llama: {
        serverStatus: async () => { localStarted = true; return { running: false }; },
        startServer: async () => { localStarted = true; return { running: false }; },
        onToken: () => () => {},
        streamChat: async () => { throw new Error('local engine must not be used'); },
      },
      web: { search: async () => ({ provider: 'x', results: [{ title: 'T', url: 'https://e.com', snippet: 's' }] }) },
      cloud: {
        streamChat: async (p: { providerId: string; model: string; tools: Array<{ function: { name: string } }> | null; messages: Array<{ role: string }> }) => {
          cloudCalls.push({ providerId: p.providerId, model: p.model, tools: p.tools?.map((t) => t.function.name) });
          if (!p.messages.some((m) => m.role === 'tool')) {
            return { content: '', reasoning: '', toolCalls: [{ id: 'c1', name: 'web_search', argumentsJson: '{"query":"x"}' }], finishReason: 'tool_calls', timings: null, firstTokenMs: 1 };
          }
          return { content: 'answer', reasoning: '', toolCalls: [], finishReason: 'stop', timings: null, firstTokenMs: 1 };
        },
      },
    },
  };
  const metas: string[] = [];
  const res = await runDesktopLlamaMcpChatLoop({
    requestId: 'r', prompt: 'news?', history: [], systemPrompt: 's', knowledgeNotes: [], styleInstructions: [], mcpServers: [],
    llamaConfig: cfg, signal: new AbortController().signal, webAccess: true,
    cloud: { providerId: 'cloud-1', providerName: 'OpenRouter', model: 'anthropic/claude-sonnet-4.6' },
    onMeta: (m) => metas.push(`${m.providerUsed}|${m.modelLabel}`), onToken: () => {}, onToolStart: () => {}, onToolResult: () => {},
  });
  assert.equal(localStarted, false, 'local engine untouched');
  assert.equal(res.reply, 'answer');
  assert.equal(cloudCalls.length, 2);
  assert.deepEqual(cloudCalls[0].tools, ['web_search', 'fetch_webpage']);
  assert.deepEqual(metas, ['cloud|anthropic/claude-sonnet-4.6 · OpenRouter']);
  delete (globalThis as unknown as { window?: unknown }).window;
});
