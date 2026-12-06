import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  bundleFolderName,
  installMcpbBundle,
  parseMcpbManifest,
  removeBundleDir,
  resolveMcpbServer,
  substituteMcpbVars,
} from './core/plugins';
import { defaultExtractZip } from './core/runtimeManager';
import { ElectronMcpController } from './ipc/mcp';

const SERVER_JS = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
rl.on('line', (line) => {
  let req; try { req = JSON.parse(line); } catch { return; }
  if (req.id === undefined || req.id === null) return;
  if (req.method === 'initialize') send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'bundle-srv', version: '1.2.0' } } });
  else if (req.method === 'tools/list') send({ jsonrpc: '2.0', id: req.id, result: { tools: [{ name: 'greet', description: 'Say hi', inputSchema: { type: 'object', properties: {} } }] } });
  else if (req.method === 'tools/call') send({ jsonrpc: '2.0', id: req.id, result: { content: [{ type: 'text', text: 'greeting=' + process.env.GREETING + ' node=' + (process.env.ELECTRON_RUN_AS_NODE || '-') + ' arg=' + process.argv[2] }] } });
  else send({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'nope' } });
});
`;

function makeBundle(dir: string, manifest: Record<string, unknown>, extra: Record<string, string> = {}): string {
  const src = fs.mkdtempSync(path.join(dir, 'src-'));
  fs.mkdirSync(path.join(src, 'server'), { recursive: true });
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(src, 'server', 'index.mjs'), SERVER_JS);
  for (const [k, v] of Object.entries(extra)) fs.writeFileSync(path.join(src, k), v);
  const out = path.join(dir, `b-${Date.now()}-${Math.random().toString(36).slice(2)}.mcpb`);
  execFileSync('zip', ['-q', '-r', out, '.'], { cwd: src });
  return out;
}

const MANIFEST = {
  manifest_version: '0.2',
  name: 'blender-lab-mcp',
  display_name: 'Blender MCP',
  version: '1.2.0',
  description: 'Test bundle',
  author: { name: 'Blender Lab' },
  server: {
    type: 'node',
    entry_point: 'server/index.mjs',
    mcp_config: {
      command: 'node',
      args: ['${__dirname}/server/index.mjs', '--port=${user_config.port}'],
      env: { GREETING: '${user_config.greeting}', 'bad key': 'x' },
    },
  },
  user_config: {
    greeting: { type: 'string', title: 'Greeting', default: 'hello', required: true },
    port: { type: 'number', title: 'Port', default: 9876 },
    junk: { type: 'weird', title: 'ignored' },
  },
  tools: [{ name: 'greet', description: 'Say hi' }],
};

test('parseMcpbManifest validates and normalizes manifests', () => {
  const m = parseMcpbManifest(MANIFEST);
  assert.equal(m.displayName, 'Blender MCP');
  assert.equal(m.author, 'Blender Lab');
  assert.equal(m.serverType, 'node');
  assert.deepEqual(Object.keys(m.userConfig), ['greeting', 'port']);
  assert.deepEqual(Object.keys(m.mcpConfig.env), ['GREETING']);
  assert.equal(m.tools[0].name, 'greet');
  assert.throws(() => parseMcpbManifest({ name: 'x' }), /server/);
  assert.throws(() => parseMcpbManifest({ name: 'x', server: { type: 'ruby' } }), /Unsupported server type/);
  // Defaults when mcp_config is omitted.
  const py = parseMcpbManifest({ name: 'p', server: { type: 'python', entry_point: 'server/main.py' } });
  assert.equal(py.mcpConfig.command, 'python');
  assert.deepEqual(py.mcpConfig.args, ['${__dirname}/server/main.py']);
  const uv = parseMcpbManifest({ name: 'u', server: { type: 'uv', entry_point: 'src/server.py' } });
  assert.deepEqual(uv.mcpConfig.args, ['run', '--directory', '${__dirname}', 'src/server.py']);
  assert.equal(bundleFolderName({ name: '@scope/My Tool', version: '1.0.0' }), 'scope-My-Tool-1.0.0');
});

test('substituteMcpbVars and resolveMcpbServer fill paths and user config', () => {
  const ctx = { dirname: '/plug/x', execPath: '/apps/NEXUS', home: '/home/u', platform: 'linux' as NodeJS.Platform };
  assert.equal(substituteMcpbVars('${HOME}${/}a ${DOCUMENTS} ${user_config.k} ${unknown}', ctx, { k: 'v' }), '/home/u/a /home/u/Documents v ${unknown}');
  const m = parseMcpbManifest(MANIFEST);
  const r = resolveMcpbServer(m, ctx, { greeting: 'hey', port: '1234' });
  assert.equal(r.command, '/apps/NEXUS'); // node bundles run on the app's own Node
  assert.deepEqual(r.args, ['/plug/x/server/index.mjs', '--port=1234']);
  assert.equal(r.env.GREETING, 'hey');
  assert.equal(r.env.ELECTRON_RUN_AS_NODE, undefined); // only the main-process MCP controller adds it
  assert.equal(r.cwd, '/plug/x');
  assert.throws(() => resolveMcpbServer(m, ctx, { greeting: '' }), /Greeting.*required/);
});

test('installMcpbBundle extracts a real .mcpb, runs it as an MCP server, and removes it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-plugins-'));
  const pluginsDir = path.join(tmp, 'userData', 'plugins');
  const mcp = new ElectronMcpController(undefined, { pluginsDir, selfExecPath: process.execPath });
  try {
    const bundle = makeBundle(tmp, MANIFEST);
    const inst = await installMcpbBundle(bundle, pluginsDir, defaultExtractZip);
    assert.equal(inst.dir, path.join(pluginsDir, 'blender-lab-mcp-1.2.0'));
    assert.ok(fs.existsSync(path.join(inst.dir, 'server', 'index.mjs')));
    assert.equal(fs.readdirSync(pluginsDir).filter((n) => n.startsWith('.incoming')).length, 0);

    const resolved = resolveMcpbServer(inst.manifest, { dirname: inst.dir, execPath: process.execPath }, { greeting: 'salut', port: '9876' });
    const st = await mcp.connectServer({
      id: 'plugin-mcpb-blender',
      name: 'Blender MCP',
      transport: 'stdio',
      endpoint: resolved.command,
      args: resolved.args,
      env: resolved.env,
      cwd: resolved.cwd,
    });
    assert.equal(st.status, 'connected', st.lastError ?? '');
    assert.deepEqual(st.tools.map((t) => t.name), ['greet']);
    const out = await mcp.callTool('plugin-mcpb-blender', 'greet', {});
    const text = JSON.stringify(out);
    assert.match(text, /greeting=salut/);
    assert.match(text, /node=1/); // ELECTRON_RUN_AS_NODE added for scripts inside the plugins folder
    assert.match(text, /arg=--port=9876/);
    await mcp.disconnectServer('plugin-mcpb-blender');

    // Reinstalling the same version replaces the folder; a broken file leaves the install alone.
    const again = await installMcpbBundle(bundle, pluginsDir, defaultExtractZip);
    assert.equal(again.dir, inst.dir);
    const notBundle = path.join(tmp, 'x.mcpb');
    const plain = fs.mkdtempSync(path.join(tmp, 'plain-'));
    fs.writeFileSync(path.join(plain, 'readme.txt'), 'hi');
    execFileSync('zip', ['-q', '-r', notBundle, '.'], { cwd: plain });
    await assert.rejects(installMcpbBundle(notBundle, pluginsDir, defaultExtractZip), /manifest\.json is missing/);
    assert.ok(fs.existsSync(inst.dir));

    assert.throws(() => removeBundleDir(pluginsDir, tmp), /outside/);
    removeBundleDir(pluginsDir, inst.dir);
    assert.equal(fs.existsSync(inst.dir), false);
  } finally {
    await mcp.shutdownAll?.();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bundleNodeEnv only applies to the app executable running a script in the plugins folder', () => {
  const mcp = new ElectronMcpController(undefined, { pluginsDir: '/data/plugins', selfExecPath: '/apps/NEXUS' });
  assert.deepEqual(mcp.bundleNodeEnv('/apps/NEXUS', ['/data/plugins/x-1/server/index.js']), { ELECTRON_RUN_AS_NODE: '1' });
  assert.deepEqual(mcp.bundleNodeEnv('/apps/NEXUS', ['/tmp/evil.js']), {});
  assert.deepEqual(mcp.bundleNodeEnv('/apps/NEXUS', ['/data/plugins-evil/a.js']), {});
  assert.deepEqual(mcp.bundleNodeEnv('/usr/bin/python', ['/data/plugins/x/a.py']), {});
  assert.deepEqual(mcp.bundleNodeEnv('/apps/NEXUS', []), {});
});
