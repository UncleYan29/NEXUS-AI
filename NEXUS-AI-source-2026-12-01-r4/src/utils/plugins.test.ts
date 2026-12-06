import assert from 'node:assert/strict';
import test from 'node:test';
import type { NexusMcpServer, NexusSkill } from '../types/nexus';
import {
  PLUGIN_CATALOG,
  applyInstall,
  applyToggle,
  applyUninstall,
  buildBundleInstall,
  buildCatalogInstall,
  bundleMatchesCatalog,
  defaultConfig,
  validateConfig,
} from './plugins';
import { BUILTIN_SKILLS } from './skills';

const byId = (id: string) => PLUGIN_CATALOG.find((p) => p.id === id)!;

test('catalog plugins build the right MCP server for Blender and Unreal', () => {
  const blender = byId('blender-mcp');
  const cfg = defaultConfig(blender.configFields);
  assert.deepEqual(cfg, { host: '127.0.0.1', port: '9876' });
  const r = buildCatalogInstall(blender, { ...cfg, port: '9999' }, BUILTIN_SKILLS, null, new Date('2026-01-01'));
  assert.equal(r.server.transport, 'stdio');
  assert.equal(r.server.endpoint, 'uvx');
  assert.deepEqual(r.server.args, ['mcp-for-blender']);
  assert.equal(r.server.env?.BLENDER_PORT, '9999');
  assert.equal(r.server.pluginId, 'blender-mcp');
  assert.equal(r.skills.length, 1);
  assert.deepEqual(r.skills[0].allowedServerIds, [r.server.id]);
  assert.equal(r.skills[0].pluginId, 'blender-mcp');
  assert.ok(!BUILTIN_SKILLS.some((s) => s.slug === r.skills[0].slug), 'plugin skill slug must not clash');

  const unreal = buildCatalogInstall(byId('unreal-mcp'), { port: '8123' }, []);
  assert.equal(unreal.server.transport, 'http');
  assert.equal(unreal.server.endpoint, 'http://127.0.0.1:8123/mcp');

  assert.throws(() => buildCatalogInstall(byId('blender-lab'), {}, []), /\.mcpb/);
});

test('validateConfig checks numbers, ranges and hosts', () => {
  const f = byId('blender-mcp').configFields;
  assert.equal(validateConfig(f, { host: '127.0.0.1', port: '9876' }), null);
  assert.match(validateConfig(f, { host: '127.0.0.1', port: 'abc' }) ?? '', /number/);
  assert.match(validateConfig(f, { host: '127.0.0.1', port: '70000' }) ?? '', /at most/);
  assert.match(validateConfig(f, { host: 'a b;rm', port: '1' }) ?? '', /host/);
});

test('install, toggle and uninstall keep servers, skills and plugins in sync', () => {
  const custom: NexusMcpServer = {
    id: 'mcp-custom-1',
    name: 'Mine',
    transport: 'stdio',
    endpoint: 'x',
    description: '',
    capabilities: [],
    enabled: true,
    status: 'standby',
  };
  const userSkill: NexusSkill = { ...BUILTIN_SKILLS[0], id: 'u1', slug: 'mine', builtIn: false };
  const res = buildCatalogInstall(byId('unreal-mcp'), { port: '8000' }, [userSkill]);
  let st = applyInstall([custom], [userSkill], [], res);
  assert.equal(st.servers.length, 2);
  assert.equal(st.skills.length, 2);
  assert.equal(st.plugins.length, 1);
  // Reinstall replaces, never duplicates.
  st = applyInstall(st.servers, st.skills, st.plugins, buildCatalogInstall(byId('unreal-mcp'), { port: '8001' }, st.skills));
  assert.equal(st.servers.filter((s) => s.pluginId === 'unreal-mcp').length, 1);
  assert.equal(st.servers.find((s) => s.pluginId)!.endpoint, 'http://127.0.0.1:8001/mcp');
  assert.equal(st.skills.filter((s) => s.pluginId === 'unreal-mcp').length, 1);
  assert.equal(st.skills.find((s) => s.pluginId)!.slug, 'unreal-level');

  const off = applyToggle(st.servers, st.skills, st.plugins, 'unreal-mcp', false);
  assert.equal(off.servers.find((s) => s.pluginId)!.enabled, false);
  assert.equal(off.skills.find((s) => s.pluginId)!.enabled, false);
  assert.equal(off.plugins[0].enabled, false);
  assert.equal(off.servers.find((s) => s.id === 'mcp-custom-1')!.enabled, true);

  const gone = applyUninstall(off.servers, off.skills, off.plugins, 'unreal-mcp');
  assert.deepEqual(gone.servers.map((s) => s.id), ['mcp-custom-1']);
  assert.deepEqual(gone.skills.map((s) => s.id), ['u1']);
  assert.equal(gone.plugins.length, 0);
});

test('bundle installs and Blender Lab bundle matching', () => {
  const manifest = {
    name: 'blender-mcp-server',
    displayName: 'Blender MCP Server',
    version: '0.3.1',
    description: 'Official',
    longDescription: '',
    author: 'Blender Lab',
    homepage: null,
    serverType: 'python' as const,
    entryPoint: 'server/main.py',
    mcpConfig: { command: 'python', args: [], env: {} },
    userConfig: {},
    tools: [{ name: 'execute_blender_code', description: '' }],
    iconPath: null,
  };
  assert.equal(bundleMatchesCatalog(byId('blender-lab'), manifest), true);
  assert.equal(bundleMatchesCatalog(byId('blender-lab'), { name: 'github', displayName: 'GitHub' }), false);
  const bundle = { dir: '/p/blender-mcp-server-0.3.1', manifest, iconDataUrl: null };
  const resolved = { command: 'python', args: ['/p/blender-mcp-server-0.3.1/server/main.py'], env: {}, cwd: bundle.dir };
  const viaCatalog = buildCatalogInstall(byId('blender-lab'), {}, [], { ...bundle, ...resolved });
  assert.equal(viaCatalog.plugin.version, '0.3.1');
  assert.equal(viaCatalog.server.endpoint, 'python');
  assert.equal(viaCatalog.server.cwd, bundle.dir);
  assert.equal(viaCatalog.skills[0].slug, 'blender-scene');
  const plain = buildBundleInstall(bundle, resolved, {});
  assert.equal(plain.plugin.id, 'mcpb-blender-mcp-server');
  assert.equal(plain.plugin.catalogId, null);
  assert.deepEqual(plain.server.capabilities, ['execute_blender_code']);
});
