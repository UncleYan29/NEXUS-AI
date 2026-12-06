import type {
  InstalledPlugin,
  McpbManifestInfo,
  NexusMcpServer,
  NexusSkill,
  PluginConfigField,
} from '../types/nexus';
import { sanitizeSkill } from './skills';

/**
 * Plugins bundle an MCP server, the skills that teach the model to use it, and setup steps,
 * the way Claude Desktop plugins/extensions do. Installing one adds a managed MCP server plus its
 * skills; uninstalling removes them again. Nothing here starts a program by itself: connecting a
 * stdio server still goes through the main-process "Allow NEXUS to start …" prompt.
 */

export interface PluginSetupStep {
  title: string;
  body: string;
  /** A command the user can copy and run themselves. */
  copy?: string;
  link?: { label: string; url: string };
}

export interface PluginSkillTemplate {
  slug: string;
  name: string;
  description: string;
  instructions: string;
}

export interface CatalogPlugin {
  id: string;
  name: string;
  author: string;
  official: boolean;
  category: '3D & Design' | 'Game Engines';
  tagline: string;
  description: string;
  homepage: string;
  version: string;
  accent: string;
  /** Short badge text drawn in the plugin icon. */
  glyph: string;
  requirements: string[];
  setup: PluginSetupStep[];
  /** Launchers to look for on PATH (shown as ✓ / ✗ in Requirements). */
  checkCommands: string[];
  /** 'catalog' builds the server from config; 'bundle' asks for the vendor's .mcpb file. */
  source: 'catalog' | 'bundle';
  bundleHint?: string;
  configFields: Record<string, PluginConfigField>;
  buildServer?: (config: Record<string, string>) => Pick<NexusMcpServer, 'transport' | 'endpoint' | 'args' | 'env'>;
  toolHints: string[];
  timeoutMs: number;
  /** A harmless read-only call used after connecting to check that the app itself answers. */
  probe?: { tool: string; args: Record<string, unknown>; failHint: string };
  skills: PluginSkillTemplate[];
}

const BLENDER_SKILL: PluginSkillTemplate = {
  slug: 'blender-scene',
  name: 'Blender Scene Builder',
  description: 'Build or change 3D scenes in a running Blender through its MCP tools.',
  instructions: [
    'You control a running Blender session through MCP tools. Work in small, verifiable steps:',
    '1. Inspect first: get the scene / objects summary so you know what exists.',
    '2. When unsure about a bpy call, look it up with the API-docs tools before writing code.',
    '3. Change the scene with short bpy snippets, one logical change per call.',
    '4. After each change, check it (object details or a viewport screenshot/render) before continuing.',
    '5. Name every object you create clearly. Never delete objects you did not create unless asked.',
    '6. If a call fails, read the error, fix the code and retry once with a simpler approach.',
    'Finish with a short list of what you created or changed.',
  ].join('\n'),
};

const UNREAL_SKILL: PluginSkillTemplate = {
  slug: 'unreal-level',
  name: 'Unreal Level Helper',
  description: 'Inspect and edit levels, actors, materials and Blueprints in the Unreal Editor through MCP.',
  instructions: [
    'You control the Unreal Editor through MCP tools. Tool calls run one at a time on the editor game thread.',
    '- List the level (actors, selection) before changing anything.',
    '- Spawn or modify actors one at a time and confirm each result.',
    '- Use clear actor labels; Unreal units are centimetres, Z is up.',
    '- Prefer non-destructive changes and ask before deleting existing actors or assets.',
    '- Save only when the user asks.',
    'End with a summary of the actors or assets you added or changed and where.',
  ].join('\n'),
};

const intField = (title: string, def: number, description?: string): PluginConfigField => ({
  type: 'number',
  title,
  default: def,
  description,
  min: 1,
  max: 65535,
});

export const PLUGIN_CATALOG: CatalogPlugin[] = [
  {
    id: 'blender-lab',
    name: 'Blender',
    author: 'Blender Lab · Blender Foundation',
    official: true,
    category: '3D & Design',
    tagline: 'Official Blender MCP server: scenes, Python API docs, screenshots and code.',
    description:
      'The official MCP server from Blender Lab connects NEXUS to a running Blender session through a companion add-on. ' +
      'The model can read scene and object summaries, search the bundled Python API reference and user manual, take viewport ' +
      'screenshots, render, and run Python in Blender.',
    homepage: 'https://www.blender.org/lab/mcp-server/',
    version: 'bundle',
    accent: '#f5792a',
    glyph: 'B',
    requirements: ['Blender 5.1 or newer', 'The Blender Lab "MCP" add-on', 'The MCP server bundle (.mcpb) from blender.org'],
    setup: [
      {
        title: 'Install the add-on in Blender',
        body: 'From the Blender Lab MCP page, drag the add-on into Blender twice: once to add the Blender Lab repository, once to install the add-on.',
        link: { label: 'Open Blender Lab MCP page', url: 'https://www.blender.org/lab/mcp-server/' },
      },
      {
        title: 'Start the bridge',
        body: 'In Blender go to Edit → Preferences → Add-ons → MCP and click "Start MCP Bridge Server" (status: "Server is running"). If asked, enable Edit → Preferences → System → Allow Online Access.',
      },
      {
        title: 'Install the server bundle here',
        body: 'Download the MCP server .mcpb file from the same page, then click Install and choose that file. NEXUS reads its manifest and runs it like Claude Desktop does.',
      },
    ],
    checkCommands: [],
    source: 'bundle',
    bundleHint: 'Choose the Blender MCP server .mcpb file you downloaded from blender.org.',
    configFields: {},
    toolHints: ['get_objects_summary', 'execute_blender_code', 'search_api_docs', 'get_screenshot_of_window_as_image', 'render_viewport_to_path'],
    probe: {
      tool: 'get_objects_summary',
      args: {},
      failHint: 'In Blender open Edit → Preferences → Add-ons → MCP and click "Start MCP Bridge Server", then click Connect here again.',
    },
    timeoutMs: 180_000,
    skills: [BLENDER_SKILL],
  },
  {
    id: 'blender-mcp',
    name: 'Blender (MCP for Blender)',
    author: 'ahujasid · community',
    official: false,
    category: '3D & Design',
    tagline: 'Popular community server: objects, materials, Poly Haven assets, Python. Blender 3.0+.',
    description:
      'MCP for Blender (formerly blender-mcp) runs with uvx and talks to its own Blender add-on over a local socket. ' +
      'It works on older Blender versions too. Use it OR the official Blender Lab add-on, not both: both listen on port 9876.',
    homepage: 'https://github.com/ahujasid/blender-mcp',
    version: 'latest',
    accent: '#e87d0d',
    glyph: 'B',
    requirements: ['Blender 3.0 or newer', 'uv (provides uvx)', 'The MCP for Blender add-on'],
    setup: [
      {
        title: 'Install uv',
        body: 'Open a new PowerShell window and run this, then restart NEXUS so it sees uvx.',
        copy: 'winget install --id=astral-sh.uv -e',
      },
      {
        title: 'Install the Blender add-on',
        body: 'Run this once; then in Blender enable it under Edit → Preferences → Add-ons.',
        copy: 'uvx mcp-for-blender install-addon',
      },
      {
        title: 'Connect inside Blender',
        body: 'In the 3D View press N, open the "BlenderMCP" tab and click Connect. Then click Connect here.',
      },
    ],
    checkCommands: ['uvx'],
    source: 'catalog',
    configFields: {
      host: { type: 'string', title: 'Blender host', default: '127.0.0.1', description: 'Where the add-on listens.' },
      port: intField('Blender port', 9876, 'Must match the add-on.'),
    },
    buildServer: (c) => ({
      transport: 'stdio',
      endpoint: 'uvx',
      args: ['mcp-for-blender'],
      env: { BLENDER_HOST: c.host || '127.0.0.1', BLENDER_PORT: c.port || '9876', DISABLE_TELEMETRY: 'true' },
    }),
    toolHints: ['get_scene_info', 'get_object_info', 'get_viewport_screenshot', 'execute_blender_code'],
    probe: {
      tool: 'get_scene_info',
      args: {},
      failHint:
        'In Blender press N in the 3D View, open the "BlenderMCP" tab and click "Connect to MCP server" (the add-on must be installed and enabled). ' +
        'Only one Blender add-on can use port 9876: turn off the official Blender Lab MCP add-on if it is running.',
    },
    timeoutMs: 180_000,
    skills: [{ ...BLENDER_SKILL, slug: 'blender-mcp' }],
  },
  {
    id: 'unreal-mcp',
    name: 'Unreal Engine',
    author: 'Epic Games',
    official: true,
    category: 'Game Engines',
    tagline: 'Official Unreal MCP built into the editor (UE 5.9+, experimental).',
    description:
      'Unreal MCP embeds an MCP server inside the Unreal Editor and serves the tools from every enabled toolset over local HTTP. ' +
      'Nothing extra is installed on your PC: NEXUS connects to the editor at http://127.0.0.1:<port>/mcp. The server has no ' +
      'authentication and only accepts local connections, so keep it on this machine.',
    homepage: 'https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor',
    version: 'UE 5.9',
    accent: '#6b7cff',
    glyph: 'U',
    requirements: ['Unreal Engine 5.9 or newer', 'Unreal MCP + All Toolsets plugins enabled', 'Editor running'],
    setup: [
      {
        title: 'Enable the plugins',
        body: 'In the editor open Edit → Plugins, make sure "Unreal MCP" is on, search "All Toolsets" and enable it, then restart the editor.',
        link: {
          label: 'Epic documentation',
          url: 'https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor',
        },
      },
      {
        title: 'Start the server',
        body: 'Auto Start Server is on by default (Edit → Editor Preferences → Agentic Workflows → Model Context Protocol). To start it by hand, run this in the editor console.',
        copy: 'ModelContextProtocol.StartServer',
      },
      { title: 'Connect', body: 'With the editor open, click Connect here. Change the port below if you changed it in Unreal.' },
    ],
    checkCommands: [],
    source: 'catalog',
    configFields: { port: intField('Editor MCP port', 8000, 'Editor Preferences → Model Context Protocol → Port.') },
    buildServer: (c) => ({ transport: 'http', endpoint: `http://127.0.0.1:${c.port || '8000'}/mcp`, args: [], env: {} }),
    toolHints: ['Tools from every enabled toolset (actors, assets, levels, Blueprints, …)'],
    timeoutMs: 300_000,
    skills: [UNREAL_SKILL],
  },
  {
    id: 'unreal-bridge',
    name: 'Unreal Engine (UnrealMCP)',
    author: 'aadeshrao123 · community',
    official: false,
    category: 'Game Engines',
    tagline: 'Community C++ bridge for UE 5.5+: materials, Blueprints, Niagara, actors.',
    description:
      'UnrealMCP is a C++ editor plugin that opens a TCP bridge on port 55557 plus a Python MCP server (unrealmcp). ' +
      'Use it on Unreal versions before 5.9, or when you want its command set.',
    homepage: 'https://github.com/aadeshrao123/Unreal-MCP',
    version: 'latest',
    accent: '#8c9bb5',
    glyph: 'U',
    requirements: ['Unreal Engine 5.5+ C++ project', 'Python 3.10+ with the unrealmcp package', 'UnrealMCP plugin in the project'],
    setup: [
      {
        title: 'Add the plugin to your project',
        body: 'Run this inside your project folder, then regenerate project files and build the editor.',
        copy: 'git clone https://github.com/aadeshrao123/Unreal-MCP.git Plugins/UnrealMCP',
      },
      { title: 'Install the MCP server', body: 'Run this once in a terminal.', copy: 'pip install unrealmcp' },
      { title: 'Connect', body: 'Open the project in the editor (the bridge starts on port 55557), then click Connect here.' },
    ],
    checkCommands: ['unrealmcp'],
    source: 'catalog',
    configFields: {},
    buildServer: () => ({ transport: 'stdio', endpoint: 'unrealmcp', args: [], env: {} }),
    toolHints: ['Actors, materials, Blueprints, Niagara, data assets'],
    timeoutMs: 300_000,
    skills: [{ ...UNREAL_SKILL, slug: 'unreal-bridge' }],
  },
];

export const PLUGIN_STORE = 'nexus_plugins_v1';

export function loadPlugins(): InstalledPlugin[] {
  try {
    const raw = window.localStorage.getItem(PLUGIN_STORE);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed.filter((p) => p && typeof p.id === 'string') as InstalledPlugin[]) : [];
  } catch {
    return [];
  }
}

export function savePlugins(list: InstalledPlugin[]): void {
  try {
    window.localStorage.setItem(PLUGIN_STORE, JSON.stringify(list));
  } catch {
    // ignore quota
  }
}

/** Default values for a set of config fields, as strings. */
export function defaultConfig(fields: Record<string, PluginConfigField>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, f] of Object.entries(fields)) {
    if (f.default === undefined) out[k] = '';
    else out[k] = Array.isArray(f.default) ? f.default.join(',') : String(f.default);
  }
  return out;
}

/** Returns an error message for the first invalid field, or null. */
export function validateConfig(fields: Record<string, PluginConfigField>, config: Record<string, string>): string | null {
  for (const [k, f] of Object.entries(fields)) {
    const v = (config[k] ?? '').trim();
    if (f.required && !v) return `${f.title} is required.`;
    if (v && f.type === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return `${f.title} must be a number.`;
      if (f.min !== undefined && n < f.min) return `${f.title} must be at least ${f.min}.`;
      if (f.max !== undefined && n > f.max) return `${f.title} must be at most ${f.max}.`;
    }
    if (k === 'host' && v && !/^(localhost|127\.0\.0\.1|\[?::1\]?|[a-z0-9.-]+)$/i.test(v)) return `${f.title} is not a valid host name.`;
  }
  return null;
}

export interface PluginInstallResult {
  plugin: InstalledPlugin;
  server: NexusMcpServer;
  skills: NexusSkill[];
}

function pluginSkills(pluginId: string, templates: PluginSkillTemplate[], serverId: string, existing: NexusSkill[]): NexusSkill[] {
  const slugs = new Set(existing.filter((s) => s.pluginId !== pluginId).map((s) => s.slug));
  const out: NexusSkill[] = [];
  for (const t of templates) {
    const s = sanitizeSkill(
      { ...t, id: `plugin-${pluginId}-${t.slug}`, allowedServerIds: [serverId], enabled: true, builtIn: false, pluginId },
      slugs,
    );
    if (s) {
      slugs.add(s.slug);
      out.push(s);
    }
  }
  return out;
}

/** Build the managed MCP server + skills for a catalog plugin. */
export function buildCatalogInstall(
  entry: CatalogPlugin,
  config: Record<string, string>,
  existingSkills: NexusSkill[],
  resolvedBundle?: { dir: string; manifest: McpbManifestInfo; iconDataUrl: string | null; command: string; args: string[]; env: Record<string, string>; cwd: string } | null,
  now: Date = new Date(),
): PluginInstallResult {
  const id = entry.id;
  const serverId = `plugin-${id}`;
  let conn: Pick<NexusMcpServer, 'transport' | 'endpoint' | 'args' | 'env'> & { cwd?: string };
  if (entry.source === 'bundle') {
    if (!resolvedBundle) throw new Error('This plugin needs its .mcpb bundle file.');
    conn = { transport: 'stdio', endpoint: resolvedBundle.command, args: resolvedBundle.args, env: resolvedBundle.env, cwd: resolvedBundle.cwd };
  } else {
    if (!entry.buildServer) throw new Error('Plugin has no server definition.');
    conn = entry.buildServer(config);
  }
  const server: NexusMcpServer = {
    id: serverId,
    name: entry.name,
    transport: conn.transport,
    endpoint: conn.endpoint,
    args: conn.args,
    env: conn.env,
    cwd: conn.cwd,
    description: entry.tagline,
    capabilities: entry.toolHints,
    discoveredTools: [],
    enabled: true,
    status: 'standby',
    isCustom: false,
    timeoutMs: entry.timeoutMs,
    pluginId: id,
  };
  const skills = pluginSkills(id, entry.skills, serverId, existingSkills);
  const plugin: InstalledPlugin = {
    id,
    catalogId: entry.id,
    name: entry.name,
    author: entry.author,
    version: resolvedBundle?.manifest.version ?? entry.version,
    description: entry.tagline,
    enabled: true,
    installedAt: now.toISOString(),
    config,
    mcpServerId: serverId,
    skillIds: skills.map((s) => s.id),
    bundle: resolvedBundle ? { dir: resolvedBundle.dir, manifest: resolvedBundle.manifest, iconDataUrl: resolvedBundle.iconDataUrl } : null,
  };
  return { plugin, server, skills };
}

/** Plugin id for a bundle installed from a file (not in the catalog). */
export function bundlePluginId(manifest: Pick<McpbManifestInfo, 'name'>): string {
  return `mcpb-${manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'bundle'}`;
}

/** Build the managed MCP server for a bundle installed from a .mcpb file. */
export function buildBundleInstall(
  bundle: { dir: string; manifest: McpbManifestInfo; iconDataUrl: string | null },
  resolved: { command: string; args: string[]; env: Record<string, string>; cwd: string },
  config: Record<string, string>,
  now: Date = new Date(),
): PluginInstallResult {
  const id = bundlePluginId(bundle.manifest);
  const serverId = `plugin-${id}`;
  const m = bundle.manifest;
  const server: NexusMcpServer = {
    id: serverId,
    name: m.displayName,
    transport: 'stdio',
    endpoint: resolved.command,
    args: resolved.args,
    env: resolved.env,
    cwd: resolved.cwd,
    description: m.description || `${m.displayName} (MCP bundle)`,
    capabilities: m.tools.map((t) => t.name).slice(0, 12),
    discoveredTools: [],
    enabled: true,
    status: 'standby',
    isCustom: false,
    timeoutMs: 180_000,
    pluginId: id,
  };
  const plugin: InstalledPlugin = {
    id,
    catalogId: null,
    name: m.displayName,
    author: m.author,
    version: m.version,
    description: m.description,
    enabled: true,
    installedAt: now.toISOString(),
    config,
    mcpServerId: serverId,
    skillIds: [],
    bundle,
  };
  return { plugin, server, skills: [] };
}

/** Is this catalog entry the right home for a bundle the user picked? (e.g. Blender Lab → a blender bundle) */
export function bundleMatchesCatalog(entry: CatalogPlugin, manifest: Pick<McpbManifestInfo, 'name' | 'displayName'>): boolean {
  if (entry.id === 'blender-lab') return /blender/i.test(`${manifest.name} ${manifest.displayName}`);
  return true;
}

/** Replace a plugin's server and skills in the app lists (install, update or reconfigure). */
export function applyInstall(
  servers: NexusMcpServer[],
  skills: NexusSkill[],
  plugins: InstalledPlugin[],
  res: PluginInstallResult,
): { servers: NexusMcpServer[]; skills: NexusSkill[]; plugins: InstalledPlugin[] } {
  const pid = res.plugin.id;
  return {
    servers: [res.server, ...servers.filter((s) => s.id !== res.server.id && s.pluginId !== pid)],
    skills: [...skills.filter((s) => s.pluginId !== pid), ...res.skills],
    plugins: [res.plugin, ...plugins.filter((p) => p.id !== pid)],
  };
}

export function applyUninstall(
  servers: NexusMcpServer[],
  skills: NexusSkill[],
  plugins: InstalledPlugin[],
  pluginId: string,
): { servers: NexusMcpServer[]; skills: NexusSkill[]; plugins: InstalledPlugin[] } {
  return {
    servers: servers.filter((s) => s.pluginId !== pluginId),
    skills: skills.filter((s) => s.pluginId !== pluginId),
    plugins: plugins.filter((p) => p.id !== pluginId),
  };
}

export function applyToggle(
  servers: NexusMcpServer[],
  skills: NexusSkill[],
  plugins: InstalledPlugin[],
  pluginId: string,
  enabled: boolean,
): { servers: NexusMcpServer[]; skills: NexusSkill[]; plugins: InstalledPlugin[] } {
  return {
    servers: servers.map((s) => (s.pluginId === pluginId ? { ...s, enabled, status: enabled ? s.status : 'standby' } : s)),
    skills: skills.map((s) => (s.pluginId === pluginId ? { ...s, enabled } : s)),
    plugins: plugins.map((p) => (p.id === pluginId ? { ...p, enabled } : p)),
  };
}
