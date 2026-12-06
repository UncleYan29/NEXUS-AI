import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/**
 * .mcpb ("MCP Bundle", formerly .dxt) support: the one-file plugin format Claude Desktop installs.
 * A bundle is a zip with manifest.json at its root plus the server files.
 * Spec: https://github.com/modelcontextprotocol/mcpb (manifest_version 0.1–0.3).
 */

export interface McpbUserConfigField {
  type: 'string' | 'number' | 'boolean' | 'directory' | 'file';
  title: string;
  description?: string;
  required?: boolean;
  default?: string | number | boolean | string[];
  sensitive?: boolean;
  multiple?: boolean;
  min?: number;
  max?: number;
}

export interface McpbManifestSummary {
  name: string;
  displayName: string;
  version: string;
  description: string;
  longDescription: string;
  author: string;
  homepage: string | null;
  serverType: 'node' | 'python' | 'binary' | 'uv';
  entryPoint: string;
  mcpConfig: { command: string; args: string[]; env: Record<string, string> };
  userConfig: Record<string, McpbUserConfigField>;
  tools: Array<{ name: string; description: string }>;
  iconPath: string | null;
}

function str(v: unknown, max = 4000): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/** Validate and normalize a parsed manifest.json. Throws with a readable reason. */
export function parseMcpbManifest(raw: unknown): McpbManifestSummary {
  if (!raw || typeof raw !== 'object') throw new Error('manifest.json is not a JSON object.');
  const m = raw as Record<string, unknown>;
  const name = str(m.name, 120).trim();
  if (!name || /[\u0000-\u001f]/.test(name)) throw new Error('manifest.json has no valid "name".');
  const version = str(m.version, 40).trim() || '0.0.0';
  const server = (m.server && typeof m.server === 'object' ? m.server : null) as Record<string, unknown> | null;
  if (!server) throw new Error('manifest.json has no "server" section.');
  const serverType = str(server.type, 20) as McpbManifestSummary['serverType'];
  if (!['node', 'python', 'binary', 'uv'].includes(serverType)) {
    throw new Error(`Unsupported server type "${String(server.type)}". Supported: node, python, binary, uv.`);
  }
  const entryPoint = str(server.entry_point, 500);
  const mc = (server.mcp_config && typeof server.mcp_config === 'object' ? server.mcp_config : null) as Record<
    string,
    unknown
  > | null;
  let command = str(mc?.command, 500).trim();
  let args = Array.isArray(mc?.args) ? (mc!.args as unknown[]).filter((a): a is string => typeof a === 'string') : [];
  const env: Record<string, string> = {};
  if (mc?.env && typeof mc.env === 'object') {
    for (const [k, v] of Object.entries(mc.env as Record<string, unknown>)) {
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string') env[k] = v;
    }
  }
  if (!command) {
    // Spec defaults when mcp_config is omitted.
    if (serverType === 'node') {
      command = 'node';
      args = [`\${__dirname}/${entryPoint || 'server/index.js'}`];
    } else if (serverType === 'python') {
      command = 'python';
      args = [`\${__dirname}/${entryPoint || 'server/main.py'}`];
    } else if (serverType === 'uv') {
      command = 'uv';
      args = ['run', '--directory', '${__dirname}', entryPoint || 'server/main.py'];
    } else {
      if (!entryPoint) throw new Error('Binary bundle has no entry_point.');
      command = `\${__dirname}/${entryPoint}`;
    }
  }
  const userConfig: Record<string, McpbUserConfigField> = {};
  if (m.user_config && typeof m.user_config === 'object') {
    for (const [k, v] of Object.entries(m.user_config as Record<string, unknown>)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || !v || typeof v !== 'object') continue;
      const f = v as Record<string, unknown>;
      const type = str(f.type, 20) as McpbUserConfigField['type'];
      if (!['string', 'number', 'boolean', 'directory', 'file'].includes(type)) continue;
      userConfig[k] = {
        type,
        title: str(f.title, 200) || k,
        description: str(f.description, 1000) || undefined,
        required: f.required === true,
        default: (['string', 'number', 'boolean'].includes(typeof f.default) || Array.isArray(f.default)
          ? f.default
          : undefined) as McpbUserConfigField['default'],
        sensitive: f.sensitive === true,
        multiple: f.multiple === true,
        min: typeof f.min === 'number' ? f.min : undefined,
        max: typeof f.max === 'number' ? f.max : undefined,
      };
    }
  }
  const tools = Array.isArray(m.tools)
    ? (m.tools as unknown[])
        .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === 'object')
        .map((t) => ({ name: str(t.name, 200), description: str(t.description, 1000) }))
        .filter((t) => t.name)
        .slice(0, 200)
    : [];
  const author =
    m.author && typeof m.author === 'object' ? str((m.author as Record<string, unknown>).name, 200) : str(m.author, 200);
  const icon = str(m.icon, 300);
  return {
    name,
    displayName: str(m.display_name, 200) || name,
    version,
    description: str(m.description, 1000),
    longDescription: str(m.long_description, 20000),
    author: author || 'Unknown author',
    homepage: str(m.homepage, 500) || str((m.repository as Record<string, unknown> | undefined)?.url, 500) || null,
    serverType,
    entryPoint,
    mcpConfig: { command, args, env },
    userConfig,
    tools,
    iconPath: icon && !icon.includes('..') ? icon : null,
  };
}

export interface ResolveContext {
  dirname: string;
  /** Electron's own executable, used to run node bundles without a separate Node install. */
  execPath: string;
  home?: string;
  platform?: NodeJS.Platform;
}

/** Substitute ${__dirname}, ${HOME}, ${DESKTOP}, ${DOCUMENTS}, ${DOWNLOADS}, ${pathSeparator}, ${/} and ${user_config.x}. */
export function substituteMcpbVars(value: string, ctx: ResolveContext, userConfig: Record<string, string>): string {
  const home = ctx.home ?? os.homedir();
  const sep = (ctx.platform ?? process.platform) === 'win32' ? '\\' : '/';
  return value.replace(/\$\{([^}]+)\}/g, (whole, key: string) => {
    if (key === '__dirname') return ctx.dirname;
    if (key === 'HOME') return home;
    if (key === 'DESKTOP') return path.join(home, 'Desktop');
    if (key === 'DOCUMENTS') return path.join(home, 'Documents');
    if (key === 'DOWNLOADS') return path.join(home, 'Downloads');
    if (key === 'pathSeparator' || key === '/') return sep;
    if (key.startsWith('user_config.')) return userConfig[key.slice('user_config.'.length)] ?? '';
    return whole;
  });
}

export interface ResolvedServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

/** Turn a bundle's mcp_config into the concrete process NEXUS starts. */
export function resolveMcpbServer(
  manifest: McpbManifestSummary,
  ctx: ResolveContext,
  userConfig: Record<string, string>,
): ResolvedServer {
  for (const [k, f] of Object.entries(manifest.userConfig)) {
    if (f.required && !(userConfig[k] ?? '').toString().trim()) throw new Error(`"${f.title}" is required.`);
  }
  const sub = (s: string) => substituteMcpbVars(s, ctx, userConfig);
  let command = sub(manifest.mcpConfig.command);
  const args = manifest.mcpConfig.args.map(sub).filter((a) => a !== '');
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(manifest.mcpConfig.env)) env[k] = sub(v);
  // Claude Desktop ships its own Node for node bundles; NEXUS uses Electron's built-in Node the same way.
  if (manifest.serverType === 'node' && /^node(\.exe)?$/i.test(command)) {
    // ELECTRON_RUN_AS_NODE is added by the MCP controller (main process) for scripts in the plugins folder.
    command = ctx.execPath;
  }
  if (manifest.serverType === 'binary' && !path.isAbsolute(command)) command = path.join(ctx.dirname, command);
  return { command, args, env, cwd: ctx.dirname };
}

/** Folder name for an installed bundle. */
export function bundleFolderName(manifest: Pick<McpbManifestSummary, 'name' | 'version'>): string {
  const clean = (s: string) => s.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'plugin';
  return `${clean(manifest.name)}-${clean(manifest.version)}`;
}

export interface InstalledBundle {
  dir: string;
  manifest: McpbManifestSummary;
  iconDataUrl: string | null;
}

/**
 * Extract a .mcpb into <pluginsDir>/<name>-<version>. Extraction happens in a temp folder first and is
 * only moved into place once manifest.json validates, so a bad file never replaces a working install.
 */
export async function installMcpbBundle(
  bundlePath: string,
  pluginsDir: string,
  extractZip: (zip: string, dest: string) => Promise<void>,
): Promise<InstalledBundle> {
  const stat = fs.statSync(bundlePath);
  if (!stat.isFile()) throw new Error('Not a file.');
  if (stat.size > 1024 * 1024 * 1024) throw new Error('Bundle is larger than 1 GB.');
  fs.mkdirSync(pluginsDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(pluginsDir, '.incoming-'));
  try {
    // tar/unzip choke on unknown extensions on some systems; give it a .zip name.
    const zipCopy = path.join(tmp, 'bundle.zip');
    fs.copyFileSync(bundlePath, zipCopy);
    const out = path.join(tmp, 'x');
    await extractZip(zipCopy, out);
    const manifestFile = path.join(out, 'manifest.json');
    if (!fs.existsSync(manifestFile)) throw new Error('This file is not an MCP bundle: manifest.json is missing.');
    // Refuse archives that escaped the folder (zip-slip) by checking every real path.
    const root = fs.realpathSync(out);
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        const real = fs.realpathSync(p);
        if (real !== root && !real.startsWith(root + path.sep)) throw new Error('Bundle contains a path outside its folder.');
        if (e.isDirectory()) walk(p);
      }
    };
    walk(out);
    const manifest = parseMcpbManifest(JSON.parse(fs.readFileSync(manifestFile, 'utf-8')));
    const finalDir = path.join(pluginsDir, bundleFolderName(manifest));
    const backup = `${finalDir}.old-${Date.now()}`;
    if (fs.existsSync(finalDir)) fs.renameSync(finalDir, backup);
    try {
      fs.renameSync(out, finalDir);
    } catch (err) {
      if (fs.existsSync(backup)) fs.renameSync(backup, finalDir);
      throw err;
    }
    if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true, force: true });
    return { dir: finalDir, manifest, iconDataUrl: readIcon(finalDir, manifest.iconPath) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function readIcon(dir: string, icon: string | null): string | null {
  if (!icon) return null;
  const p = path.join(dir, icon);
  if (!p.startsWith(dir + path.sep) || !fs.existsSync(p)) return null;
  const ext = path.extname(p).toLowerCase();
  const mime = ext === '.png' ? 'image/png' : ext === '.svg' ? 'image/svg+xml' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : null;
  if (!mime || fs.statSync(p).size > 512 * 1024) return null;
  return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
}

/** Remove an installed bundle folder, only when it really lives inside pluginsDir. */
export function removeBundleDir(pluginsDir: string, dir: string): void {
  const root = path.resolve(pluginsDir);
  const target = path.resolve(dir);
  if (!target.startsWith(root + path.sep)) throw new Error('Refusing to delete a folder outside the plugins folder.');
  fs.rmSync(target, { recursive: true, force: true });
}
