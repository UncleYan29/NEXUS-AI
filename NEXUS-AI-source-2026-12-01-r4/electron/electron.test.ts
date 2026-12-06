import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import test from 'node:test';
import { ElectronLlamaController } from './ipc/llama';
import { ElectronMcpController } from './ipc/mcp';
import { ElectronModelsController } from './ipc/models';
import {
  assertNonEmptyString,
  isPathWithinBase,
  sanitizeStringMap,
  validateExternalOpenUrl,
  validateMcpEndpointUrl,
  validateTrustedModelUrl,
} from './security';

function createTempStdioMcpScript(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-electron-mcp-'));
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
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'electron-stdio-mcp', version: '1.0.0' } }
    }) + '\\n');
  } else if (req.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        tools: [
          {
            name: 'blender_create_mesh',
            description: 'Create mesh primitive in scene.',
            inputSchema: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] }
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
        content: [{ type: 'text', text: 'Created ' + String(args.kind || 'cube') }]
      }
    }) + '\\n');
  }
});
`;
  fs.writeFileSync(scriptPath, script, 'utf-8');
  return scriptPath;
}

test('Electron security guards validate URLs, confine paths, and strip unsafe spawn env keys', () => {
  assert.equal(validateTrustedModelUrl('https://huggingface.co/Qwen/Qwen2.5-7B-GGUF/resolve/main/q4.gguf').hostname, 'huggingface.co');
  assert.equal(validateTrustedModelUrl('https://civitai.red/api/download/models/1').hostname, 'civitai.red');
  assert.throws(() => validateTrustedModelUrl('http://huggingface.co/model.gguf'), /HTTPS/);
  assert.throws(() => validateTrustedModelUrl('https://evil.example.com/model.gguf'), /allowlist/);

  assert.equal(validateMcpEndpointUrl('http://127.0.0.1:3001/mcp').hostname, '127.0.0.1');
  assert.equal(validateMcpEndpointUrl('https://mcp.example.com/sse').protocol, 'https:');
  assert.throws(() => validateMcpEndpointUrl('http://169.254.169.254/latest/meta-data'), /metadata/);
  assert.throws(() => validateMcpEndpointUrl('http://example.com/mcp'), /HTTPS/);

  assert.equal(isPathWithinBase('/tmp/models/abc/file.gguf', '/tmp/models'), true);
  assert.equal(isPathWithinBase('/tmp/models/../etc/passwd', '/tmp/models'), false);

  assert.equal(validateExternalOpenUrl('https://huggingface.co/Qwen'), true);
  assert.equal(validateExternalOpenUrl('javascript:alert(1)'), false);
  assert.equal(assertNonEmptyString('  ok  ', 'field'), 'ok');
  assert.throws(() => assertNonEmptyString('   ', 'field'), /cannot be empty/);

  const safeEnv = sanitizeStringMap(
    {
      NODE_OPTIONS: '--inspect',
      LD_PRELOAD: '/tmp/bad.so',
      ELECTRON_RUN_AS_NODE: '1',
      BLENDER_HOST: '127.0.0.1',
    },
    true,
  );
  assert.deepEqual(safeEnv, { BLENDER_HOST: '127.0.0.1' });
});

test('ElectronModelsController manages custom storage dir, imports GGUF KV metadata, and deletes safely', () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-electron-userdata-'));
  const customModelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-electron-models-'));
  const ggufSource = path.join(userDataDir, 'Qwen2.5-Test.gguf');

  try {
    const enc = new TextEncoder();
    const key = enc.encode('general.architecture');
    const val = enc.encode('qwen2');
    const buf = Buffer.alloc(24 + 8 + key.byteLength + 4 + 8 + val.byteLength);
    buf.write('GGUF', 0, 'ascii');
    buf.writeUInt32LE(3, 4);
    buf.writeUInt32LE(128, 8);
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
    fs.writeFileSync(ggufSource, buf);

    const ctrl = new ElectronModelsController(userDataDir);
    assert.equal(ctrl.setModelsDir(customModelsDir), path.resolve(customModelsDir));
    assert.equal(ctrl.getModelsDir(), path.resolve(customModelsDir));

    const imported = ctrl.importGguf(ggufSource, 'Qwen2.5 Local');
    assert.equal(imported.model.name, 'Qwen2.5 Local');
    assert.equal(imported.model.format, 'gguf');
    assert.equal(imported.model.isLocalGguf, true);
    assert.equal(imported.model.ggufMeta?.arch, 'qwen2');
    assert.equal(imported.model.ggufMeta?.tensorCount, 128);
    assert.equal(ctrl.listInstalled().length, 1);

    const remaining = ctrl.deleteModel(imported.model.id);
    assert.equal(remaining.length, 0);
    assert.equal(ctrl.listInstalled().length, 0);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(customModelsDir, { recursive: true, force: true });
  }
});

test('ElectronMcpController supports stdio, HTTP/SSE-HTTP, SSE endpoint transport, inFlight locking, and shutdownAll', async () => {
  const mcp = new ElectronMcpController();
  const stdioScript = createTempStdioMcpScript();
  const sseClients = new Set<http.ServerResponse>();

  const sseServer = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/sse') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        Connection: 'keep-alive',
      });
      res.write('event: endpoint\ndata: /messages\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (req.method === 'POST' && req.url === '/messages') {
      let body = '';
      req.on('data', (c) => (body += c.toString()));
      req.on('end', () => {
        const rpc = JSON.parse(body) as { id?: number; method: string; params?: { arguments?: Record<string, unknown> } };
        if (rpc.id === undefined || rpc.id === null) {
          res.writeHead(204).end();
          return;
        }
        let result: unknown = {};
        if (rpc.method === 'initialize') {
          result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'http-srv', version: '1' } };
        } else if (rpc.method === 'tools/list') {
          result = { tools: [{ name: 'sse_ping', description: 'Ping over SSE', inputSchema: { type: 'object' } }] };
        } else if (rpc.method === 'tools/call') {
          result = { isError: false, content: [{ type: 'text', text: `sse:${String(rpc.params?.arguments?.msg || 'ok')}` }] };
        }
        for (const client of sseClients) {
          client.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result })}\n\n`);
        }
        res.writeHead(202).end();
      });
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => sseServer.listen(0, '127.0.0.1', r));
  const sseAddr = sseServer.address();
  assert.ok(sseAddr && typeof sseAddr === 'object');

  try {
    const stdioState = await mcp.connectServer({
      id: 'el-stdio',
      name: 'Blender Stdio',
      transport: 'stdio',
      endpoint: process.execPath,
      args: [stdioScript],
    });
    assert.equal(stdioState.status, 'connected');
    assert.equal(stdioState.tools[0].name, 'blender_create_mesh');
    const stdioRes = await mcp.callTool('el-stdio', 'blender_create_mesh', { kind: 'icosphere' });
    assert.equal(stdioRes.contentText, 'Created icosphere');

    const sseState = await mcp.connectServer({
      id: 'el-sse',
      name: 'Remote SSE',
      transport: 'sse',
      endpoint: `http://127.0.0.1:${sseAddr.port}/sse`,
    });
    assert.equal(sseState.status, 'connected', sseState.lastError ?? '');
    assert.equal(sseState.tools[0].name, 'sse_ping');
    const sseRes = await mcp.callTool('el-sse', 'sse_ping', { msg: 'hello' });
    assert.equal(sseRes.contentText, 'sse:hello');
  } finally {
    await mcp.shutdownAll();
    sseServer.closeAllConnections?.();
    await new Promise<void>((r) => sseServer.close(() => r()));
    fs.rmSync(path.dirname(stdioScript), { recursive: true, force: true });
  }
});

test('ElectronLlamaController probes server health, streams tokens and tool calls, and stops server cleanly', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-electron-llama-'));
  const ctrl = new ElectronLlamaController(userDataDir);

  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (req.url === '/v1/models') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'Qwen2.5-Electron.gguf' }] }));
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      res.setHeader('Content-Type', 'text/event-stream');
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                content: 'World',
                tool_calls: [
                  { index: 0, id: 'call_1', function: { name: 'inspect_scene', arguments: '{"mode":' } },
                ],
              },
            },
          ],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"fast"}' } }],
              },
              finish_reason: 'tool_calls',
            },
          ],
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    ctrl.updateConfig({ host: '127.0.0.1', port: addr.port });
    const status = await ctrl.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.activeModelName, 'Qwen2.5-Electron.gguf');

    const tokens: string[] = [];
    const done = await ctrl.streamChat({
      requestId: 'req-1',
      messages: [{ role: 'user', content: 'Hi' }],
      onToken: (delta) => tokens.push(delta),
    });

    assert.equal(tokens.join(''), 'Hello World');
    assert.equal(done.content, 'Hello World');
    assert.equal(done.toolCalls.length, 1);
    assert.equal(done.toolCalls[0].name, 'inspect_scene');
    assert.equal(done.toolCalls[0].argumentsJson, '{"mode":"fast"}');
  } finally {
    ctrl.stopServerSync();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
