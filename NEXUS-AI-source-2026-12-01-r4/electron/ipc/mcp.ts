import { ChildProcessWithoutNullStreams, execFileSync, spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import type { BrowserWindow, Dialog, IpcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
// Official MCP SDK: protocol, handshake, version negotiation, ping, pagination, HTTP/SSE transports.
// NEXUS keeps its own stdio launcher (Windows .cmd handling, tree kill) as a custom Transport.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  ErrorCode,
  JSONRPCMessageSchema,
  ListRootsRequestSchema,
  McpError,
  ToolListChangedNotificationSchema,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpToolSchema, McpTransport } from '../../src/types/nexus';
import { parseShellArgsString } from '../../src/utils/nexusLogic';
import { assertNonEmptyString, sanitizeStringMap, validateMcpEndpointUrl } from '../security';

export interface ElectronMcpConnectConfig {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface ElectronMcpRuntimeState {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  status: 'connected' | 'connecting' | 'standby' | 'error';
  pid: number | null;
  latencyMs?: number;
  tools: McpToolSchema[];
  lastError: string | null;
}

interface McpConnection {
  config: ElectronMcpConnectConfig;
  state: ElectronMcpRuntimeState;
  generation: number;
  client?: Client;
  stdio?: NexusStdioTransport;
  closing?: boolean;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
const CLIENT_INFO = { name: 'NEXUS-AI', version: '2.4.7' };
const USER_AGENT = 'NEXUS-AI-MCP/2.4.7';
const MAX_TOOL_PAGES = 50;
const CMD_UNSAFE = /[&|<>^%!"\r\n]/;

/** Quote a token for cmd.exe. Tokens with cmd metacharacters are refused (CVE-2024-27980 class). */
function quoteForCmd(token: string): string {
  if (CMD_UNSAFE.test(token)) {
    throw new Error(`Argument "${token}" contains characters that are unsafe to pass through cmd.exe.`);
  }
  return /[\s()]/.test(token) || token === '' ? `"${token}"` : token;
}

/**
 * Work out how to start an MCP stdio command on this OS.
 * On Windows, `npx`, `pnpm`, etc. are .cmd shims that Node refuses to spawn without a shell,
 * so they are resolved with `where` and launched through cmd.exe with safely quoted arguments.
 */
export function resolveSpawnPlan(
  cmd: string,
  args: string[],
  opts: { platform?: NodeJS.Platform; which?: (name: string) => string | null } = {},
): { file: string; args: string[]; shell: boolean } {
  const platform = opts.platform ?? process.platform;
  if (platform !== 'win32') return { file: cmd, args, shell: false };

  let resolved = cmd;
  const hasDir = /[\\/]/.test(cmd);
  const ext = path.win32.extname(cmd).toLowerCase();
  if (!hasDir) {
    const which =
      opts.which ??
      ((name: string) => {
        try {
          const out = execFileSync('where', [name], { encoding: 'utf-8', windowsHide: true, timeout: 4000 });
          const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          // Prefer a real executable or a .cmd shim over an extensionless POSIX script.
          return (
            lines.find((l) => /\.(exe|cmd|bat|com)$/i.test(l)) ?? lines[0] ?? null
          );
        } catch {
          return null;
        }
      });
    const hit = which(cmd);
    if (!hit) {
      throw new Error(
        `"${cmd}" was not found on PATH. Install it (for example Node.js for npx, or uv for uvx) or use the full path.`,
      );
    }
    resolved = hit;
  }
  const finalExt = path.win32.extname(resolved).toLowerCase() || ext;
  if (finalExt === '.cmd' || finalExt === '.bat') {
    const line = [quoteForCmd(resolved), ...args.map(quoteForCmd)].join(' ');
    return { file: line, args: [], shell: true };
  }
  return { file: resolved, args, shell: false };
}

function killTree(pid: number | undefined): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } else {
      process.kill(pid, 'SIGTERM');
    }
  } catch {
    // already exited
  }
}


/**
 * stdio Transport for the SDK Client, using NEXUS's own launcher:
 * Windows .cmd shims via cmd.exe with safe quoting, hidden window, whole-tree kill on close.
 * Accepts newline-delimited JSON (the MCP spec) and tolerates Content-Length framed output
 * and non-JSON log lines that some servers print on stdout.
 */
export class NexusStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T) => void;

  proc?: ChildProcessWithoutNullStreams;
  stderrTail = '';
  exitReason: string | null = null;
  private buf = Buffer.alloc(0);
  private closed = false;

  constructor(
    private readonly opts: { command: string; args: string[]; cwd?: string; env?: Record<string, string> },
  ) {}

  get pid(): number | null {
    return this.proc?.pid ?? null;
  }

  async start(): Promise<void> {
    if (this.proc) throw new Error('NexusStdioTransport already started.');
    const plan = resolveSpawnPlan(this.opts.command, this.opts.args);
    const proc = spawn(plan.file, plan.args, {
      cwd: this.opts.cwd || process.cwd(),
      env: { ...process.env, ...(this.opts.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: plan.shell,
      windowsHide: true,
    });
    this.proc = proc;
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        proc.removeListener('spawn', onSpawn);
        reject(new Error(`Failed to start "${this.opts.command}": ${err.message}`));
      };
      const onSpawn = () => {
        proc.removeListener('error', onError);
        resolve();
      };
      proc.once('error', onError);
      proc.once('spawn', onSpawn);
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf-8')).slice(-2000);
    });
    proc.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    proc.stdin.on('error', (err) => this.onerror?.(err));
    proc.on('error', (err) => this.onerror?.(err));
    proc.on('exit', (code, signal) => {
      const tail = this.stderrTail.trim() ? `: ${this.stderrTail.trim().slice(-300)}` : '';
      this.exitReason = `Server process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})${tail}`;
      this.finish();
    });
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const proc = this.proc;
    if (!proc || this.closed || !proc.stdin.writable) throw new Error('MCP stdio process is not running.');
    await new Promise<void>((resolve, reject) => {
      proc.stdin.write(`${JSON.stringify(message)}\n`, (err) => (err ? reject(err) : resolve()));
    });
  }

  async close(): Promise<void> {
    this.closeSync();
  }

  /** Synchronous stop, used on app quit. */
  closeSync(): void {
    const proc = this.proc;
    if (proc && proc.exitCode === null) {
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      // uvx/npx start child processes; kill the whole tree so nothing keeps the app's socket.
      killTree(proc.pid);
    }
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.onclose?.();
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length > 0) {
      const textStart = this.buf.subarray(0, Math.min(64, this.buf.length)).toString('utf-8');
      if (/^Content-Length:\s*\d+/i.test(textStart)) {
        const crlf = this.buf.indexOf('\r\n\r\n');
        const lf = crlf === -1 ? this.buf.indexOf('\n\n') : -1;
        const sepIdx = crlf !== -1 ? crlf : lf;
        const sepLen = crlf !== -1 ? 4 : 2;
        if (sepIdx === -1) break;
        const match = this.buf.subarray(0, sepIdx).toString('utf-8').match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          this.buf = this.buf.subarray(sepIdx + sepLen);
          continue;
        }
        const len = Number(match[1]);
        if (this.buf.length < sepIdx + sepLen + len) break;
        const body = this.buf.subarray(sepIdx + sepLen, sepIdx + sepLen + len).toString('utf-8');
        this.buf = this.buf.subarray(sepIdx + sepLen + len);
        this.deliver(body);
        continue;
      }
      const nl = this.buf.indexOf('\n');
      if (nl === -1) break;
      const line = this.buf.subarray(0, nl).toString('utf-8').trim();
      this.buf = this.buf.subarray(nl + 1);
      if (line) this.deliver(line);
    }
  }

  private deliver(raw: string): void {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return; // diagnostic text printed on stdout
    }
    const parsed = JSONRPCMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.onerror?.(new Error(`Invalid JSON-RPC message from server: ${raw.slice(0, 200)}`));
      return;
    }
    this.onmessage?.(parsed.data);
  }
}

function describeError(err: unknown, what: string, timeoutMs: number): string {
  if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
    return `MCP ${what} timed out after ${Math.round(timeoutMs / 1000)}s.`;
  }
  return err instanceof Error ? err.message : String(err);
}

export class ElectronMcpController {
  private connections = new Map<string, McpConnection>();
  private generations = new Map<string, number>();
  private queues = new Map<string, Promise<unknown>>();
  private stateListener: ((state: ElectronMcpRuntimeState) => void) | null = null;
  private permissionsFile: string | null;

  private readonly pluginsDir: string | null;
  /** Abort handles for running and queued tool calls, per server. */
  private readonly inflight = new Map<string, Set<AbortController>>();

  constructor(userDataDir?: string, opts: { pluginsDir?: string; selfExecPath?: string } = {}) {
    this.permissionsFile = userDataDir ? path.join(userDataDir, 'mcp-permissions.json') : null;
    this.pluginsDir = opts.pluginsDir ?? (userDataDir ? path.join(userDataDir, 'plugins') : null);
    this.selfExecPath = opts.selfExecPath ?? process.execPath;
  }

  private readonly selfExecPath: string;

  /**
   * Node-type plugin bundles run on NEXUS's own built-in Node (like Claude Desktop does), which needs
   * ELECTRON_RUN_AS_NODE. The renderer can't set that variable; it is added here only when the command
   * is this app's executable and the script lives inside the installed plugins folder.
   */
  bundleNodeEnv(command: string, args: string[]): Record<string, string> {
    if (!this.pluginsDir || args.length === 0) return {};
    const same = (a: string, b: string) =>
      process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
    if (!same(command, this.selfExecPath)) return {};
    const script = path.resolve(args[0]);
    const root = path.resolve(this.pluginsDir) + path.sep;
    const inside = process.platform === 'win32' ? script.toLowerCase().startsWith(root.toLowerCase()) : script.startsWith(root);
    return inside ? { ELECTRON_RUN_AS_NODE: '1' } : {};
  }

  onStateChange(listener: (state: ElectronMcpRuntimeState) => void): void {
    this.stateListener = listener;
  }

  private emitState(conn: McpConnection): void {
    this.stateListener?.({ ...conn.state, tools: [...conn.state.tools] });
  }

  // ---------- permissions (persisted in userData, enforced in the main process) ----------
  private readPermissions(): {
    tools: Record<string, 'allow'>;
    commands: Record<string, string>;
    mode?: 'restricted' | 'full';
  } {
    if (!this.permissionsFile) return { tools: {}, commands: {}, mode: this.memMode };
    try {
      const raw = JSON.parse(fs.readFileSync(this.permissionsFile, 'utf-8'));
      return { tools: raw.tools || {}, commands: raw.commands || {}, mode: raw.mode === 'full' ? 'full' : 'restricted' };
    } catch {
      return { tools: {}, commands: {}, mode: 'restricted' };
    }
  }

  private memMode: 'restricted' | 'full' = 'restricted';

  /** Restricted (default): ask before every AI tool call. Full access: run without asking. */
  getApprovalMode(): 'restricted' | 'full' {
    return this.readPermissions().mode === 'full' ? 'full' : 'restricted';
  }

  setApprovalMode(mode: 'restricted' | 'full'): 'restricted' | 'full' {
    const clean = mode === 'full' ? 'full' : 'restricted';
    this.memMode = clean;
    const p = this.readPermissions();
    p.mode = clean;
    this.writePermissions(p);
    return clean;
  }

  /** True when an AI-requested call must be confirmed by the user. */
  needsApproval(serverId: string, toolName: string): boolean {
    return this.getApprovalMode() !== 'full' && !this.isToolAlwaysAllowed(serverId, toolName);
  }

  private writePermissions(p: {
    tools: Record<string, 'allow'>;
    commands: Record<string, string>;
    mode?: 'restricted' | 'full';
  }): void {
    if (!this.permissionsFile) return;
    fs.writeFileSync(this.permissionsFile, JSON.stringify(p, null, 2), 'utf-8');
  }

  isToolAlwaysAllowed(serverId: string, toolName: string): boolean {
    return this.readPermissions().tools[`${serverId}::${toolName}`] === 'allow';
  }

  setToolAlwaysAllowed(serverId: string, toolName: string): void {
    const p = this.readPermissions();
    p.tools[`${serverId}::${toolName}`] = 'allow';
    this.writePermissions(p);
  }

  static commandFingerprint(cfg: Pick<ElectronMcpConnectConfig, 'endpoint' | 'args' | 'cwd' | 'transport'>): string {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify([cfg.transport, cfg.endpoint, cfg.args ?? [], cfg.cwd ?? '']))
      .digest('hex');
  }

  isCommandApproved(cfg: ElectronMcpConnectConfig): boolean {
    return Boolean(this.readPermissions().commands[ElectronMcpController.commandFingerprint(cfg)]);
  }

  approveCommand(cfg: ElectronMcpConnectConfig): void {
    const p = this.readPermissions();
    p.commands[ElectronMcpController.commandFingerprint(cfg)] = cfg.name;
    this.writePermissions(p);
  }

  getStatus(id: string): ElectronMcpRuntimeState | null {
    return this.connections.get(id)?.state ?? null;
  }

  getAllStates(): ElectronMcpRuntimeState[] {
    return Array.from(this.connections.values()).map((c) => c.state);
  }

  getAllDiscoveredTools(enabledIds?: Set<string>): Array<{
    serverId: string;
    serverName: string;
    tool: McpToolSchema;
  }> {
    const out: Array<{ serverId: string; serverName: string; tool: McpToolSchema }> = [];
    for (const conn of this.connections.values()) {
      if (enabledIds && !enabledIds.has(conn.config.id)) continue;
      if (conn.state.status !== 'connected') continue;
      for (const tool of conn.state.tools) {
        out.push({ serverId: conn.config.id, serverName: conn.config.name, tool });
      }
    }
    return out;
  }

  static sanitizeConfig(rawConfig: ElectronMcpConnectConfig): ElectronMcpConnectConfig {
    const timeout = Number(rawConfig.timeoutMs);
    return {
      id: assertNonEmptyString(rawConfig.id, 'id', 256),
      name: assertNonEmptyString(rawConfig.name, 'name', 256),
      transport: rawConfig.transport,
      endpoint: assertNonEmptyString(rawConfig.endpoint, 'endpoint', 2048),
      args: Array.isArray(rawConfig.args)
        ? rawConfig.args.filter((a): a is string => typeof a === 'string')
        : undefined,
      cwd: typeof rawConfig.cwd === 'string' && rawConfig.cwd.trim() ? rawConfig.cwd.trim() : undefined,
      env: sanitizeStringMap(rawConfig.env, true),
      headers: sanitizeStringMap(rawConfig.headers, false),
      timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? Math.min(timeout, 30 * 60_000) : undefined,
    };
  }

  private buildTransport(conn: McpConnection): Transport {
    const { config } = conn;
    if (config.transport === 'stdio') {
      const isWin = process.platform === 'win32';
      const tokens =
        Array.isArray(config.args) && config.args.length > 0
          ? [config.endpoint.trim(), ...config.args]
          : parseShellArgsString(config.endpoint, isWin);
      if (tokens.length === 0 || !tokens[0]) throw new Error('Empty stdio command.');
      const [command, ...args] = tokens;
      const env = { ...(config.env || {}), ...this.bundleNodeEnv(command, args) };
      const t = new NexusStdioTransport({ command, args, cwd: config.cwd, env });
      conn.stdio = t;
      return t;
    }
    const url = validateMcpEndpointUrl(config.endpoint);
    const requestInit: RequestInit = { headers: { 'User-Agent': USER_AGENT, ...(config.headers || {}) } };
    // The SDK rejects an SSE "endpoint" event that points to a different origin.
    return config.transport === 'sse'
      ? new SSEClientTransport(url, { requestInit })
      : new StreamableHTTPClientTransport(url, { requestInit });
  }

  async connectServer(rawConfig: ElectronMcpConnectConfig): Promise<ElectronMcpRuntimeState> {
    const config = ElectronMcpController.sanitizeConfig(rawConfig);
    if (config.transport !== 'stdio' && config.transport !== 'http' && config.transport !== 'sse') {
      throw new Error(`Unsupported MCP transport: ${String(config.transport)}`);
    }

    const started = Date.now();
    await this.disconnectServer(config.id);
    const generation = (this.generations.get(config.id) ?? 0) + 1;
    this.generations.set(config.id, generation);

    const state: ElectronMcpRuntimeState = {
      id: config.id,
      name: config.name,
      transport: config.transport,
      endpoint: config.endpoint,
      status: 'connecting',
      pid: null,
      tools: [],
      lastError: null,
    };
    const conn: McpConnection = { config, state, generation };
    this.connections.set(config.id, conn);

    try {
      // Only advertise what NEXUS implements: roots (the server's working folder).
      const client = new Client(CLIENT_INFO, { capabilities: { roots: { listChanged: false } } });
      client.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: config.cwd
          ? [{ uri: pathToFileURL(config.cwd).href, name: path.basename(config.cwd) || config.cwd }]
          : [],
      }));
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        if (conn.state.status !== 'connected') return;
        await this.refreshTools(conn).catch(() => undefined);
        this.emitState(conn);
      });
      client.onclose = () => {
        if (conn.closing || this.connections.get(config.id) !== conn) return;
        if (conn.state.status === 'connected' || conn.state.status === 'connecting') {
          conn.state.status = 'error';
          conn.state.lastError = conn.stdio?.exitReason ?? 'Connection closed by the MCP server.';
          conn.state.pid = null;
          this.emitState(conn);
        }
      };
      conn.client = client;

      const transport = this.buildTransport(conn);
      await client.connect(transport, { timeout: config.timeoutMs ? Math.min(config.timeoutMs, 120_000) : DEFAULT_TIMEOUT_MS });
      conn.state.pid = conn.stdio?.pid ?? null;

      await this.refreshTools(conn);
      conn.state.status = 'connected';
      conn.state.latencyMs = Math.max(1, Date.now() - started);
      conn.state.lastError = null;
      this.emitState(conn);
      return conn.state;
    } catch (err: unknown) {
      const errMsg = describeError(err, 'handshake', DEFAULT_TIMEOUT_MS);
      const tail = conn.stdio?.stderrTail?.trim();
      const stderrNote = tail && !errMsg.includes(tail.slice(-100)) ? ` (${tail.slice(-300)})` : '';
      conn.state.status = 'error';
      conn.state.lastError = `${conn.stdio?.exitReason && /closed/i.test(errMsg) ? conn.stdio.exitReason : errMsg}${stderrNote}`;
      this.cleanupConnectionResources(conn);
      this.emitState(conn);
      return conn.state;
    }
  }

  /** tools/list with pagination (servers with many tools return them in pages). */
  private async refreshTools(conn: McpConnection): Promise<McpToolSchema[]> {
    if (!conn.client) throw new Error('MCP server is not connected.');
    const tools: McpToolSchema[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
      const res = await conn.client.listTools(cursor ? { cursor } : undefined, { timeout: DEFAULT_TIMEOUT_MS });
      for (const t of res.tools) if (typeof t?.name === 'string') tools.push(t as unknown as McpToolSchema);
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    conn.state.tools = tools;
    return tools;
  }

  async disconnectServer(id: string): Promise<void> {
    const conn = this.connections.get(id);
    this.cancelCalls(id);
    if (!conn) return;
    this.cleanupConnectionResources(conn);
    this.connections.delete(id);
    this.queues.delete(id);
  }

  async listTools(id: string): Promise<McpToolSchema[]> {
    const conn = this.connections.get(id);
    if (!conn || conn.state.status !== 'connected') {
      throw new Error('MCP server is not connected.');
    }
    return this.refreshTools(conn);
  }

  /**
   * Execute a tool. Calls to the same server are queued (most MCP servers, including Blender's,
   * handle one request at a time) instead of failing with "busy".
   */
  async callTool(
    id: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{ contentText: string; raw: unknown; isError: boolean }> {
    const cleanId = assertNonEmptyString(id, 'id', 256);
    const cleanToolName = assertNonEmptyString(toolName, 'toolName', 256);
    const ac = new AbortController();
    let set = this.inflight.get(cleanId);
    if (!set) this.inflight.set(cleanId, (set = new Set()));
    set.add(ac);
    const prev = this.queues.get(cleanId) ?? Promise.resolve();
    const run = prev
      .catch(() => undefined)
      .then(() => {
        if (ac.signal.aborted) throw new Error(`Tool "${cleanToolName}" was cancelled.`);
        return this.callToolNow(cleanId, cleanToolName, args, timeoutMs, ac.signal);
      })
      .finally(() => set!.delete(ac));
    this.queues.set(cleanId, run.catch(() => undefined));
    return run;
  }

  /** Cancel running and queued tool calls (one server, or all when id is omitted). Returns how many. */
  cancelCalls(id?: string): number {
    let n = 0;
    for (const [sid, set] of this.inflight) {
      if (id && sid !== id) continue;
      for (const ac of set) {
        if (!ac.signal.aborted) {
          ac.abort(new Error('Cancelled by the user.'));
          n += 1;
        }
      }
      set.clear();
      // Later calls must not wait behind a call that was abandoned.
      this.queues.delete(sid);
    }
    return n;
  }

  private async callToolNow(
    cleanId: string,
    cleanToolName: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<{ contentText: string; raw: unknown; isError: boolean }> {
    const conn = this.connections.get(cleanId);
    if (!conn || !conn.client || conn.state.status !== 'connected') {
      throw new Error(`MCP server "${cleanId}" is not connected${conn?.state.lastError ? `: ${conn.state.lastError}` : '.'}`);
    }
    const limit = timeoutMs ?? conn.config.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    let res: {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string; resource?: { text?: string; uri?: string } }>;
      structuredContent?: unknown;
    };
    try {
      res = (await conn.client.callTool(
        { name: cleanToolName, arguments: args && typeof args === 'object' ? args : {} },
        undefined,
        // Progress notifications from long jobs (renders, builds) keep the call alive.
        {
          timeout: limit,
          // Stop in the chat aborts the request (the SDK also tells the server it was cancelled).
          signal,
          // Registering onprogress makes the SDK send a progressToken, so servers can report progress.
          onprogress: () => undefined,
          resetTimeoutOnProgress: true,
          maxTotalTimeout: Math.max(limit, 30 * 60_000),
        },
      )) as typeof res;
    } catch (err: unknown) {
      if (signal?.aborted) throw new Error(`Tool "${cleanToolName}" was cancelled.`);
      throw new Error(describeError(err, `tool "${cleanToolName}"`, limit));
    }

    const parts = Array.isArray(res?.content) ? res.content : [];
    const textPieces = parts.map((p) => {
      if (typeof p.text === 'string') return p.text;
      if (p.type === 'image') return `[image ${p.mimeType || ''} returned by tool]`;
      if (p.type === 'resource' && p.resource) return p.resource.text ?? `[resource ${p.resource.uri ?? ''}]`;
      return JSON.stringify(p);
    });
    let contentText = textPieces.join('\n').trim();
    if (!contentText && res?.structuredContent !== undefined) contentText = JSON.stringify(res.structuredContent);
    if (!contentText) contentText = res !== undefined ? JSON.stringify(res) : '';
    return { contentText, raw: res, isError: Boolean(res?.isError) };
  }

  shutdownAllSync(): void {
    for (const conn of this.connections.values()) this.cleanupConnectionResources(conn);
    this.connections.clear();
    this.queues.clear();
  }

  async shutdownAll(): Promise<void> {
    const ids = Array.from(this.connections.keys());
    await Promise.all(ids.map((id) => this.disconnectServer(id)));
  }

  private cleanupConnectionResources(conn: McpConnection): void {
    conn.closing = true;
    // Kill the stdio process tree synchronously (matters on app quit), then let the SDK
    // reject any in-flight requests and close HTTP/SSE streams.
    conn.stdio?.closeSync();
    if (conn.client) void conn.client.close().catch(() => undefined);
    conn.state.pid = null;
  }
}

export function registerMcpIpc(
  ipcMain: IpcMain,
  controller: ElectronMcpController,
  getMainWindow: () => BrowserWindow | null = () => null,
  dialog?: Dialog,
): void {
  controller.onStateChange((state) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send('mcp-state', state);
  });

  const ask = async (opts: Electron.MessageBoxOptions): Promise<number> => {
    if (!dialog) return opts.cancelId ?? 0;
    const win = getMainWindow();
    const res = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return res.response;
  };

  ipcMain.handle('mcp:getStates', () => controller.getAllStates());
  ipcMain.handle('tools:getApprovalMode', () => controller.getApprovalMode());
  ipcMain.handle('tools:setApprovalMode', (_ev, mode: unknown) =>
    controller.setApprovalMode(mode === 'full' ? 'full' : 'restricted'),
  );
  ipcMain.handle('mcp:connect', async (_ev, cfg: unknown) => {
    if (!cfg || typeof cfg !== 'object') throw new Error('Invalid MCP connect payload.');
    const config = ElectronMcpController.sanitizeConfig(cfg as ElectronMcpConnectConfig);
    if (config.transport === 'stdio' && !controller.isCommandApproved(config)) {
      const command = [config.endpoint, ...(config.args ?? [])].join(' ');
      const choice = await ask({
        type: 'warning',
        title: 'Start MCP server',
        message: `Allow NEXUS to start "${config.name}"?`,
        detail: `This runs a program on your computer:\n\n${command}${config.cwd ? `\n\nFolder: ${config.cwd}` : ''}\n\nOnly allow programs you trust.`,
        buttons: ['Allow', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (choice !== 0) {
        return {
          id: config.id,
          name: config.name,
          transport: config.transport,
          endpoint: config.endpoint,
          status: 'error',
          pid: null,
          tools: [],
          lastError: 'Start was not approved.',
        } satisfies ElectronMcpRuntimeState;
      }
      controller.approveCommand(config);
    }
    return await controller.connectServer(config);
  });
  ipcMain.handle('mcp:disconnect', async (_ev, id: unknown) => {
    await controller.disconnectServer(assertNonEmptyString(id, 'id', 256));
    return { ok: true };
  });
  ipcMain.handle('mcp:listTools', async (_ev, id: unknown) =>
    controller.listTools(assertNonEmptyString(id, 'id', 256)),
  );
  ipcMain.handle('mcp:cancelCalls', (_ev, id: unknown) =>
    controller.cancelCalls(typeof id === 'string' && id ? assertNonEmptyString(id, 'id', 256) : undefined),
  );

  ipcMain.handle('mcp:executeTool', async (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') throw new Error('Invalid MCP executeTool payload.');
    const { id, toolName, args, source, timeoutMs } = payload as {
      id?: unknown;
      toolName?: unknown;
      args?: unknown;
      source?: unknown;
      timeoutMs?: unknown;
    };
    const serverId = assertNonEmptyString(id, 'id', 256);
    const tool = assertNonEmptyString(toolName, 'toolName', 256);
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {};

    // Calls requested by the AI need the user's consent; "Always allow" is remembered per tool.
    if (source !== 'manual' && controller.needsApproval(serverId, tool)) {
      const serverName = controller.getStatus(serverId)?.name ?? serverId;
      const argText = JSON.stringify(safeArgs, null, 2);
      const choice = await ask({
        type: 'question',
        title: 'AI tool request',
        message: `The AI wants to run "${tool}" on ${serverName}.`,
        detail: `Arguments:\n${argText.length > 1500 ? `${argText.slice(0, 1500)}\n…` : argText}`,
        buttons: ['Allow once', 'Always allow this tool', 'Deny'],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      });
      if (choice === 2) {
        return { contentText: 'The user denied permission to run this tool.', raw: null, isError: true };
      }
      if (choice === 1) controller.setToolAlwaysAllowed(serverId, tool);
    }
    const t = Number(timeoutMs);
    return await controller.callTool(serverId, tool, safeArgs, Number.isFinite(t) && t >= 1000 ? Math.min(t, 30 * 60_000) : undefined);
  });
}
