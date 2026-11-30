import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { mcpManager } from './mcpManager';
import { llamaManager } from './llamaManager';
import { runChatOrchestration } from './chatOrchestrator';
import { inspectGgufFile } from './modelHub';

function createTempStdioMcpScript(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-mcp-test-'));
  const scriptPath = path.join(dir, 'mcp-echo.mjs');
  const script = `
import readline from 'readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined || req.id === null) return;
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'test-stdio-mcp', version: '1.0.0' } }
    }) + '\\n');
  } else if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'blender_get_scene_info',
            description: 'Return active 3D scene summary and object count.',
            inputSchema: {
              type: 'object',
              properties: { filter: { type: 'string', description: 'Optional object filter' } }
            }
          }
        ]
      }
    }) + '\\n');
  } else if (req.method === 'tools/call') {
    const args = req.params?.arguments || {};
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify({ objects: ['CyberTower', 'HoloCar'], filter: args.filter || 'all' }) }]
      }
    }) + '\\n');
  } else {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      error: { code: -32601, message: 'Method not found' }
    }) + '\\n');
  }
});
`;
  fs.writeFileSync(scriptPath, script, 'utf-8');
  return scriptPath;
}

test('mcpManager connects to real stdio MCP server, discovers tools, executes tools/call, and terminates cleanly', async () => {
  const scriptPath = createTempStdioMcpScript();
  const serverId = 'test-stdio-1';
  try {
    const state = await mcpManager.connectServer({
      id: serverId,
      name: 'Test Blender stdio MCP',
      transport: 'stdio',
      endpoint: process.execPath,
      args: [scriptPath],
    });

    assert.equal(state.status, 'connected');
    assert.ok(typeof state.pid === 'number' && state.pid > 0);
    assert.equal(state.tools.length, 1);
    assert.equal(state.tools[0].name, 'blender_get_scene_info');

    const callResult = await mcpManager.callTool(serverId, 'blender_get_scene_info', {
      filter: 'vehicles',
    });
    assert.equal(callResult.isError, false);
    assert.ok(callResult.contentText.includes('HoloCar'));
    assert.ok(callResult.contentText.includes('vehicles'));
  } finally {
    await mcpManager.disconnectServer(serverId);
    fs.rmSync(path.dirname(scriptPath), { recursive: true, force: true });
  }
});

test('mcpManager connects to real HTTP JSON-RPC MCP server and runs tools/list + tools/call', async () => {
  const httpServer = http.createServer((req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
    });
    req.on('end', () => {
      const rpc = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: Record<string, unknown> } };
      res.setHeader('Content-Type', 'application/json');
      if (rpc.id === undefined) {
        res.writeHead(204).end();
        return;
      }
      if (rpc.method === 'initialize') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'unreal-http', version: '1.0' } },
          }),
        );
      } else if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'ue_list_actors',
                  description: 'List actors inside Unreal level',
                  inputSchema: { type: 'object', properties: { classFilter: { type: 'string' } } },
                },
              ],
            },
          }),
        );
      } else if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              isError: false,
              content: [{ type: 'text', text: `Actors matching ${String(rpc.params?.arguments?.classFilter || '*')}: PlayerStart, SkyAtmosphere` }],
            },
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const addr = httpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const endpoint = `http://127.0.0.1:${addr.port}/mcp`;
  const serverId = 'test-http-1';

  try {
    const state = await mcpManager.connectServer({
      id: serverId,
      name: 'Test Unreal HTTP MCP',
      transport: 'http',
      endpoint,
    });
    assert.equal(state.status, 'connected');
    assert.equal(state.tools.length, 1);
    assert.equal(state.tools[0].name, 'ue_list_actors');

    const result = await mcpManager.callTool(serverId, 'ue_list_actors', { classFilter: 'Light' });
    assert.equal(result.isError, false);
    assert.ok(result.contentText.includes('SkyAtmosphere'));
  } finally {
    await mcpManager.disconnectServer(serverId);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  }
});

test('llamaManager SSE streaming + runChatOrchestration executes full 6-step MCP tool-calling loop over real HTTP sockets', async () => {
  const scriptPath = createTempStdioMcpScript();
  const prevConfig = llamaManager.getConfig();
  let completionTurn = 0;

  const openAiServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString();
      });
      req.on('end', () => {
        const parsed = JSON.parse(body) as {
          stream?: boolean;
          tools?: Array<{ function: { name: string } }>;
          messages: Array<{ role: string; content: string | null }>;
        };
        assert.equal(parsed.stream, true);
        completionTurn += 1;

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        if (completionTurn === 1) {
          assert.ok(Array.isArray(parsed.tools) && parsed.tools.length === 1);
          assert.equal(parsed.tools[0].function.name, 'blender_get_scene_info');

          const chunk1 = {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_blender_1',
                      type: 'function',
                      function: { name: 'blender_get_scene_info', arguments: '{"filter":"city"}' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          };
          const chunk2 = { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] };
          res.write(`data: ${JSON.stringify(chunk1)}\n\n`);
          res.write(`data: ${JSON.stringify(chunk2)}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          // Verify tool output was passed back into turn 2 messages
          const toolMsg = parsed.messages.find((m) => m.role === 'tool');
          assert.ok(toolMsg && toolMsg.content?.includes('CyberTower'));

          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Scene contains ' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'CyberTower and HoloCar.' }, finish_reason: 'stop' }] })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => openAiServer.listen(0, '127.0.0.1', resolve));
  const addr = openAiServer.address();
  assert.ok(addr && typeof addr === 'object');

  llamaManager.updateConfig({ host: '127.0.0.1', port: addr.port });

  const emittedEvents: Array<{ event: string; payload: unknown }> = [];
  const abortController = new AbortController();

  try {
    const status = await llamaManager.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.detectedExternal, true);
    assert.equal(status.activeModelName, 'Qwen2.5-7B-Instruct-Q4_K_M.gguf');

    const result = await runChatOrchestration(
      {
        message: 'Inspect the active Blender scene objects.',
        model: 'llamacpp:active',
        activeModelMeta: { name: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf', provider: 'llamacpp' },
        activeMcpServers: [
          {
            id: 'test-mcp-loop',
            name: 'Blender MCP',
            transport: 'stdio',
            endpoint: process.execPath,
            args: [scriptPath],
          },
        ],
      },
      abortController.signal,
      (event, payload) => {
        emittedEvents.push({ event, payload });
      },
    );

    assert.equal(result.providerUsed, 'local-llamacpp');
    assert.equal(result.reply, 'Scene contains CyberTower and HoloCar.');
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0].toolName, 'blender_get_scene_info');
    assert.equal(result.toolCalls[0].status, 'success');
    assert.ok(result.toolCalls[0].fullResult?.includes('HoloCar'));

    assert.ok(emittedEvents.some((e) => e.event === 'meta'));
    assert.ok(emittedEvents.some((e) => e.event === 'tool_start'));
    assert.ok(emittedEvents.some((e) => e.event === 'tool_result'));
    assert.ok(emittedEvents.some((e) => e.event === 'token'));
    assert.ok(emittedEvents.some((e) => e.event === 'done'));
  } finally {
    await mcpManager.disconnectServer('test-mcp-loop');
    llamaManager.updateConfig(prevConfig);
    await new Promise<void>((resolve) => openAiServer.close(() => resolve()));
    fs.rmSync(path.dirname(scriptPath), { recursive: true, force: true });
  }
});

test('llamaManager.probeRunningServer rejects non-llama HTML proxy on /health', async () => {
  const prevConfig = llamaManager.getConfig();
  const htmlProxy = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><html><body>SPA</body></html>');
  });
  await new Promise<void>((resolve) => htmlProxy.listen(0, '127.0.0.1', resolve));
  const addr = htmlProxy.address();
  assert.ok(addr && typeof addr === 'object');
  llamaManager.updateConfig({ host: '127.0.0.1', port: addr.port });
  try {
    const status = await llamaManager.getStatus();
    assert.equal(status.running, false);
    assert.equal(status.detectedExternal, false);
  } finally {
    llamaManager.updateConfig(prevConfig);
    await new Promise<void>((resolve) => htmlProxy.close(() => resolve()));
  }
});

test('mcpManager supports HTTP text/event-stream responses and blocks concurrent inFlight calls cleanly', async () => {
  const sseHttpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c.toString();
    });
    req.on('end', () => {
      const rpc = JSON.parse(body) as { id?: number; method: string };
      if (rpc.id === undefined || rpc.id === null) {
        res.writeHead(204).end();
        return;
      }
      res.setHeader('Content-Type', 'text/event-stream');
      if (rpc.method === 'initialize') {
        res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2024-11-05' } })}\n\n`);
      } else if (rpc.method === 'tools/list') {
        res.end(
          `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'slow_action',
                  description: 'Delayed tool',
                  inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
                },
              ],
            },
          })}\n\n`,
        );
      } else if (rpc.method === 'tools/call') {
        setTimeout(() => {
          res.end(
            `data: ${JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { isError: false, content: [{ type: 'text', text: 'completed' }] },
            })}\n\n`,
          );
        }, 120);
      }
    });
  });

  await new Promise<void>((resolve) => sseHttpServer.listen(0, '127.0.0.1', resolve));
  const addr = sseHttpServer.address();
  assert.ok(addr && typeof addr === 'object');
  const serverId = 'test-http-sse-busy';

  try {
    const st = await mcpManager.connectServer({
      id: serverId,
      name: 'SSE Stream HTTP MCP',
      transport: 'http',
      endpoint: `http://127.0.0.1:${addr.port}/mcp`,
    });
    assert.equal(st.status, 'connected');
    assert.equal(st.tools[0].name, 'slow_action');

    const p1 = mcpManager.callTool(serverId, 'slow_action', { target: 'cube' });
    await assert.rejects(
      () => mcpManager.callTool(serverId, 'slow_action', { target: 'sphere' }),
      /busy with another in-flight call/,
    );
    const res1 = await p1;
    assert.equal(res1.contentText, 'completed');
  } finally {
    await mcpManager.disconnectServer(serverId);
    sseHttpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => sseHttpServer.close(() => resolve()));
  }
});

test('runChatOrchestration rejects missing required MCP args before tool execution so LLM self-corrects', async () => {
  const httpServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c.toString()));
    req.on('end', () => {
      const rpc = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: Record<string, unknown> } };
      if (rpc.id === undefined || rpc.id === null) {
        res.writeHead(204).end();
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2024-11-05' } }));
      } else if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'ue_spawn_actor',
                  description: 'Spawn actor in Unreal level',
                  inputSchema: {
                    type: 'object',
                    properties: { actorClass: { type: 'string', description: 'Class path' } },
                    required: ['actorClass'],
                  },
                },
              ],
            },
          }),
        );
      } else if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { isError: false, content: [{ type: 'text', text: `Spawned ${rpc.params?.arguments?.actorClass}` }] },
          }),
        );
      }
    });
  });

  let turn = 0;
  const openAiServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'local-test.gguf' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        turn += 1;
        const parsed = JSON.parse(body) as { messages: Array<{ role: string; content: string | null }> };
        res.setHeader('Content-Type', 'text/event-stream');
        if (turn === 1) {
          res.end(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'ue_spawn_actor', arguments: '{}' } }],
                  },
                },
              ],
            })}\n\ndata: [DONE]\n\n`,
          );
        } else if (turn === 2) {
          const toolErr = parsed.messages.find((m) => m.role === 'tool');
          assert.ok(toolErr?.content?.includes('Missing required parameter(s): actorClass'));
          res.end(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'c2', type: 'function', function: { name: 'ue_spawn_actor', arguments: '{"actorClass":"PointLight"}' } },
                    ],
                  },
                },
              ],
            })}\n\ndata: [DONE]\n\n`,
          );
        } else {
          res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Spawned PointLight.' } }] })}\n\ndata: [DONE]\n\n`);
        }
      });
      return;
    }
    res.writeHead(404).end();
  });

  await Promise.all([
    new Promise<void>((r) => httpServer.listen(0, '127.0.0.1', r)),
    new Promise<void>((r) => openAiServer.listen(0, '127.0.0.1', r)),
  ]);
  const mcpAddr = httpServer.address();
  const aiAddr = openAiServer.address();
  assert.ok(mcpAddr && typeof mcpAddr === 'object' && aiAddr && typeof aiAddr === 'object');

  const prevCfg = llamaManager.getConfig();
  llamaManager.updateConfig({ host: '127.0.0.1', port: aiAddr.port });

  try {
    const out = await runChatOrchestration(
      {
        message: 'Spawn a light',
        model: 'llamacpp:active',
        activeMcpServers: [
          { id: 'ue-val', name: 'Unreal MCP', transport: 'http', endpoint: `http://127.0.0.1:${mcpAddr.port}/mcp` },
        ],
      },
      new AbortController().signal,
      () => {},
    );
    assert.equal(out.reply, 'Spawned PointLight.');
    assert.equal(out.toolCalls.length, 2);
    assert.equal(out.toolCalls[0].status, 'error');
    assert.equal(out.toolCalls[1].status, 'success');
  } finally {
    await mcpManager.disconnectServer('ue-val');
    llamaManager.updateConfig(prevCfg);
    httpServer.closeAllConnections?.();
    openAiServer.closeAllConnections?.();
    await Promise.all([
      new Promise<void>((r) => httpServer.close(() => r())),
      new Promise<void>((r) => openAiServer.close(() => r())),
    ]);
  }
});

test('inspectGgufFile extracts architecture metadata from a GGUF file on disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-gguf-'));
  const filePath = path.join(dir, 'sample.gguf');
  try {
    const enc = new TextEncoder();
    const key = enc.encode('general.architecture');
    const val = enc.encode('llama');
    const buf = Buffer.alloc(24 + 8 + key.byteLength + 4 + 8 + val.byteLength);
    buf.write('GGUF', 0, 'ascii');
    buf.writeUInt32LE(3, 4);
    buf.writeUInt32LE(64, 8);
    buf.writeUInt32LE(1, 16);
    let off = 24;
    buf.writeUInt32LE(key.byteLength, off);
    off += 8;
    Buffer.from(key).copy(buf, off);
    off += key.byteLength;
    buf.writeUInt32LE(8, off);
    off += 4;
    buf.writeUInt32LE(val.byteLength, off);
    off += 8;
    Buffer.from(val).copy(buf, off);
    fs.writeFileSync(filePath, buf);

    const inspected = inspectGgufFile(filePath);
    assert.equal(inspected.valid, true);
    assert.equal(inspected.arch, 'llama');
    assert.equal(inspected.tensorCount, 64);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

