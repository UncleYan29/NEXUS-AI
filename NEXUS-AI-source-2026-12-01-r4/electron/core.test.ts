import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import {
  compareVersions,
  parseNvidiaSmiCudaVersion,
  parseReleaseAssets,
  pickRecommendedRuntime,
  RuntimeManager,
  type GhRelease,
} from './core/runtimeManager';
import { buildLlamaServerArgs, parseLlamaServerHelp } from './ipc/llama';
import { ElectronMcpController, resolveSpawnPlan } from './ipc/mcp';
import { DEFAULT_LLAMA_CONFIG } from '../src/data/nexusSeed';

// Asset names as published on github.com/ggml-org/llama.cpp/releases (nightly bNNNN builds).
const RELEASES: GhRelease[] = [
  { tag_name: 'v1.0.0', assets: [{ name: 'llama-v1.0.0-src.tar.gz', size: 1, browser_download_url: 'https://github.com/x' }] },
  {
    tag_name: 'b12380',
    assets: [
      'llama-b12380-bin-win-cpu-x64.zip',
      'llama-b12380-bin-win-cpu-arm64.zip',
      'llama-b12380-bin-win-cuda-12.4-x64.zip',
      'cudart-llama-bin-win-cuda-12.4-x64.zip',
      'llama-b12380-bin-win-cuda-13.5-x64.zip',
      'cudart-llama-bin-win-cuda-13.5-x64.zip',
      'llama-b12380-bin-win-vulkan-x64.zip',
      'llama-b12380-bin-win-sycl-x64.zip',
      'llama-b12380-bin-ubuntu-x64.tar.gz',
    ].map((name) => ({
      name,
      size: 10,
      browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/b12380/${name}`,
      digest: null,
    })),
  },
];

test('runtime: release assets are parsed into Windows x64 engine builds', () => {
  const list = parseReleaseAssets(RELEASES);
  const names = list.map((c) => `${c.variant}${c.cudaVersion ? `-${c.cudaVersion}` : ''}`).sort();
  assert.deepEqual(names, ['cpu', 'cuda-12.4', 'cuda-13.5', 'vulkan']);
  const cuda = list.find((c) => c.cudaVersion === '12.4');
  assert.equal(cuda?.cudartName, 'cudart-llama-bin-win-cuda-12.4-x64.zip');
  assert.equal(cuda?.tag, 'b12380');
});

test('runtime: picks the newest CUDA build the NVIDIA driver supports, else Vulkan/CPU', () => {
  const list = parseReleaseAssets(RELEASES);
  assert.equal(compareVersions('12.4', '13.0') < 0, true);
  assert.equal(parseNvidiaSmiCudaVersion('| NVIDIA-SMI 566.36   Driver Version: 566.36   CUDA Version: 12.7 |'), '12.7');
  assert.equal(pickRecommendedRuntime(list, { hasNvidia: true, driverCudaVersion: '12.7' })?.cudaVersion, '12.4');
  assert.equal(pickRecommendedRuntime(list, { hasNvidia: true, driverCudaVersion: '13.5' })?.cudaVersion, '13.5');
  assert.equal(pickRecommendedRuntime(list, { hasNvidia: true, driverCudaVersion: '11.8' })?.variant, 'vulkan');
  assert.equal(pickRecommendedRuntime(list, { hasNvidia: false, driverCudaVersion: null })?.variant, 'cpu');
});

test('runtime: install downloads, verifies SHA-256, extracts both zips, smoke-tests and activates', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rt-'));
  const bodies: Record<string, Buffer> = {
    'llama-b12380-bin-win-cuda-12.4-x64.zip': Buffer.from('MAIN-ZIP'),
    'cudart-llama-bin-win-cuda-12.4-x64.zip': Buffer.from('CUDART-ZIP'),
  };
  const sha = (b: Buffer) => `sha256:${crypto.createHash('sha256').update(b).digest('hex')}`;
  const releases: GhRelease[] = [
    {
      tag_name: 'b12380',
      assets: Object.entries(bodies).map(([name, b]) => ({
        name,
        size: b.length,
        digest: sha(b),
        browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/b12380/${name}`,
      })),
    },
  ];
  const extracted: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('https://api.github.com/')) return new Response(JSON.stringify(releases), { status: 200 });
    const name = url.split('/').pop()!;
    return new Response(new Uint8Array(bodies[name]), { status: 200, headers: { 'content-length': String(bodies[name].length) } });
  }) as typeof fetch;

  const rm = new RuntimeManager(dir, {
    platform: 'win32',
    fetchImpl,
    readNvidiaSmi: async () => 'CUDA Version: 12.6',
    extractZip: async (zip, dest) => {
      extracted.push(path.basename(zip));
      fs.mkdirSync(path.join(dest, 'bin'), { recursive: true });
      if (path.basename(zip).startsWith('llama-')) fs.writeFileSync(path.join(dest, 'bin', 'llama-server.exe'), 'exe');
      else fs.writeFileSync(path.join(dest, 'cudart64_12.dll'), 'dll');
    },
    probeVersion: async () => 'version: 12380 (abc123)\nbuilt with MSVC',
  });

  const candidates = await rm.listCandidates(true);
  const rec = candidates.find((c) => c.recommended)!;
  assert.equal(rec.variant, 'cuda');
  const stages: string[] = [];
  const info = await rm.install(rec, (p) => stages.push(p.stage));
  assert.deepEqual(extracted, ['llama-b12380-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip']);
  assert.ok(fs.existsSync(info.serverPath));
  assert.ok(fs.existsSync(path.join(path.dirname(info.serverPath), 'cudart64_12.dll')), 'CUDA DLLs next to the exe');
  assert.equal(info.version, '12380 (abc123)');
  assert.equal(rm.getActive()?.id, info.id);
  assert.ok(stages.includes('verifying') && stages.at(-1) === 'ready');

  // A corrupted download must be rejected and leave nothing installed.
  bodies['llama-b12380-bin-win-cuda-12.4-x64.zip'] = Buffer.from('TAMPERED');
  rm.remove(info.id);
  await assert.rejects(rm.install(rec, () => {}), /Checksum mismatch/);
  assert.equal(rm.getActive(), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('llama args: value-style --flash-attn, --jinja and automatic GPU layers', () => {
  const help =
    "-fa,   --flash-attn [on|off|auto]       set Flash Attention use\n" +
    "-ngl,  --gpu-layers, --n-gpu-layers N   max. number of layers to store in VRAM, either an exact number,\n" +
    "                                        'auto', or 'all' (default: auto)\n" +
    '--jinja, --no-jinja                     whether to use jinja template engine';
  const caps = parseLlamaServerHelp(help);
  assert.deepEqual(caps, { flashAttn: 'value', jinja: true, nglAuto: true, cvecColon: false });
  const args = buildLlamaServerArgs({
    modelPath: 'm.gguf',
    host: '127.0.0.1',
    port: 8080,
    config: { ...DEFAULT_LLAMA_CONFIG, flashAttention: true },
    gpuLayers: -1,
    caps,
  });
  assert.equal(args[args.indexOf('--flash-attn') + 1], 'auto', 'never a bare --flash-attn on current builds');
  assert.ok(args.includes('--jinja'));
  assert.ok(!args.includes('-ngl'), 'auto GPU fitting is the build default');

  const oldCaps = parseLlamaServerHelp('-fa, --flash-attn  enable Flash Attention (default: disabled)');
  assert.equal(oldCaps.flashAttn, 'bare');
  const oldArgs = buildLlamaServerArgs({
    modelPath: 'm.gguf',
    host: '127.0.0.1',
    port: 8080,
    config: DEFAULT_LLAMA_CONFIG,
    gpuLayers: -1,
    caps: oldCaps,
  });
  assert.equal(oldArgs[oldArgs.indexOf('-ngl') + 1], '999');
});

test('MCP Windows launch: .cmd shims go through cmd.exe with quoted args; unsafe args refused', () => {
  const which = (n: string) =>
    n === 'npx' ? 'C:\\Program Files\\nodejs\\npx.cmd' : n === 'uvx' ? 'C:\\Users\\me\\.local\\bin\\uvx.exe' : null;
  const npx = resolveSpawnPlan('npx', ['-y', '@modelcontextprotocol/server-filesystem', 'D:\\My Projects'], {
    platform: 'win32',
    which,
  });
  assert.equal(npx.shell, true);
  assert.equal(
    npx.file,
    '"C:\\Program Files\\nodejs\\npx.cmd" -y @modelcontextprotocol/server-filesystem "D:\\My Projects"',
  );
  const uvx = resolveSpawnPlan('uvx', ['blender-mcp'], { platform: 'win32', which });
  assert.deepEqual(uvx, { file: 'C:\\Users\\me\\.local\\bin\\uvx.exe', args: ['blender-mcp'], shell: false });
  assert.throws(() => resolveSpawnPlan('npx', ['x & calc'], { platform: 'win32', which }), /unsafe/);
  assert.throws(() => resolveSpawnPlan('nothere', [], { platform: 'win32', which }), /not found on PATH/);
  assert.deepEqual(resolveSpawnPlan('npx', ['-y'], { platform: 'linux' }), { file: 'npx', args: ['-y'], shell: false });
});

function writeScript(body: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-mcp-'));
  const file = path.join(dir, 'server.cjs');
  fs.writeFileSync(file, body);
  return file;
}

test('MCP stdio: answers server requests (roots/list, ping) and queues concurrent calls', async () => {
  // This server refuses to finish initialize until the client answers its roots/list request,
  // and its tool handles only one call at a time (like Blender's socket add-on).
  const script = writeScript(`
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let pendingInit = null; let busy = false;
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') { pendingInit = msg.id; send({ jsonrpc: '2.0', id: 'srv-1', method: 'roots/list' }); return; }
  if (msg.id === 'srv-1') { send({ jsonrpc: '2.0', id: pendingInit, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'roots-srv', version: '1' }, roots: msg.result.roots } }); send({ jsonrpc: '2.0', id: 'srv-2', method: 'ping' }); return; }
  if (msg.id === 'srv-2') return;
  if (msg.method === 'tools/list') { send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'slow', inputSchema: { type: 'object' } }] } }); return; }
  if (msg.method === 'tools/call') {
    if (busy) { send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'overlap' }] } }); return; }
    busy = true;
    setTimeout(() => { busy = false; send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'done ' + msg.params.arguments.n }] } }); }, 80);
  }
});`);
  const mcp = new ElectronMcpController();
  try {
    const st = await mcp.connectServer({
      id: 's1',
      name: 'Queue test',
      transport: 'stdio',
      endpoint: process.execPath,
      args: [script],
      cwd: path.dirname(script),
    });
    assert.equal(st.status, 'connected', st.lastError ?? '');
    const [a, b, c] = await Promise.all([
      mcp.callTool('s1', 'slow', { n: 1 }),
      mcp.callTool('s1', 'slow', { n: 2 }),
      mcp.callTool('s1', 'slow', { n: 3 }),
    ]);
    assert.deepEqual([a.contentText, b.contentText, c.contentText], ['done 1', 'done 2', 'done 3']);
  } finally {
    await mcp.shutdownAll();
    fs.rmSync(path.dirname(script), { recursive: true, force: true });
  }
});

test('MCP Streamable HTTP: reads SSE replies incrementally and surfaces JSON-RPC errors', async () => {
  const server = http.createServer((req, res) => {
    // Spec: a server without a standalone GET stream answers 405; DELETE ends the session.
    if (req.method === 'GET') return void res.writeHead(405).end();
    if (req.method === 'DELETE') return void res.writeHead(200).end();
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const rpc = JSON.parse(body);
      if (rpc.id === undefined) return void res.writeHead(202).end();
      if (rpc.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' });
        return void res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'http-srv', version: '1' } } }));
      }
      // Keep the stream open after the reply, as some servers do.
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: {} })}\n\n`);
      if (rpc.method === 'tools/list') {
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'boom', inputSchema: { type: 'object' } }] } })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32000, message: 'Actor not found' } })}\n\n`);
      }
      // never res.end()
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const mcp = new ElectronMcpController();
  try {
    const st = await mcp.connectServer({ id: 'h1', name: 'HTTP', transport: 'http', endpoint: `http://127.0.0.1:${port}/mcp` });
    assert.equal(st.status, 'connected', st.lastError ?? '');
    await assert.rejects(mcp.callTool('h1', 'boom', {}, 3000), /Actor not found/);
  } finally {
    await mcp.shutdownAll();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

test('llama config: settings saved by older versions (4096 ctx, 35 layers) are upgraded once', async () => {
  const { ElectronLlamaController } = await import('./ipc/llama');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cfg-'));
  fs.writeFileSync(path.join(dir, 'llama-config.json'), JSON.stringify({ ...DEFAULT_LLAMA_CONFIG, contextSize: 4096, gpuLayers: 35, maxTokens: 1024 }));
  const ctl = new ElectronLlamaController(dir, null);
  assert.equal(ctl.getConfig().contextSize, DEFAULT_LLAMA_CONFIG.contextSize);
  assert.equal(ctl.getConfig().gpuLayers, -1);
  assert.equal(ctl.getConfig().maxTokens, DEFAULT_LLAMA_CONFIG.maxTokens);
  // A user who later chooses 4096 on purpose keeps it.
  ctl.updateConfig({ contextSize: 4096 });
  assert.equal(new ElectronLlamaController(dir, null).getConfig().contextSize, 4096);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('chat loop: context overflow trims oldest turns and retries; clear advice when even the prompt does not fit', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const { DEFAULT_LLAMA_CONFIG: cfg } = await import('../src/data/nexusSeed');
  const sent: number[] = [];
  let limit = 4; // engine accepts at most 4 messages
  const ipcErr = (n: number) =>
    new Error(`Error invoking remote method 'llama:streamChat': Error: CONTEXT_OVERFLOW ${n * 1000} 4096`);
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      llama: {
        serverStatus: async () => ({ running: true, activeModelName: 'm', managedByNexus: true }),
        stopGeneration: async () => true,
        onToken: () => () => {},
        streamChat: async (p: { messages: unknown[] }) => {
          sent.push(p.messages.length);
          if (p.messages.length > limit) throw ipcErr(p.messages.length);
          return { content: 'ok', reasoning: '', toolCalls: [], timings: null, firstTokenMs: 1 };
        },
      },
    },
  };
  const base = {
    requestId: 'r',
    prompt: 'hi',
    systemPrompt: 'sys',
    knowledgeNotes: [],
    styleInstructions: [],
    mcpServers: [],
    llamaConfig: cfg,
    signal: new AbortController().signal,
    onMeta: () => {},
    onToken: () => {},
    onToolStart: () => {},
    onToolResult: () => {},
  };
  const history = Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `m${i}` }));
  const res = await runDesktopLlamaMcpChatLoop({ ...base, history });
  assert.equal(res.reply, 'ok');
  assert.deepEqual(sent, [12, 7, 4], 'halves the earlier turns until it fits');

  limit = 1; // even system + prompt is too big
  sent.length = 0;
  await assert.rejects(runDesktopLlamaMcpChatLoop({ ...base, history }), /set Context Size to/);
  delete (globalThis as unknown as { window?: unknown }).window;
});

test('user data: old "react-example" folder is moved to "NEXUS AI" and saved paths still resolve', async () => {
  const { migrateLegacyUserData, rebaseLegacyPath } = await import('./core/paths');
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-appdata-'));
  const oldDir = path.join(appData, 'react-example');
  fs.mkdirSync(path.join(oldDir, 'runtimes', 'b1-cuda', 'bin'), { recursive: true });
  const exe = path.join(oldDir, 'runtimes', 'b1-cuda', 'bin', 'llama-server.exe');
  fs.writeFileSync(exe, 'x');
  migrateLegacyUserData(appData, ['react-example'], 'NEXUS AI');
  assert.ok(!fs.existsSync(oldDir));
  assert.equal(rebaseLegacyPath(exe), path.join(appData, 'NEXUS AI', 'runtimes', 'b1-cuda', 'bin', 'llama-server.exe'));
  fs.rmSync(appData, { recursive: true, force: true });
});

test('llama: thinking setting is sent to the engine (off / limited / unlimited)', async () => {
  const { ElectronLlamaController } = await import('./ipc/llama');
  const bodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      bodies.push(JSON.parse(b));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-think-'));
  const ctl = new ElectronLlamaController(dir, null);
  const send = async (thinking: 'off' | 'limited' | 'on') => {
    ctl.updateConfig({ port, thinking, thinkingBudget: 1500 });
    await ctl.streamChat({ requestId: thinking, messages: [{ role: 'user', content: 'x' }], onToken: () => {} });
    return bodies.at(-1)!;
  };
  const off = await send('off');
  assert.deepEqual(off.chat_template_kwargs, { enable_thinking: false });
  assert.equal(off.thinking_budget_tokens, 0);
  assert.equal((await send('limited')).thinking_budget_tokens, 1500);
  const on = await send('on');
  assert.equal(on.thinking_budget_tokens, undefined);
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('models: a download can be cancelled and leaves no partial file', async () => {
  const { ElectronModelsController } = await import('./ipc/models');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-dl-'));
  const ctl = new ElectronModelsController(dir);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        return new Promise((r) =>
          setTimeout(() => {
            if (init?.signal?.aborted) c.error(new Error('aborted'));
            else c.enqueue(new Uint8Array(1024));
            r();
          }, 20),
        );
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-length': String(1024 * 1000) } });
  }) as typeof fetch;
  const item = {
    id: 'hf:test/model',
    provider: 'huggingface' as const,
    name: 'Test',
    author: 'a',
    modelType: 'GGUF',
    downloads: 0,
    likes: 0,
    tags: [],
    description: '',
    downloadUrl: 'https://huggingface.co/test/model/resolve/main/m.gguf',
    repoUrl: 'https://huggingface.co/test/model',
    fileName: 'm.gguf',
    sizeLabel: '1 MB',
  };
  const stages: string[] = [];
  const p = ctl.downloadModel(item, (ev) => stages.push(ev.status));
  setTimeout(() => ctl.cancelDownload(item.id), 120);
  await assert.rejects(p, /cancelled/);
  globalThis.fetch = realFetch;
  const modelDir = path.join(ctl.getModelsDir(), 'hf_test_model');
  assert.ok(!fs.existsSync(path.join(modelDir, 'm.gguf.part')) && !fs.existsSync(path.join(modelDir, 'm.gguf')));
  assert.equal(ctl.listInstalled().length, 0);
  assert.equal(stages.at(-1), 'error');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('chat loop: a reply cut off early is resumed from where it stopped (thinking off) and then acts', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const calls: Array<{ prefill?: string; thinkingOverride?: string }> = [];
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      llama: {
        serverStatus: async () => ({ running: true, activeModelName: 'm', managedByNexus: true }),
        stopGeneration: async () => true,
        onToken: () => () => {},
        streamChat: async (p: { prefill?: string; thinkingOverride?: string }) => {
          calls.push({ prefill: p.prefill, thinkingOverride: p.thinkingOverride });
          if (calls.length === 1)
            return { content: "I'll scale the cube", reasoning: 'r', lens: [], toolCalls: [], finishReason: 'length', timings: { promptTokens: 1, promptMs: 1, predictedTokens: 128, predictedMs: 1, tokensPerSecond: 50 }, firstTokenMs: 1 };
          return { content: ' now. Done.', reasoning: '', lens: [], toolCalls: [], finishReason: 'stop', timings: null, firstTokenMs: 1 };
        },
      },
    },
  };
  const res = await runDesktopLlamaMcpChatLoop({
    requestId: 'r', prompt: 'make the cube bigger', history: [], systemPrompt: 's', knowledgeNotes: [], styleInstructions: [],
    mcpServers: [], llamaConfig: DEFAULT_LLAMA_CONFIG, signal: new AbortController().signal,
    onMeta: () => {}, onToken: () => {}, onToolStart: () => {}, onToolResult: () => {},
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { prefill: "I'll scale the cube", thinkingOverride: 'off' });
  assert.equal(res.reply, "I'll scale the cube now. Done.");
  delete (globalThis as unknown as { window?: unknown }).window;
});

test('tool approval: Restricted asks for every AI tool call, Full access never asks; choice is saved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-appr-'));
  const c = new ElectronMcpController(dir);
  assert.equal(c.getApprovalMode(), 'restricted');
  assert.equal(c.needsApproval('blender', 'execute_blender_code'), true);
  c.setToolAlwaysAllowed('blender', 'get_scene_info');
  assert.equal(c.needsApproval('blender', 'get_scene_info'), false, '"Always allow" still respected');
  c.setApprovalMode('full');
  assert.equal(c.needsApproval('blender', 'execute_blender_code'), false);
  assert.equal(new ElectronMcpController(dir).getApprovalMode(), 'full', 'persists across restarts');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('MCP stdio against a server built with the official SDK: progress keeps long tools alive, list_changed refreshes tools, roots answered', async () => {
  const req = (m: string) => JSON.stringify(createRequire(path.resolve('package.json')).resolve(m));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sdk-srv-'));
  const script = path.join(dir, 'srv.cjs');
  fs.writeFileSync(
    script,
    `
const { Server } = require(${req('@modelcontextprotocol/sdk/server/index.js')});
const { StdioServerTransport } = require(${req('@modelcontextprotocol/sdk/server/stdio.js')});
const T = require(${req('@modelcontextprotocol/sdk/types.js')});
let tools = [{ name: 'render', description: 'slow job', inputSchema: { type: 'object' } }];
const server = new Server({ name: 'sdk-srv', version: '1' }, { capabilities: { tools: { listChanged: true } } });
server.setRequestHandler(T.ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(T.CallToolRequestSchema, async (r, extra) => {
  if (r.params.name === 'roots') {
    const res = await server.listRoots();
    return { content: [{ type: 'text', text: res.roots.map((x) => x.name).join(',') }] };
  }
  const token = r.params._meta && r.params._meta.progressToken;
  for (let i = 1; i <= 6; i++) {
    await new Promise((ok) => setTimeout(ok, 250));
    if (token !== undefined) await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: i, total: 6 } });
  }
  tools = [...tools, { name: 'roots', inputSchema: { type: 'object' } }];
  await server.sendToolListChanged();
  return { content: [{ type: 'text', text: 'rendered' }] };
});
server.connect(new StdioServerTransport());
`,
  );
  const mcp = new ElectronMcpController();
  try {
    const st = await mcp.connectServer({ id: 'sdk', name: 'SDK', transport: 'stdio', endpoint: process.execPath, args: [script], cwd: dir });
    assert.equal(st.status, 'connected', st.lastError ?? '');
    assert.deepEqual(st.tools.map((t) => t.name), ['render']);
    // 1.5 s job with a 600 ms timeout: progress notifications reset the timer.
    const r = await mcp.callTool('sdk', 'render', {}, 600);
    assert.equal(r.contentText, 'rendered');
    for (let i = 0; i < 40 && mcp.getStatus('sdk')!.tools.length < 2; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.deepEqual(mcp.getStatus('sdk')!.tools.map((t) => t.name), ['render', 'roots']);
    const roots = await mcp.callTool('sdk', 'roots', {});
    assert.equal(roots.contentText, path.basename(dir));
    await mcp.disconnectServer('sdk');
    assert.equal(mcp.getStatus('sdk'), null);
  } finally {
    await mcp.shutdownAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('chat loop: changing the context size reloads the loaded model with the new size', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const { DEFAULT_LLAMA_CONFIG: cfg } = await import('../src/data/nexusSeed');
  const starts: Array<{ modelPath: string; ctx?: number }> = [];
  let requested = 16384;
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      llama: {
        serverStatus: async () => ({ running: true, managedByNexus: true, activeModelName: 'm.gguf', activeModelPath: 'D:/m.gguf', requestedContextSize: requested }),
        startServer: async (p: { modelPath: string; config?: { contextSize?: number } }) => {
          starts.push({ modelPath: p.modelPath, ctx: p.config?.contextSize });
          requested = p.config?.contextSize ?? requested;
          return { running: true, managedByNexus: true, activeModelName: 'm.gguf', activeModelPath: p.modelPath, requestedContextSize: requested };
        },
        stopGeneration: async () => true,
        onToken: () => () => {},
        streamChat: async () => ({ content: 'ok', reasoning: '', toolCalls: [], timings: null, firstTokenMs: 1 }),
      },
    },
  };
  const base = {
    requestId: 'r', prompt: 'hi', history: [], systemPrompt: 's', knowledgeNotes: [], styleInstructions: [], mcpServers: [],
    signal: new AbortController().signal, onMeta: () => {}, onToken: () => {}, onToolStart: () => {}, onToolResult: () => {},
  };
  await runDesktopLlamaMcpChatLoop({ ...base, llamaConfig: { ...cfg, contextSize: 16384 } });
  assert.equal(starts.length, 0, 'same size: no reload');
  await runDesktopLlamaMcpChatLoop({ ...base, llamaConfig: { ...cfg, contextSize: 32768 } });
  assert.deepEqual(starts, [{ modelPath: 'D:/m.gguf', ctx: 32768 }], 'reloads the same model with 32K');
  await runDesktopLlamaMcpChatLoop({ ...base, llamaConfig: { ...cfg, contextSize: 32768 } });
  assert.equal(starts.length, 1, 'no reload once applied');
  delete (globalThis as unknown as { window?: unknown }).window;
});

test('mind sliders: contrast pairs, prompt-file escaping, engine args in both formats, store', async () => {
  const m = await import('./core/mindSliders');
  const pairs = m.buildContrastPairs('warm and poetic', 'cold and technical');
  assert.ok(pairs.length >= 8);
  assert.equal(pairs[0].positive.user, pairs[0].negative.user, 'same question on both sides');
  assert.match(pairs[0].positive.system, /warm and poetic/);
  assert.match(pairs[0].negative.system, /cold and technical/);
  assert.equal(m.escapeForPromptFile('a\nb\\c'), 'a\\nb\\\\c');
  assert.deepEqual(m.controlVectorArgs([{ file: 'a.gguf', scale: 0.5 }, { file: 'b.gguf', scale: 0 }, { file: 'c.gguf', scale: -1 }], true), ['--control-vector-scaled', 'a.gguf:0.5,c.gguf:-1']);
  assert.deepEqual(m.controlVectorArgs([{ file: 'a.gguf', scale: 0.5 }], false), ['--control-vector-scaled', 'a.gguf', '0.5']);
  assert.deepEqual(m.parseGeneratorProgress('Evaluating prompt[3/16]: "x" - "y" (40 tokens)'), { done: 3, total: 16 });
  assert.equal(m.clampScale(9), 2);
  assert.equal(parseLlamaServerHelp('--control-vector-scaled FNAME:SCALE,...').cvecColon, true);
  assert.equal(parseLlamaServerHelp('--control-vector-scaled FNAME SCALE').cvecColon, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-mind-'));
  const store = new m.MindSliderStore(dir);
  const { id, file } = store.newVectorPath();
  fs.writeFileSync(file, 'x');
  store.add({ id, name: 'Warmth', positive: 'w', negative: 'c', modelPath: '/m/model.gguf', file, scale: 0.5, createdAt: '' });
  assert.equal(store.list('/m/model.gguf').length, 1);
  assert.equal(store.list('/m/other.gguf').length, 0, 'vectors are per model');
  store.setScale(id, 0);
  assert.deepEqual(store.activeVectors('/m/model.gguf'), [], 'zero strength is not loaded');
  store.remove(id);
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('chat loop + skills: active skill adds instructions and limits MCP servers; load_skill works when tools are on', async () => {
  const { runDesktopLlamaMcpChatLoop } = await import('../src/utils/electronBridge');
  const { DEFAULT_LLAMA_CONFIG: cfg } = await import('../src/data/nexusSeed');
  const { BUILTIN_SKILLS } = await import('../src/utils/skills');
  const calls: Array<{ messages: Array<{ role: string; content: string }>; tools: Array<{ function: { name: string } }> | null }> = [];
  const connected: string[] = [];
  let step = 0;
  (globalThis as unknown as { window: unknown }).window = {
    nexusElectron: {
      isElectron: true,
      mcp: {
        connect: async (srv: { id: string }) => {
          connected.push(srv.id);
          return { status: 'connected', tools: [{ name: `${srv.id}_tool`, inputSchema: { type: 'object' } }] };
        },
      },
      llama: {
        serverStatus: async () => ({ running: true, managedByNexus: true, activeModelName: 'm' }),
        stopGeneration: async () => true,
        onToken: () => () => {},
        streamChat: async (p: { messages: Array<{ role: string; content: string }>; tools: Array<{ function: { name: string } }> | null }) => {
          calls.push({ messages: JSON.parse(JSON.stringify(p.messages)), tools: p.tools });
          step += 1;
          if (step === 1 && p.tools?.some((t) => t.function.name === 'load_skill')) {
            return { content: '', reasoning: '', toolCalls: [{ id: 'c1', name: 'load_skill', argumentsJson: '{"name":"summary"}' }], timings: null, firstTokenMs: 1 };
          }
          return { content: 'done', reasoning: '', toolCalls: [], timings: null, firstTokenMs: 1 };
        },
      },
    },
  };
  const servers = ['blender', 'unreal'].map((id) => ({ id, name: id, transport: 'stdio', endpoint: id, status: 'standby', enabled: true }));
  const base = {
    requestId: 'r', prompt: 'make a cube', history: [], systemPrompt: 'sys', knowledgeNotes: [], styleInstructions: [],
    mcpServers: servers as never, llamaConfig: cfg, signal: new AbortController().signal,
    onMeta: () => {}, onToken: () => {}, onToolStart: () => {}, onToolResult: () => {},
  };
  const blender = { ...BUILTIN_SKILLS[0], allowedServerIds: ['blender'] };
  await runDesktopLlamaMcpChatLoop({ ...base, activeSkill: blender, availableSkills: BUILTIN_SKILLS });
  assert.deepEqual(connected, ['blender'], 'only the skill’s server is used');
  assert.match(calls[0].messages[0].content, /Active skill: Blender Scene Builder/);
  assert.ok(!calls[0].tools?.some((t) => t.function.name === 'load_skill'), 'no load_skill while a skill is active');

  calls.length = 0; connected.length = 0; step = 0;
  const res = await runDesktopLlamaMcpChatLoop({ ...base, availableSkills: BUILTIN_SKILLS });
  assert.ok(calls[0].tools?.some((t) => t.function.name === 'load_skill'), 'load_skill offered with tools');
  assert.match(calls[0].messages[0].content, /- summary: /, 'one-line skill list in the system prompt');
  const toolMsg = calls[1].messages.find((m) => m.role === 'tool');
  assert.match(String(toolMsg?.content), /Active skill: Summarizer/, 'load_skill returns the instructions');
  assert.equal(res.reply, 'done');
  delete (globalThis as unknown as { window?: unknown }).window;
});

test('runtime: when the GitHub API fails, builds are found from the public release pages', async () => {
  const { RuntimeManager, parseReleaseFeedTags, parseExpandedAssetsHtml } = await import('./core/runtimeManager');
  const atom = '<feed><entry><link href="https://github.com/ggml-org/llama.cpp/releases/tag/v1.0.0"/></entry><entry><link href="https://github.com/ggml-org/llama.cpp/releases/tag/b12380"/></entry></feed>';
  assert.deepEqual(parseReleaseFeedTags(atom), ['v1.0.0', 'b12380']);
  const html = (tag: string, names: string[]) => names.map((n) => `<a href="/ggml-org/llama.cpp/releases/download/${tag}/${n}">${n}</a>`).join('');
  const b = ['llama-b12380-bin-win-cuda-12.4-x64.zip', 'cudart-llama-bin-win-cuda-12.4-x64.zip', 'llama-b12380-bin-win-vulkan-x64.zip', 'llama-b12380-bin-win-cpu-x64.zip'];
  assert.equal(parseExpandedAssetsHtml(html('b12380', b), 'ggml-org/llama.cpp', 'b12380').length, 4);
  const pages: Record<string, string> = {
    'https://github.com/ggml-org/llama.cpp/releases.atom': atom,
    'https://github.com/ggml-org/llama.cpp/releases/expanded_assets/v1.0.0': '<a href="/ggml-org/llama.cpp/releases/download/v1.0.0/nightly-tag.txt">x</a>',
    'https://github.com/ggml-org/llama.cpp/releases/expanded_assets/b12380': html('b12380', b),
  };
  const fetchImpl = (async (url: string) => {
    if (url.startsWith('https://api.github.com')) return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
    const body = pages[url];
    return body ? new Response(body, { status: 200 }) : new Response('nf', { status: 404 });
  }) as unknown as typeof fetch;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-rt-'));
  const rm = new RuntimeManager(dir, { fetchImpl, platform: 'win32', readNvidiaSmi: async () => 'NVIDIA-SMI 560.00  Driver Version: 560.00  CUDA Version: 12.6' });
  const list = await rm.listCandidates(true);
  assert.equal(list[0].tag, 'b12380');
  const rec = list.find((c) => c.recommended)!;
  assert.equal(rec.variant, 'cuda');
  assert.equal(rec.cudaVersion, '12.4');
  assert.match(rec.assetUrl, /^https:\/\/github\.com\/ggml-org\/llama\.cpp\/releases\/download\/b12380\//);
  fs.rmSync(dir, { recursive: true, force: true });
});
