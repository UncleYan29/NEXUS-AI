import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ElectronMcpController } from './ipc/mcp';

const SERVER = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.method === 'notifications/cancelled') { process.stderr.write('got-cancel\\n'); return; }
  if (req.id === undefined) return;
  if (req.method === 'initialize') send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'hang', version: '1' } } });
  else if (req.method === 'tools/list') send({ jsonrpc: '2.0', id: req.id, result: { tools: [
    { name: 'hang', description: 'never answers', inputSchema: { type: 'object' } },
    { name: 'ping', description: 'answers', inputSchema: { type: 'object' } } ] } });
  else if (req.method === 'tools/call' && req.params.name === 'ping') send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'pong' }] } });
});
`;

test('Stop cancels a hung MCP tool call and queued calls; the server stays usable', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpcancel-'));
  const script = path.join(dir, 's.mjs');
  fs.writeFileSync(script, SERVER);
  const mcp = new ElectronMcpController();
  try {
    const st = await mcp.connectServer({ id: 'b', name: 'Blender', transport: 'stdio', endpoint: process.execPath, args: [script], timeoutMs: 600_000 });
    assert.equal(st.status, 'connected');
    const hung = mcp.callTool('b', 'hang', {});
    const queued = mcp.callTool('b', 'ping', {});
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    assert.equal(mcp.cancelCalls(), 2);
    await assert.rejects(hung, /cancelled/);
    await assert.rejects(queued, /cancelled/);
    assert.ok(Date.now() - t0 < 2000);
    // New calls are not stuck behind the cancelled one.
    const ok = await mcp.callTool('b', 'ping', {});
    assert.equal(ok.contentText, 'pong');
    // A short per-call timeout surfaces instead of hanging.
    await assert.rejects(mcp.callTool('b', 'hang', {}, 1500), /time|timed out/i);
  } finally {
    await mcp.shutdownAll();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
