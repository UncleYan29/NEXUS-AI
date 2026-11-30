import { ChildProcessWithoutNullStreams, spawn } from 'child_process';
import { parseShellArgsString, parseSseLines } from '../src/utils/nexusLogic';
import { McpToolSchema, McpTransport } from '../src/types/nexus';

export interface McpServerConnectConfig {
  id: string;
  name: string;
  transport: McpTransport;
  endpoint: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpRuntimeState {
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

interface PendingRpc {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface McpConnection {
  config: McpServerConnectConfig;
  state: McpRuntimeState;
  nextId: number;
  generation: number;
  pending: Map<number, PendingRpc>;
  // stdio fields
  proc?: ChildProcessWithoutNullStreams;
  stdoutBuffer?: Buffer;
  stderrTail?: string;
  // http fields
  httpSessionId?: string;
  // sse fields
  sseAbort?: AbortController;
  ssePostUrl?: string;
}

const DEFAULT_TIMEOUT_MS = 15000;

function isAllowedMcpUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    // Block cloud metadata SSRF
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return { ok: false, error: 'Blocked restricted metadata address.' };
    }
    const isLocalOrLan =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.');
    if (parsed.protocol === 'https:') {
      return { ok: true, url: parsed };
    }
    if (parsed.protocol === 'http:' && isLocalOrLan) {
      return { ok: true, url: parsed };
    }
    return {
      ok: false,
      error: 'Remote MCP endpoints must use HTTPS (or http://localhost / local LAN).',
    };
  } catch {
    return { ok: false, error: 'Invalid MCP URL.' };
  }
}

class McpManager {
  private connections = new Map<string, McpConnection>();
  private generations = new Map<string, number>();
  private inFlight = new Set<string>();

  getStatus(id: string): McpRuntimeState | null {
    return this.connections.get(id)?.state ?? null;
  }

  getAllStates(): McpRuntimeState[] {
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
        out.push({
          serverId: conn.config.id,
          serverName: conn.config.name,
          tool,
        });
      }
    }
    return out;
  }

  async connectServer(config: McpServerConnectConfig): Promise<McpRuntimeState> {
    const started = Date.now();
    await this.disconnectServer(config.id);
    const generation = (this.generations.get(config.id) ?? 0) + 1;
    this.generations.set(config.id, generation);

    const state: McpRuntimeState = {
      id: config.id,
      name: config.name,
      transport: config.transport,
      endpoint: config.endpoint,
      status: 'connecting',
      pid: null,
      tools: [],
      lastError: null,
    };

    const conn: McpConnection = {
      config,
      state,
      nextId: 1,
      generation,
      pending: new Map(),
      stdoutBuffer: Buffer.alloc(0),
      stderrTail: '',
    };
    this.connections.set(config.id, conn);

    try {
      if (config.transport === 'stdio') {
        await this.startStdioProcess(conn);
      } else if (config.transport === 'sse') {
        const urlCheck = isAllowedMcpUrl(config.endpoint);
        if (!urlCheck.ok) throw new Error(urlCheck.error);
        await this.startSseConnection(conn, urlCheck.url.toString());
      } else {
        const urlCheck = isAllowedMcpUrl(config.endpoint);
        if (!urlCheck.ok) throw new Error(urlCheck.error);
      }

      // Standard MCP handshake: initialize -> notifications/initialized -> tools/list
      await this.sendRpc(conn, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          roots: { listChanged: false },
          sampling: {},
        },
        clientInfo: {
          name: 'NEXUS-AI',
          version: '2.4.7',
        },
      });

      await this.sendNotification(conn, 'notifications/initialized', {});
      const toolsResult = (await this.sendRpc(conn, 'tools/list', {})) as {
        tools?: McpToolSchema[];
      };

      const tools = Array.isArray(toolsResult?.tools)
        ? toolsResult.tools.filter((t) => typeof t?.name === 'string')
        : [];

      conn.state.tools = tools;
      conn.state.status = 'connected';
      conn.state.latencyMs = Math.max(1, Date.now() - started);
      conn.state.lastError = null;
      return conn.state;
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const stderrNote = conn.stderrTail?.trim() ? ` (${conn.stderrTail.trim().slice(-180)})` : '';
      conn.state.status = 'error';
      conn.state.lastError = `${errMsg}${stderrNote}`;
      this.cleanupConnectionResources(conn);
      return conn.state;
    }
  }

  async disconnectServer(id: string): Promise<void> {
    const conn = this.connections.get(id);
    if (!conn) return;
    this.cleanupConnectionResources(conn);
    this.connections.delete(id);
  }

  async listTools(id: string): Promise<McpToolSchema[]> {
    const conn = this.connections.get(id);
    if (!conn || conn.state.status !== 'connected') {
      throw new Error('MCP server is not connected.');
    }
    const res = (await this.sendRpc(conn, 'tools/list', {})) as { tools?: McpToolSchema[] };
    const tools = Array.isArray(res?.tools) ? res.tools : [];
    conn.state.tools = tools;
    return tools;
  }

  async callTool(
    id: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30000,
  ): Promise<{ contentText: string; raw: unknown; isError: boolean }> {
    if (this.inFlight.has(id)) {
      throw new Error(
        `MCP server "${id}" is busy with another in-flight call — wait for it to finish, then retry.`,
      );
    }
    const conn = this.connections.get(id);
    if (!conn || conn.state.status !== 'connected') {
      throw new Error(`MCP server "${id}" is not connected.`);
    }

    this.inFlight.add(id);
    try {
      const res = (await this.sendRpc(
        conn,
        'tools/call',
        {
          name: toolName,
          arguments: args || {},
        },
        timeoutMs,
      )) as {
        isError?: boolean;
        content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>;
      };

      const parts = Array.isArray(res?.content) ? res.content : [];
      const textPieces = parts.map((p) => {
        if (typeof p.text === 'string') return p.text;
        if (p.type === 'image' && p.mimeType) return `[Image ${p.mimeType}]`;
        return JSON.stringify(p);
      });
      const contentText =
        textPieces.join('\n').trim() || (res !== undefined ? JSON.stringify(res, null, 2) : '');

      return {
        contentText,
        raw: res,
        isError: Boolean(res?.isError),
      };
    } finally {
      this.inFlight.delete(id);
    }
  }

  async shutdownAll(): Promise<void> {
    const ids = Array.from(this.connections.keys());
    await Promise.all(ids.map((id) => this.disconnectServer(id)));
  }

  private cleanupConnectionResources(conn: McpConnection): void {
    for (const [reqId, pending] of conn.pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('MCP connection closed.'));
      conn.pending.delete(reqId);
    }
    if (conn.sseAbort) {
      conn.sseAbort.abort();
      conn.sseAbort = undefined;
    }
    if (conn.proc && !conn.proc.killed) {
      try {
        conn.proc.stdin.end();
      } catch {
        // ignore
      }
      try {
        conn.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    conn.state.pid = null;
  }

  private async startStdioProcess(conn: McpConnection): Promise<void> {
    const tokens =
      Array.isArray(conn.config.args) && conn.config.args.length > 0
        ? [conn.config.endpoint.trim(), ...conn.config.args]
        : parseShellArgsString(conn.config.endpoint);

    if (tokens.length === 0 || !tokens[0]) {
      throw new Error('Empty stdio command.');
    }

    const [cmd, ...args] = tokens;
    const proc = spawn(cmd, args, {
      cwd: conn.config.cwd || process.cwd(),
      env: { ...process.env, ...(conn.config.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    conn.proc = proc;
    conn.state.pid = proc.pid ?? null;

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        proc.removeListener('spawn', onSpawn);
        reject(new Error(`Failed to spawn "${cmd}": ${err.message}`));
      };
      const onSpawn = () => {
        proc.removeListener('error', onError);
        resolve();
      };
      proc.once('error', onError);
      proc.once('spawn', onSpawn);
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      conn.stderrTail = ((conn.stderrTail || '') + chunk.toString('utf-8')).slice(-1200);
    });

    proc.stdout.on('data', (chunk: Buffer) => {
      this.handleStdioStdout(conn, chunk);
    });

    proc.on('exit', (code, signal) => {
      conn.state.pid = null;
      if (conn.state.status === 'connected' || conn.state.status === 'connecting') {
        conn.state.status = 'error';
        conn.state.lastError = `Process exited (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
      }
      for (const [reqId, pending] of conn.pending.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(conn.state.lastError || 'MCP stdio process terminated.'));
        conn.pending.delete(reqId);
      }
    });
  }

  private handleStdioStdout(conn: McpConnection, chunk: Buffer): void {
    conn.stdoutBuffer = Buffer.concat([conn.stdoutBuffer || Buffer.alloc(0), chunk]);

    while (conn.stdoutBuffer.length > 0) {
      const textStart = conn.stdoutBuffer.subarray(0, Math.min(64, conn.stdoutBuffer.length)).toString('utf-8');
      // Support Content-Length LSP-style framing if present
      if (/^Content-Length:\s*\d+/i.test(textStart)) {
        const headerEnd = conn.stdoutBuffer.indexOf('\r\n\r\n');
        const altEnd = headerEnd === -1 ? conn.stdoutBuffer.indexOf('\n\n') : -1;
        const sepIdx = headerEnd !== -1 ? headerEnd : altEnd;
        const sepLen = headerEnd !== -1 ? 4 : 2;
        if (sepIdx === -1) break;

        const headerStr = conn.stdoutBuffer.subarray(0, sepIdx).toString('utf-8');
        const match = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          conn.stdoutBuffer = conn.stdoutBuffer.subarray(sepIdx + sepLen);
          continue;
        }
        const len = Number(match[1]);
        if (conn.stdoutBuffer.length < sepIdx + sepLen + len) break;
        const body = conn.stdoutBuffer.subarray(sepIdx + sepLen, sepIdx + sepLen + len).toString('utf-8');
        conn.stdoutBuffer = conn.stdoutBuffer.subarray(sepIdx + sepLen + len);
        this.dispatchRpcLine(conn, body);
        continue;
      }

      // Standard MCP newline-delimited JSON-RPC
      const nlIdx = conn.stdoutBuffer.indexOf('\n');
      if (nlIdx === -1) break;
      const line = conn.stdoutBuffer.subarray(0, nlIdx).toString('utf-8').trim();
      conn.stdoutBuffer = conn.stdoutBuffer.subarray(nlIdx + 1);
      if (line) {
        this.dispatchRpcLine(conn, line);
      }
    }
  }

  private dispatchRpcLine(conn: McpConnection, rawJson: string): void {
    try {
      const msg = JSON.parse(rawJson) as {
        id?: number | string;
        result?: unknown;
        error?: { code?: number; message?: string; data?: unknown };
      };
      if (msg.id !== undefined && msg.id !== null) {
        const numericId = Number(msg.id);
        const pending = conn.pending.get(numericId);
        if (pending) {
          clearTimeout(pending.timer);
          conn.pending.delete(numericId);
          if (msg.error) {
            pending.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ''}`));
          } else {
            pending.resolve(msg.result);
          }
        }
      }
    } catch {
      // Ignore non-JSON diagnostic log lines printed to stdout by third-party MCP tools
    }
  }

  private async startSseConnection(conn: McpConnection, sseUrl: string): Promise<void> {
    const abort = new AbortController();
    conn.sseAbort = abort;

    const resp = await fetch(sseUrl, {
      method: 'GET',
      signal: abort.signal,
      headers: {
        Accept: 'text/event-stream',
        'User-Agent': 'NEXUS-AI-MCP/2.4.7',
        ...(conn.config.headers || {}),
      },
    });

    if (!resp.ok || !resp.body) {
      throw new Error(`SSE endpoint returned HTTP ${resp.status}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let carry = '';
    let endpointResolved = false;

    const endpointPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!endpointResolved) {
          reject(new Error('Timed out waiting for SSE endpoint event.'));
        }
      }, 6000);

      (async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              if (!endpointResolved) {
                clearTimeout(timer);
                reject(new Error('SSE stream closed before emitting endpoint.'));
              }
              break;
            }
            const text = decoder.decode(value, { stream: true });
            const parsed = parseSseLines(carry, text);
            carry = parsed.rest;
            for (const ev of parsed.events) {
              if (ev.event === 'endpoint' && !endpointResolved) {
                endpointResolved = true;
                clearTimeout(timer);
                const resolved = new URL(ev.data.trim(), sseUrl).toString();
                resolve(resolved);
              } else if (ev.event === 'message') {
                this.dispatchRpcLine(conn, ev.data);
              }
            }
          }
        } catch (err: unknown) {
          if (!endpointResolved) {
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error('SSE stream error'));
          }
        }
      })();
    });

    conn.ssePostUrl = await endpointPromise;
  }

  private async sendNotification(
    conn: McpConnection,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const payload = {
      jsonrpc: '2.0',
      method,
      params,
    };

    if (conn.config.transport === 'stdio') {
      if (!conn.proc || !conn.proc.stdin.writable) return;
      conn.proc.stdin.write(`${JSON.stringify(payload)}\n`);
      return;
    }

    const targetUrl =
      conn.config.transport === 'sse' ? conn.ssePostUrl || conn.config.endpoint : conn.config.endpoint;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(conn.config.headers || {}),
    };
    if (conn.httpSessionId) {
      headers['Mcp-Session-Id'] = conn.httpSessionId;
    }

    await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  private sendRpc(
    conn: McpConnection,
    method: string,
    params: Record<string, unknown>,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  ): Promise<unknown> {
    const id = conn.nextId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    if (conn.config.transport === 'stdio') {
      return new Promise((resolve, reject) => {
        if (!conn.proc || !conn.proc.stdin.writable) {
          reject(new Error('MCP stdio process is not writable.'));
          return;
        }
        const timer = setTimeout(() => {
          conn.pending.delete(id);
          reject(new Error(`MCP stdio request "${method}" timed out after ${timeoutMs}ms.`));
        }, timeoutMs);

        conn.pending.set(id, { resolve, reject, timer });
        conn.proc.stdin.write(`${JSON.stringify(payload)}\n`, (err) => {
          if (err) {
            clearTimeout(timer);
            conn.pending.delete(id);
            reject(err);
          }
        });
      });
    }

    if (conn.config.transport === 'sse') {
      return new Promise((resolve, reject) => {
        const postUrl = conn.ssePostUrl || conn.config.endpoint;
        const timer = setTimeout(() => {
          conn.pending.delete(id);
          reject(new Error(`MCP SSE request "${method}" timed out after ${timeoutMs}ms.`));
        }, timeoutMs);

        conn.pending.set(id, { resolve, reject, timer });

        fetch(postUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(conn.config.headers || {}),
          },
          body: JSON.stringify(payload),
        })
          .then(async (resp) => {
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}`);
            }
            const ct = resp.headers.get('content-type') || '';
            if (ct.includes('application/json')) {
              const json = (await resp.json()) as {
                id?: number;
                result?: unknown;
                error?: { message?: string };
              };
              const pending = conn.pending.get(id);
              if (pending && json && ('result' in json || 'error' in json)) {
                clearTimeout(pending.timer);
                conn.pending.delete(id);
                if (json.error) {
                  pending.reject(new Error(json.error.message || 'MCP error'));
                } else {
                  pending.resolve(json.result);
                }
              }
            }
          })
          .catch((err) => {
            const pending = conn.pending.get(id);
            if (pending) {
              clearTimeout(pending.timer);
              conn.pending.delete(id);
              pending.reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
      });
    }

    // Streamable HTTP transport
    return (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'User-Agent': 'NEXUS-AI-MCP/2.4.7',
          ...(conn.config.headers || {}),
        };
        if (conn.httpSessionId) {
          headers['Mcp-Session-Id'] = conn.httpSessionId;
        }

        const resp = await fetch(conn.config.endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const sid = resp.headers.get('mcp-session-id');
        if (sid) conn.httpSessionId = sid;

        if (!resp.ok) {
          const textErr = await resp.text().catch(() => '');
          throw new Error(`HTTP ${resp.status}${textErr ? `: ${textErr.slice(0, 140)}` : ''}`);
        }

        const contentType = resp.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream')) {
          const rawSse = await resp.text();
          const parsed = parseSseLines('', rawSse.endsWith('\n\n') ? rawSse : `${rawSse}\n\n`);
          for (const ev of parsed.events) {
            try {
              const obj = JSON.parse(ev.data) as {
                id?: number;
                result?: unknown;
                error?: { message?: string };
              };
              if (obj.id === id || obj.result !== undefined || obj.error) {
                if (obj.error) throw new Error(obj.error.message || 'MCP HTTP error');
                return obj.result;
              }
            } catch {
              // continue scanning SSE events
            }
          }
          throw new Error('No JSON-RPC payload returned in SSE HTTP response.');
        }

        const data = (await resp.json()) as {
          result?: unknown;
          error?: { message?: string };
        };
        if (data.error) {
          throw new Error(data.error.message || 'MCP HTTP JSON-RPC error');
        }
        return data.result;
      } finally {
        clearTimeout(timer);
      }
    })();
  }
}

export const mcpManager = new McpManager();
