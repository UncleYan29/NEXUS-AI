import { FunctionDeclaration, GoogleGenAI, Schema, ThinkingLevel, Type } from '@google/genai';
import { McpToolCallTrace, McpToolSchema } from '../src/types/nexus';
import { validateMcpToolArgs } from '../src/utils/nexusLogic';
import { llamaManager, OpenAiChatMessage, OpenAiToolDef } from './llamaManager';
import { mcpManager } from './mcpManager';
import { readInstalledModels } from './modelHub';

export interface ActiveMcpServerRef {
  id: string;
  name: string;
  transport: 'stdio' | 'sse' | 'http';
  endpoint: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  capabilities?: string[];
}

export interface ChatExecutionRequest {
  requestId?: string;
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  model?: string;
  activeModelMeta?: {
    id?: string;
    name?: string;
    provider?: string;
    modelType?: string;
    baseModel?: string;
    repoUrl?: string;
    isGguf?: boolean;
    localFilePath?: string;
  };
  threadTitle?: string;
  capabilities?: {
    creativity?: number;
    reasoning?: number;
    context?: number;
    multimodal?: number;
  };
  knowledgeNotes?: string[];
  activeTools?: string[];
  activeMcpServers?: ActiveMcpServerRef[];
  sectorContext?: {
    sectorName?: string;
    lat?: number;
    lon?: number;
    temperatureC?: number;
    weatherLabel?: string;
  };
}

export type StreamEmitter = (event: string, payload: unknown) => void;

interface BoundTool {
  alias: string;
  serverId: string;
  serverName: string;
  toolName: string;
  schema: McpToolSchema;
}

const activeAbortControllers = new Map<string, AbortController>();

export function registerChatAbort(requestId: string): AbortController {
  const existing = activeAbortControllers.get(requestId);
  if (existing) existing.abort();
  const controller = new AbortController();
  activeAbortControllers.set(requestId, controller);
  return controller;
}

export function clearChatAbort(requestId?: string): void {
  if (!requestId) return;
  activeAbortControllers.delete(requestId);
}

export function stopChatRequest(requestId: string): boolean {
  const controller = activeAbortControllers.get(requestId);
  if (!controller) return false;
  controller.abort();
  activeAbortControllers.delete(requestId);
  return true;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function jsonSchemaTypeToGemini(typeVal: unknown): Type {
  if (typeof typeVal !== 'string') return Type.STRING;
  switch (typeVal.toLowerCase()) {
    case 'number':
      return Type.NUMBER;
    case 'integer':
      return Type.INTEGER;
    case 'boolean':
      return Type.BOOLEAN;
    case 'array':
      return Type.ARRAY;
    case 'object':
      return Type.OBJECT;
    default:
      return Type.STRING;
  }
}

export function mcpJsonSchemaToGeminiSchema(raw?: Record<string, unknown>): Schema {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawProps = obj.properties && typeof obj.properties === 'object'
    ? (obj.properties as Record<string, Record<string, unknown>>)
    : {};

  const properties: Record<string, Schema> = {};
  for (const [k, propVal] of Object.entries(rawProps)) {
    const pType = jsonSchemaTypeToGemini(propVal?.type);
    const entry: Schema = {
      type: pType,
      description: typeof propVal?.description === 'string' ? propVal.description : undefined,
    };
    if (pType === Type.ARRAY && propVal?.items && typeof propVal.items === 'object') {
      entry.items = {
        type: jsonSchemaTypeToGemini((propVal.items as Record<string, unknown>).type),
      };
    }
    if (pType === Type.OBJECT && propVal?.properties && typeof propVal.properties === 'object') {
      const nested = mcpJsonSchemaToGeminiSchema(propVal);
      entry.properties = nested.properties;
    }
    properties[k] = entry;
  }

  // Gemini requires Type.OBJECT to have non-empty properties
  if (Object.keys(properties).length === 0) {
    properties._input = {
      type: Type.STRING,
      description: 'Optional input argument if no parameters are needed.',
    };
  }

  return {
    type: Type.OBJECT,
    properties,
    required: Array.isArray(obj.required)
      ? obj.required.filter((r): r is string => typeof r === 'string' && r in properties)
      : undefined,
  };
}

function makeToolAlias(serverId: string, toolName: string, usedAliases: Set<string>): string {
  const safeBase = toolName.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48) || 'mcp_tool';
  if (!usedAliases.has(safeBase)) {
    usedAliases.add(safeBase);
    return safeBase;
  }
  const scoped = `${serverId.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 14)}__${safeBase}`.slice(0, 62);
  usedAliases.add(scoped);
  return scoped;
}

async function prepareBoundMcpTools(servers?: ActiveMcpServerRef[]): Promise<BoundTool[]> {
  if (!Array.isArray(servers) || servers.length === 0) return [];

  for (const srv of servers) {
    if (!srv.id || !srv.endpoint) continue;
    const current = mcpManager.getStatus(srv.id);
    if (!current || current.status !== 'connected') {
      await mcpManager.connectServer({
        id: srv.id,
        name: srv.name || srv.id,
        transport: srv.transport,
        endpoint: srv.endpoint,
        args: srv.args,
        cwd: srv.cwd,
        env: srv.env,
        headers: srv.headers,
      });
    }
  }

  const enabledSet = new Set(servers.map((s) => s.id));
  const discovered = mcpManager.getAllDiscoveredTools(enabledSet);
  const usedAliases = new Set<string>();

  return discovered.map((entry) => ({
    alias: makeToolAlias(entry.serverId, entry.tool.name, usedAliases),
    serverId: entry.serverId,
    serverName: entry.serverName,
    toolName: entry.tool.name,
    schema: entry.tool,
  }));
}

async function executeBoundToolCall(
  boundTools: BoundTool[],
  aliasOrName: string,
  args: Record<string, unknown>,
  emit: StreamEmitter,
): Promise<{ trace: McpToolCallTrace; outputText: string }> {
  const match =
    boundTools.find((b) => b.alias === aliasOrName) ||
    boundTools.find((b) => b.toolName === aliasOrName);

  const traceId = `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (!match) {
    const errText = `Tool "${aliasOrName}" is not registered on any connected MCP server.`;
    const trace: McpToolCallTrace = {
      id: traceId,
      serverId: 'unknown',
      serverName: 'MCP',
      toolName: aliasOrName,
      args,
      status: 'error',
      error: errText,
    };
    emit('tool_result', trace);
    return { trace, outputText: errText };
  }

  const runningTrace: McpToolCallTrace = {
    id: traceId,
    serverId: match.serverId,
    serverName: match.serverName,
    toolName: match.toolName,
    args,
    status: 'running',
  };
  emit('tool_start', runningTrace);

  const argCheck = validateMcpToolArgs(match.schema.inputSchema, args);
  if (!argCheck.valid) {
    const errTrace: McpToolCallTrace = {
      ...runningTrace,
      status: 'error',
      durationMs: 1,
      error: argCheck.errorText,
      resultPreview: argCheck.errorText.slice(0, 260),
      fullResult: argCheck.errorText,
    };
    emit('tool_result', errTrace);
    return { trace: errTrace, outputText: argCheck.errorText };
  }

  const started = Date.now();
  try {
    const res = await mcpManager.callTool(match.serverId, match.toolName, args);
    const durationMs = Math.max(1, Date.now() - started);
    const doneTrace: McpToolCallTrace = {
      ...runningTrace,
      status: res.isError ? 'error' : 'success',
      durationMs,
      resultPreview: res.contentText.slice(0, 260),
      fullResult: res.contentText,
      error: res.isError ? res.contentText : undefined,
    };
    emit('tool_result', doneTrace);
    return { trace: doneTrace, outputText: res.contentText };
  } catch (err: unknown) {
    const durationMs = Math.max(1, Date.now() - started);
    const errMsg = err instanceof Error ? err.message : 'Tool execution error';
    const errTrace: McpToolCallTrace = {
      ...runningTrace,
      status: 'error',
      durationMs,
      error: errMsg,
      resultPreview: errMsg,
      fullResult: errMsg,
    };
    emit('tool_result', errTrace);
    return { trace: errTrace, outputText: `Error executing ${match.toolName}: ${errMsg}` };
  }
}

function buildSystemInstruction(body: ChatExecutionRequest, boundTools: BoundTool[], externalMeta: ChatExecutionRequest['activeModelMeta'] | null): string {
  const caps = body.capabilities || {};
  const knowledgeBlock =
    Array.isArray(body.knowledgeNotes) && body.knowledgeNotes.length > 0
      ? `Active Knowledge Context:\n- ${body.knowledgeNotes.join('\n- ')}`
      : '';
  const toolsBlock =
    Array.isArray(body.activeTools) && body.activeTools.length > 0
      ? `Active Cognitive Modes: ${body.activeTools.join(', ')}.`
      : '';
  const mcpBlock =
    boundTools.length > 0
      ? `Connected MCP Tools Available (${boundTools.length}): ${boundTools.map((b) => `${b.alias} (${b.serverName})`).join(', ')}. Use these real MCP tools whenever the user asks to inspect, query, create, or execute actions supported by them.`
      : '';
  const externalModelBlock =
    externalMeta && externalMeta.provider !== 'nexus' && externalMeta.provider !== 'llamacpp'
      ? `Active External Model Profile: "${externalMeta.name}" (Provider: ${externalMeta.provider}, Type: ${externalMeta.modelType || 'Model'}, Base: ${externalMeta.baseModel || 'General'}).`
      : '';
  const sectorBlock =
    body.sectorContext && typeof body.sectorContext.sectorName === 'string'
      ? `Authoritative Live Station Telemetry: Sector "${body.sectorContext.sectorName}", Coordinates ${body.sectorContext.lat ?? 19.421}° lat, ${body.sectorContext.lon ?? 72.113}° lon, Live Ambient ${body.sectorContext.temperatureC ?? 21}°C (${body.sectorContext.weatherLabel || 'Nominal'}).`
      : '';

  return [
    'You are NEXUS AI (v2.4.7), an articulate, thoughtful, human-centric AI assistant whose motto is "Think Further — Humanity Amplified".',
    'Support clean Markdown formatting and fenced code blocks when sharing code, commands, or structured plans.',
    `Conversation Topic: ${body.threadTitle || 'The Future of Humanity'}`,
    `Tuning Profile: Creativity ${caps.creativity ?? 82}%, Reasoning ${caps.reasoning ?? 90}%, Context ${caps.context ?? 88}%, Multimodal ${caps.multimodal ?? 79}%.`,
    sectorBlock,
    externalModelBlock,
    knowledgeBlock,
    toolsBlock,
    mcpBlock,
  ]
    .filter(Boolean)
    .join('\n');
}

export async function runChatOrchestration(
  body: ChatExecutionRequest,
  signal: AbortSignal,
  emit: StreamEmitter,
): Promise<{
  reply: string;
  providerUsed: 'local-llamacpp' | 'gemini-cloud';
  modelLabel: string;
  toolCalls: McpToolCallTrace[];
}> {
  const userMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (!userMessage) {
    throw new Error('Message cannot be empty.');
  }

  const installedMatch =
    typeof body.model === 'string'
      ? readInstalledModels().find((m) => m.id === body.model)
      : undefined;

  const isLocalLlamaCpp =
    body.model === 'llamacpp:active' ||
    body.activeModelMeta?.provider === 'llamacpp' ||
    Boolean(installedMatch?.isLocalGguf);

  const boundTools = await prepareBoundMcpTools(body.activeMcpServers);
  const systemInstruction = buildSystemInstruction(
    body,
    boundTools,
    installedMatch || body.activeModelMeta || null,
  );
  const historyTurns = Array.isArray(body.history) ? body.history.slice(-14) : [];
  const toolTraces: McpToolCallTrace[] = [];

  if (isLocalLlamaCpp) {
    const targetModelName =
      installedMatch?.name || body.activeModelMeta?.name || 'llama-server (Local GGUF)';

    emit('meta', {
      providerUsed: 'local-llamacpp',
      modelLabel: targetModelName,
    });

    // Ensure llama-server is reachable; if not running and localFilePath exists, try starting it
    let status = await llamaManager.getStatus();
    if (!status.running && installedMatch?.localFilePath) {
      status = await llamaManager.startServer({
        modelPath: installedMatch.localFilePath,
        modelId: installedMatch.id,
        modelName: installedMatch.name,
      });
    }
    if (!status.running) {
      throw new Error(
        `Local llama.cpp server is not running on ${status.url}. Start llama-server in the Models Hub (or launch llama-server externally) to chat with local GGUF models.`,
      );
    }

    const messages: OpenAiChatMessage[] = [
      { role: 'system', content: systemInstruction },
      ...historyTurns.map((h) => ({
        role: h.role as 'user' | 'assistant',
        content: h.content,
      })),
      { role: 'user', content: userMessage },
    ];

    const openAiTools: OpenAiToolDef[] = boundTools.map((b) => ({
      type: 'function',
      function: {
        name: b.alias,
        description: b.schema.description || `MCP tool ${b.toolName} from ${b.serverName}`,
        parameters: (b.schema.inputSchema && typeof b.schema.inputSchema === 'object'
          ? b.schema.inputSchema
          : { type: 'object', properties: {} }),
      },
    }));

    let finalReply = '';

    for (let step = 0; step < 6; step++) {
      if (signal.aborted) throw new Error('Generation stopped by user.');
      let stepText = '';
      const result = await llamaManager.streamLlamaCompletion({
        messages,
        tools: openAiTools.length > 0 ? openAiTools : undefined,
        model: status.activeModelName || targetModelName,
        signal,
        onToken: (delta) => {
          stepText += delta;
          emit('token', { delta });
        },
      });

      if (result.toolCalls.length === 0) {
        finalReply += stepText;
        break;
      }

      messages.push({
        role: 'assistant',
        content: result.content || null,
        tool_calls: result.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.argumentsJson || '{}',
          },
        })),
      });

      for (const tc of result.toolCalls) {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = tc.argumentsJson ? (JSON.parse(tc.argumentsJson) as Record<string, unknown>) : {};
        } catch {
          parsedArgs = {};
        }
        const { trace, outputText } = await executeBoundToolCall(
          boundTools,
          tc.name,
          parsedArgs,
          emit,
        );
        toolTraces.push(trace);
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.name,
          content: outputText,
        });
      }
      if (stepText.trim()) {
        finalReply += `${stepText}\n`;
      }
    }

    const cleanReply = finalReply.trim() || 'Local GGUF response completed.';
    emit('done', {
      reply: cleanReply,
      providerUsed: 'local-llamacpp',
      modelLabel: status.activeModelName || targetModelName,
      toolCalls: toolTraces,
    });
    return {
      reply: cleanReply,
      providerUsed: 'local-llamacpp',
      modelLabel: status.activeModelName || targetModelName,
      toolCalls: toolTraces,
    };
  }

  // Gemini Cloud Pipeline (strictly separate from Local llama.cpp)
  const ai = getGeminiClient();
  const selectedModel =
    body.model === 'gemini-3.1-flash-lite' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';
  const modelLabel =
    installedMatch?.name ||
    (body.activeModelMeta && body.activeModelMeta.provider !== 'nexus'
      ? body.activeModelMeta.name || 'NEXUS AI'
      : 'NEXUS AI');

  emit('meta', {
    providerUsed: 'gemini-cloud',
    modelLabel,
  });

  const functionDeclarations: FunctionDeclaration[] = boundTools.map((b) => ({
    name: b.alias,
    description: b.schema.description || `MCP tool ${b.toolName} on ${b.serverName}`,
    parameters: mcpJsonSchemaToGeminiSchema(b.schema.inputSchema),
  }));

  const geminiContents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [
    ...historyTurns.map((turn) => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    })),
    {
      role: 'user',
      parts: [{ text: userMessage }],
    },
  ];

  const caps = body.capabilities || {};
  const thinkingLevel =
    (caps.reasoning ?? 90) >= 95 ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW;

  const baseConfig: Record<string, unknown> =
    selectedModel === 'gemini-4-hydrogen'
      ? {
          systemInstruction,
          thinkingConfig: { thinkingLevel },
        }
      : {
          systemInstruction,
        };

  if (functionDeclarations.length > 0) {
    baseConfig.tools = [{ functionDeclarations }];
  }

  let finalText = '';

  for (let hop = 0; hop < 6; hop++) {
    if (signal.aborted) throw new Error('Generation stopped by user.');

    const stream = await ai.models.generateContentStream({
      model: selectedModel,
      contents: geminiContents as Parameters<GoogleGenAI['models']['generateContentStream']>[0]['contents'],
      config: baseConfig as Parameters<GoogleGenAI['models']['generateContentStream']>[0]['config'],
    });

    let hopText = '';
    const requestedCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('Generation stopped by user.');
      const delta = chunk.text || '';
      if (delta) {
        hopText += delta;
        emit('token', { delta });
      }
      if (Array.isArray(chunk.functionCalls) && chunk.functionCalls.length > 0) {
        for (const fc of chunk.functionCalls) {
          if (fc.name) {
            requestedCalls.push({
              name: fc.name,
              args: (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>,
            });
          }
        }
      }
    }

    if (requestedCalls.length === 0) {
      finalText += hopText;
      break;
    }

    // Record model functionCalls turn and execute tools
    geminiContents.push({
      role: 'model',
      parts: requestedCalls.map((fc) => ({
        functionCall: {
          name: fc.name,
          args: fc.args,
        },
      })),
    });

    const responseParts: Array<Record<string, unknown>> = [];
    for (const fc of requestedCalls) {
      const { trace, outputText } = await executeBoundToolCall(
        boundTools,
        fc.name,
        fc.args,
        emit,
      );
      toolTraces.push(trace);
      responseParts.push({
        functionResponse: {
          name: fc.name,
          response: { output: outputText, isError: trace.status === 'error' },
        },
      });
    }

    geminiContents.push({
      role: 'user',
      parts: responseParts,
    });

    if (hopText.trim()) {
      finalText += `${hopText}\n`;
    }
  }

  const cleanText =
    finalText.trim() ||
    'I have processed your request. What angle would you like to explore next?';

  emit('done', {
    reply: cleanText,
    providerUsed: 'gemini-cloud',
    modelLabel,
    toolCalls: toolTraces,
  });

  return {
    reply: cleanText,
    providerUsed: 'gemini-cloud',
    modelLabel,
    toolCalls: toolTraces,
  };
}
