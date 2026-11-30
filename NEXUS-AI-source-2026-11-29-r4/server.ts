import 'dotenv/config';
import { execFile } from 'child_process';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import {
  clearChatAbort,
  registerChatAbort,
  runChatOrchestration,
  stopChatRequest,
} from './server/chatOrchestrator';
import { llamaManager } from './server/llamaManager';
import { mcpManager } from './server/mcpManager';
import {
  downloadModelWithProgress,
  getAllDownloadProgress,
  getDownloadProgress,
  getModelsDir,
  importLocalGgufFile,
  readInstalledModels,
  removeInstalledModel,
  sanitizeSlug,
  searchCivitaiProvider,
  searchHuggingFace,
  setModelsDir,
} from './server/modelHub';
import { ExternalModelCatalogItem, LlamaRuntimeConfig, McpTransport } from './src/types/nexus';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

async function fetchJsonWithTimeout(url: string, timeoutMs = 6500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'NEXUS-AI-Tauri/2.4.7',
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

function formatFriendlyChatError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : 'Unexpected error communicating with AI runtime.';
  if (raw.includes('Generation stopped by user') || raw.includes('AbortError')) {
    return { status: 499, message: 'Generation stopped.' };
  }
  if (raw.includes('llama-server') || raw.includes('Local llama.cpp')) {
    return { status: 503, message: raw };
  }
  if (raw.includes('GEMINI_API_KEY')) {
    return { status: 500, message: 'Server Gemini API key is not configured.' };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED')) {
    return { status: 403, message: 'Gemini API key was rejected. Check Settings > Secrets.' };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return { status: 503, message: 'Upstream AI capacity is temporarily busy. Please retry.' };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return { status: 429, message: 'Rate limit reached. Please wait a moment and retry.' };
  }
  return { status: 502, message: raw };
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);

  // Streaming file upload route BEFORE express.json so large GGUF binaries stream directly to disk
  app.post('/api/models/import-upload', (req, res) => {
    const rawName = String(req.headers['x-file-name'] || 'model.gguf');
    const customName = req.headers['x-model-name'] ? String(req.headers['x-model-name']) : undefined;
    const safeFileName = sanitizeSlug(path.basename(rawName));
    if (!safeFileName.toLowerCase().endsWith('.gguf')) {
      res.status(400).json({ error: 'Only .gguf model binaries can be imported.' });
      return;
    }

    const modelsDir = getModelsDir();
    const importDir = path.join(modelsDir, `imported-${Date.now()}`);
    fs.mkdirSync(importDir, { recursive: true });
    const destPath = path.join(importDir, safeFileName);
    const outStream = fs.createWriteStream(destPath);

    req.pipe(outStream);
    outStream.on('finish', () => {
      try {
        const result = importLocalGgufFile(destPath, customName);
        res.json(result);
      } catch (err: unknown) {
        fs.rmSync(importDir, { recursive: true, force: true });
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid GGUF upload.' });
      }
    });
    outStream.on('error', (err) => {
      fs.rmSync(importDir, { recursive: true, force: true });
      res.status(500).json({ error: err.message });
    });
  });

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, model: 'gemini-4-hydrogen', status: 'ONLINE' });
  });

  // Telemetry Routes
  app.get('/api/telemetry/geocode', async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 2) {
      res.status(400).json({ error: 'Enter at least 2 characters to search a sector or city.' });
      return;
    }
    try {
      const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`;
      const data = (await fetchJsonWithTimeout(geoUrl, 6000)) as {
        results?: Array<{
          id?: number;
          name?: string;
          country?: string;
          admin1?: string;
          latitude?: number;
          longitude?: number;
        }>;
      };
      const results = (data.results || [])
        .filter((r) => typeof r.name === 'string' && typeof r.latitude === 'number' && typeof r.longitude === 'number')
        .map((r) => ({
          id: String(r.id || `${r.latitude},${r.longitude}`),
          name: r.name as string,
          label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
          lat: Number((r.latitude as number).toFixed(4)),
          lon: Number((r.longitude as number).toFixed(4)),
        }));
      res.json({ results });
    } catch (err: unknown) {
      res.status(502).json({
        error: `Location search failed: ${err instanceof Error ? err.message : 'Geocoding unavailable.'}`,
      });
    }
  });

  app.get('/api/telemetry/weather', async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      res.status(400).json({ error: 'Valid lat and lon query parameters are required.' });
      return;
    }
    try {
      const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m`;
      const weatherData = (await fetchJsonWithTimeout(weatherUrl, 6500)) as {
        current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number };
      };
      const tempRaw = weatherData.current?.temperature_2m;
      const code = Number(weatherData.current?.weather_code ?? 0);
      const wind = weatherData.current?.wind_speed_10m;

      let resolvedPlace: string | null = null;
      if (req.query.resolveName === '1') {
        try {
          const revUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
          const revData = (await fetchJsonWithTimeout(revUrl, 4000)) as {
            city?: string;
            locality?: string;
            principalSubdivision?: string;
          };
          resolvedPlace = revData.city || revData.locality || revData.principalSubdivision || null;
        } catch {
          resolvedPlace = null;
        }
      }

      res.json({
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        temperatureC: typeof tempRaw === 'number' ? Math.round(tempRaw) : 21,
        weatherCode: code,
        windKmh: typeof wind === 'number' ? Math.round(wind) : 0,
        resolvedPlace,
        updatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      res.status(502).json({
        error: `Could not fetch live weather telemetry: ${err instanceof Error ? err.message : 'Weather unavailable.'}`,
      });
    }
  });

  app.get('/api/system/build-info', async (_req, res) => {
    const tauriConfPath = path.resolve(__dirname, 'src-tauri/tauri.conf.json');
    const cargoPath = path.resolve(__dirname, 'src-tauri/Cargo.toml');
    const vitePath = path.resolve(__dirname, 'vite.config.ts');

    let productName = 'NEXUS AI';
    let identifier = 'com.nexusai.desktop';
    let tauriVersion = '2';

    try {
      if (fs.existsSync(tauriConfPath)) {
        const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf-8')) as {
          productName?: string;
          identifier?: string;
          version?: string;
        };
        productName = conf.productName || productName;
        identifier = conf.identifier || identifier;
        tauriVersion = conf.version || tauriVersion;
      }
    } catch {
      // keep defaults
    }

    let hasRustToolchain = false;
    try {
      await execFileAsync('rustc', ['--version']);
      hasRustToolchain = true;
    } catch {
      hasRustToolchain = false;
    }

    res.json({
      rustConfigured: fs.existsSync(cargoPath),
      tauriVersion: `2.x (app v${tauriVersion})`,
      viteConfigured: fs.existsSync(vitePath),
      productName,
      identifier,
      hasRustToolchain,
      installedModelsCount: readInstalledModels().length,
      commands: {
        dev: 'npm run dev',
        buildWeb: 'npm run build',
        tauriDev: 'npm run tauri:dev',
        tauriBuild: 'npm run tauri:build',
      },
    });
  });

  // llama.cpp Local Runtime Routes
  app.get('/api/llama/status', async (_req, res) => {
    const [status, config] = await Promise.all([llamaManager.getStatus(), Promise.resolve(llamaManager.getConfig())]);
    res.json({ status, config });
  });

  app.post('/api/llama/config', async (req, res) => {
    const config = llamaManager.updateConfig((req.body || {}) as Partial<LlamaRuntimeConfig>);
    const status = await llamaManager.getStatus();
    res.json({ config, status });
  });

  app.post('/api/llama/detect', async (_req, res) => {
    await llamaManager.detectHardware(true);
    const status = await llamaManager.getStatus();
    res.json({ status, config: llamaManager.getConfig() });
  });

  app.post('/api/llama/start', async (req, res) => {
    try {
      const { modelId, modelPath, modelName, config } = (req.body || {}) as {
        modelId?: string;
        modelPath?: string;
        modelName?: string;
        config?: Partial<LlamaRuntimeConfig>;
      };

      let resolvedPath = modelPath;
      let resolvedName = modelName;
      if (!resolvedPath && modelId) {
        const found = readInstalledModels().find((m) => m.id === modelId);
        if (found) {
          resolvedPath = found.localFilePath;
          resolvedName = resolvedName || found.name;
        }
      }
      if (!resolvedPath) {
        res.status(400).json({ error: 'Select a valid local GGUF model file path to load in llama-server.' });
        return;
      }

      const status = await llamaManager.startServer({
        modelPath: resolvedPath,
        modelId,
        modelName: resolvedName,
        config,
      });
      res.json({ status, config: llamaManager.getConfig() });
    } catch (err: unknown) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to start llama-server.',
        status: await llamaManager.getStatus(),
      });
    }
  });

  app.post('/api/llama/stop', async (_req, res) => {
    const status = await llamaManager.stopServer();
    res.json({ status, config: llamaManager.getConfig() });
  });

  // Model Hub Routes
  app.get('/api/models/config', (_req, res) => {
    res.json({ modelsDir: getModelsDir() });
  });

  app.post('/api/models/config', (req, res) => {
    try {
      const { modelsDir } = (req.body || {}) as { modelsDir?: string };
      if (!modelsDir) {
        res.status(400).json({ error: 'modelsDir is required.' });
        return;
      }
      const resolved = setModelsDir(modelsDir);
      res.json({ modelsDir: resolved, models: readInstalledModels() });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid directory path.' });
    }
  });

  app.get('/api/models/installed', (_req, res) => {
    res.json({ models: readInstalledModels(), modelsDir: getModelsDir() });
  });

  app.get('/api/models/search', async (req, res) => {
    const provider = String(req.query.provider || 'huggingface');
    const query = String(req.query.q || '');
    const ggufOnly = req.query.gguf === '1' || req.query.gguf === 'true';

    if (provider !== 'huggingface' && provider !== 'civitai' && provider !== 'civitai_red') {
      res.status(400).json({ error: 'Unsupported model provider.' });
      return;
    }

    try {
      if (provider === 'huggingface') {
        const models = await searchHuggingFace(query, ggufOnly);
        res.json({ provider, models, geoFallback: false });
        return;
      }
      const { models, geoFallback } = await searchCivitaiProvider(query, provider);
      res.json({ provider, models, geoFallback });
    } catch (err: unknown) {
      res.status(502).json({
        error: `Could not reach ${provider} catalog: ${err instanceof Error ? err.message : 'Catalog error'}`,
      });
    }
  });

  app.get('/api/models/download/progress', (_req, res) => {
    res.json({ downloads: getAllDownloadProgress() });
  });

  app.get('/api/models/download/progress/:id', (req, res) => {
    const id = decodeURIComponent(String(req.params.id || ''));
    res.json({ progress: getDownloadProgress(id) });
  });

  app.post('/api/models/download', async (req, res) => {
    try {
      const item = (req.body || {}) as ExternalModelCatalogItem;
      if (
        !item?.id ||
        !item?.name ||
        !item?.downloadUrl ||
        (item.provider !== 'huggingface' &&
          item.provider !== 'civitai' &&
          item.provider !== 'civitai_red')
      ) {
        res.status(400).json({ error: 'Invalid model download payload.' });
        return;
      }
      const result = await downloadModelWithProgress(item);
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Model download failed.' });
    }
  });

  app.post('/api/models/import-path', (req, res) => {
    try {
      const { filePath, name } = (req.body || {}) as { filePath?: string; name?: string };
      if (!filePath) {
        res.status(400).json({ error: 'Local .gguf filePath is required.' });
        return;
      }
      const result = importLocalGgufFile(filePath, name);
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed.' });
    }
  });

  app.delete('/api/models/installed/:id', (req, res) => {
    const id = decodeURIComponent(String(req.params.id || ''));
    if (!id) {
      res.status(400).json({ error: 'Model ID is required.' });
      return;
    }
    const models = removeInstalledModel(id);
    res.json({ models });
  });

  // Real MCP Ecosystem Routes
  app.get('/api/mcp/servers', (_req, res) => {
    res.json({ servers: mcpManager.getAllStates() });
  });

  app.post('/api/mcp/connect', async (req, res) => {
    const body = (req.body || {}) as {
      id?: string;
      name?: string;
      transport?: McpTransport;
      endpoint?: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      headers?: Record<string, string>;
    };
    if (!body.id || !body.name || !body.endpoint || (body.transport !== 'stdio' && body.transport !== 'http' && body.transport !== 'sse')) {
      res.status(400).json({ error: 'Invalid MCP server config.' });
      return;
    }
    const state = await mcpManager.connectServer({
      id: body.id,
      name: body.name,
      transport: body.transport,
      endpoint: body.endpoint,
      args: body.args,
      cwd: body.cwd,
      env: body.env,
      headers: body.headers,
    });
    res.json({ state });
  });

  app.post('/api/mcp/disconnect', async (req, res) => {
    const { id } = (req.body || {}) as { id?: string };
    if (!id) {
      res.status(400).json({ error: 'Server id is required.' });
      return;
    }
    await mcpManager.disconnectServer(id);
    res.json({ ok: true, id });
  });

  app.post('/api/mcp/tools', async (req, res) => {
    try {
      const { id } = (req.body || {}) as { id?: string };
      if (!id) {
        res.status(400).json({ error: 'Server id is required.' });
        return;
      }
      const tools = await mcpManager.listTools(id);
      res.json({ tools });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to list MCP tools.' });
    }
  });

  app.post('/api/mcp/execute', async (req, res) => {
    try {
      const { id, toolName, args } = (req.body || {}) as {
        id?: string;
        toolName?: string;
        args?: Record<string, unknown>;
      };
      if (!id || !toolName) {
        res.status(400).json({ error: 'Server id and toolName are required.' });
        return;
      }
      const result = await mcpManager.callTool(id, toolName, args || {});
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'MCP tool execution failed.' });
    }
  });

  // Backwards-compatible /api/mcp/probe now delegates to real MCP connect + tool discovery
  app.post('/api/mcp/probe', async (req, res) => {
    const { id, name, transport, endpoint, args, cwd, env, headers } = (req.body || {}) as {
      id?: string;
      name?: string;
      transport?: McpTransport;
      endpoint?: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      headers?: Record<string, string>;
    };
    const cleanId = id || `probe-${Date.now()}`;
    if (!name || !endpoint || (transport !== 'stdio' && transport !== 'http' && transport !== 'sse')) {
      res.status(400).json({ ok: false, status: 'error', detail: 'Invalid MCP configuration.' });
      return;
    }
    const state = await mcpManager.connectServer({
      id: cleanId,
      name,
      transport,
      endpoint,
      args,
      cwd,
      env,
      headers,
    });
    res.json({
      ok: state.status === 'connected',
      status: state.status,
      latencyMs: state.latencyMs || 0,
      pid: state.pid,
      tools: state.tools,
      detail:
        state.status === 'connected'
          ? `Connected (${state.tools.length} tool${state.tools.length === 1 ? '' : 's'} discovered in ${state.latencyMs ?? 1}ms).`
          : state.lastError || 'Failed to connect MCP server.',
    });
  });

  // Streaming & Standard Chat Routes (Local llama.cpp vs Cloud Gemini separated)
  app.post('/api/chat/stop', (req, res) => {
    const { requestId } = (req.body || {}) as { requestId?: string };
    if (!requestId) {
      res.status(400).json({ stopped: false });
      return;
    }
    const stopped = stopChatRequest(requestId);
    res.json({ stopped });
  });

  app.post('/api/chat/stream', async (req, res) => {
    const body = (req.body || {}) as Parameters<typeof runChatOrchestration>[0];
    const requestId = body.requestId || `chat-${Date.now()}`;
    const abortController = registerChatAbort(requestId);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const writeSse = (event: string, payload: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    req.on('close', () => {
      abortController.abort();
      clearChatAbort(requestId);
    });

    try {
      await runChatOrchestration(body, abortController.signal, writeSse);
    } catch (err: unknown) {
      const { message } = formatFriendlyChatError(err);
      writeSse('error', { error: message, aborted: abortController.signal.aborted });
    } finally {
      clearChatAbort(requestId);
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/chat', async (req, res) => {
    const body = (req.body || {}) as Parameters<typeof runChatOrchestration>[0];
    const requestId = body.requestId || `chat-${Date.now()}`;
    const abortController = registerChatAbort(requestId);
    try {
      const result = await runChatOrchestration(body, abortController.signal, () => {});
      res.json(result);
    } catch (err: unknown) {
      const { status, message } = formatFriendlyChatError(err);
      res.status(status).json({ error: message });
    } finally {
      clearChatAbort(requestId);
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: hmrDisabled ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const cleanup = async () => {
    await mcpManager.shutdownAll().catch(() => {});
    await llamaManager.stopServer().catch(() => {});
    process.exit(0);
  };
  process.once('SIGINT', () => void cleanup());
  process.once('SIGTERM', () => void cleanup());

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXUS AI listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
