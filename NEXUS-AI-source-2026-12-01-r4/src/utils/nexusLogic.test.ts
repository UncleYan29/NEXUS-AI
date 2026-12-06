import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chatModelBlockReason,
  extractTextToolCalls,
  isLocalGgufFile,
  clampPercent,
  clearThreadMessages,
  computeOverlayCssVars,
  deleteMessageById,
  deleteThreadById,
  deriveActivitySteps,
  describeWeatherCode,
  filterThreadsByQuery,
  formatBytes,
  formatCompactCount,
  formatCoordinates,
  inspectGgufMetadata,
  parseCoordinatePair,
  parseGgufHeaderBuffer,
  normalizeChatMessages,
  parseShellArgsString,
  parseSseLines,
  recommendLlamaOffload,
  resolveActiveModelDescriptor,
  sanitizeCapabilities,
  sanitizeLlamaConfig,
  toggleMcpServerById,
  toggleMessageFeedback,
  validateExternalDownloadUrl,
  validateMcpServerInput,
  validateMcpToolArgs,
  validateMessageInput,
} from './nexusLogic';
import { INITIAL_MCP_SERVERS, INITIAL_THREADS } from '../data/nexusSeed';
import { InstalledExternalModel, NexusMcpServer } from '../types/nexus';

test('clampPercent and sanitizeCapabilities bound values to 0-100', () => {
  assert.equal(clampPercent(120), 100);
  assert.equal(clampPercent(-5), 0);
  const caps = sanitizeCapabilities({ creativity: 95, reasoning: 150 });
  assert.equal(caps.creativity, 95);
  assert.equal(caps.reasoning, 100);
  assert.equal(caps.context, 88);
});

test('computeOverlayCssVars scales smoothly from clear glass (10%) to matte dark (92%)', () => {
  const clearVars = computeOverlayCssVars(10, 4);
  const matteVars = computeOverlayCssVars(92, 22);
  assert.ok(Number(clearVars['--nexus-panel-alpha']) < 0.2);
  assert.ok(Number(matteVars['--nexus-panel-alpha']) > 0.85);
  assert.equal(clearVars['--nexus-blur'], '4px');
  assert.equal(matteVars['--nexus-blur'], '22px');
});

test('parseGgufHeaderBuffer validates magic bytes, version, tensors, and kv count', () => {
  const buf = new ArrayBuffer(24);
  const bytes = new Uint8Array(buf);
  // "GGUF"
  bytes[0] = 0x47;
  bytes[1] = 0x47;
  bytes[2] = 0x55;
  bytes[3] = 0x46;
  const view = new DataView(buf);
  view.setUint32(4, 3, true);
  view.setUint32(8, 291, true);
  view.setUint32(12, 0, true);
  view.setUint32(16, 24, true);
  view.setUint32(20, 0, true);

  const parsed = parseGgufHeaderBuffer(bytes);
  assert.equal(parsed.valid, true);
  if (parsed.valid) {
    assert.equal(parsed.version, 3);
    assert.equal(parsed.tensorCount, 291);
    assert.equal(parsed.kvCount, 24);
  }

  const bad = parseGgufHeaderBuffer(new Uint8Array([1, 2, 3, 4]));
  assert.equal(bad.valid, false);
});

test('parseShellArgsString, parseSseLines, formatBytes, and sanitizeLlamaConfig work reliably', () => {
  assert.deepEqual(
    parseShellArgsString('npx -y @modelcontextprotocol/server-filesystem "/tmp/my dir"'),
    ['npx', '-y', '@modelcontextprotocol/server-filesystem', '/tmp/my dir'],
  );
  assert.deepEqual(
    parseShellArgsString('python "C:\\Program Files\\mcp\\server.py" --port 9876', true),
    ['python', 'C:\\Program Files\\mcp\\server.py', '--port', '9876'],
    'Windows paths keep their backslashes',
  );
  assert.deepEqual(parseShellArgsString('uv run C:\\mcp\\unreal.py', true), ['uv', 'run', 'C:\\mcp\\unreal.py']);

  const sse1 = parseSseLines('', 'event: token\ndata: {"delta":"Hel"}\n\nevent: token\ndata: {"del');
  assert.equal(sse1.events.length, 1);
  assert.equal(sse1.events[0].event, 'token');
  const sse2 = parseSseLines(sse1.rest, 'ta":"lo"}\n\n');
  assert.equal(sse2.events.length, 1);
  assert.equal(sse2.events[0].data, '{"delta":"lo"}');

  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024 ** 3 * 2.5), '2.50 GB');

  const cfg = sanitizeLlamaConfig({ port: 99999, gpuLayers: -4, contextSize: 8192, temperature: 5 });
  assert.equal(cfg.port, 65535);
  assert.equal(cfg.gpuLayers, -1, '-1 means automatic GPU fitting');
  assert.equal(cfg.contextSize, 8192);
  assert.equal(cfg.temperature, 2);
});

test('filterThreadsByQuery matches titles and message contents case-insensitively', () => {
  assert.equal(filterThreadsByQuery(INITIAL_THREADS, '').length, INITIAL_THREADS.length);
  const neural = filterThreadsByQuery(INITIAL_THREADS, 'neural');
  assert.ok(neural.some((t) => t.title === 'Neural Interfaces'));

  const sustainable = filterThreadsByQuery(INITIAL_THREADS, 'biophilic');
  assert.equal(sustainable.length, 1);
  assert.equal(sustainable[0].title, 'Sustainable Cities');

  const none = filterThreadsByQuery(INITIAL_THREADS, 'nonexistent_topic_xyz');
  assert.equal(none.length, 0);
});

test('deleteThreadById removes thread and updates active selection cleanly', () => {
  const res1 = deleteThreadById(INITIAL_THREADS, 'art-and-creativity', 'future-of-humanity');
  assert.equal(res1.threads.length, INITIAL_THREADS.length - 1);
  assert.equal(res1.nextActiveThreadId, 'future-of-humanity');

  const res2 = deleteThreadById(INITIAL_THREADS, 'future-of-humanity', 'future-of-humanity');
  assert.equal(res2.threads.length, INITIAL_THREADS.length - 1);
  assert.equal(res2.nextActiveThreadId, 'art-and-creativity');

  const single = [INITIAL_THREADS[0]];
  const res3 = deleteThreadById(single, INITIAL_THREADS[0].id, INITIAL_THREADS[0].id);
  assert.equal(res3.threads.length, 0);
  assert.equal(res3.nextActiveThreadId, null);
});

test('deleteMessageById and clearThreadMessages remove messages cleanly', () => {
  const initialMsgs = INITIAL_THREADS[0].messages;
  const removed = deleteMessageById(initialMsgs, initialMsgs[0].id);
  assert.equal(removed.length, initialMsgs.length - 1);
  assert.equal(removed.some((m) => m.id === initialMsgs[0].id), false);

  const cleared = clearThreadMessages(INITIAL_THREADS, INITIAL_THREADS[0].id);
  assert.equal(cleared[0].messages.length, 0);
  assert.ok(cleared[1].messages.length > 0);
});

test('validateMessageInput rejects blank whitespace and accepts valid text', () => {
  assert.equal(validateMessageInput('   ').valid, false);
  const ok = validateMessageInput('  Tell me about sustainable cities  ');
  assert.equal(ok.valid, true);
  assert.equal(ok.trimmed, 'Tell me about sustainable cities');
  assert.equal(validateMessageInput('x'.repeat(200_000)).valid, true, 'long messages are allowed');
});

test('toggleMessageFeedback toggles thumbs up/down cleanly', () => {
  const sample = INITIAL_THREADS[0].messages;
  const targetId = sample[1].id;
  const liked = toggleMessageFeedback(sample, targetId, 'up');
  assert.equal(liked[1].feedback, 'up');

  const unliked = toggleMessageFeedback(liked, targetId, 'up');
  assert.equal(unliked[1].feedback, null);

  const disliked = toggleMessageFeedback(liked, targetId, 'down');
  assert.equal(disliked[1].feedback, 'down');
});

test('deriveActivitySteps shows only real engine data (no simulated timings)', () => {
  const idle = {
    phase: 'idle' as const,
    startedAt: null,
    promptMs: null,
    generateMs: null,
    tokensPerSecond: null,
    promptTokens: null,
    totalTokens: null,
    toolCalls: 0,
    toolMs: 0,
    activeTool: null,
    error: null,
  };
  const noEngine = deriveActivitySteps(idle, { running: false, phase: 'stopped', binaryFound: false, lastError: null });
  assert.equal(noEngine.length, 5);
  assert.equal(noEngine[4].label, 'ENGINE NOT INSTALLED');
  assert.equal(noEngine[0].statusText, '—', 'no fake numbers before anything ran');

  const ready = deriveActivitySteps(idle, { running: true, phase: 'ready', binaryFound: true, lastError: null });
  assert.equal(ready[4].label, 'READY');
  assert.equal(ready[4].done, true);

  const generating = deriveActivitySteps(
    { ...idle, phase: 'generating', promptMs: 312 },
    { running: true, phase: 'ready', binaryFound: true, lastError: null },
  );
  assert.equal(generating[0].statusText, '0.31s');
  assert.equal(generating[2].statusText, '…');

  const finished = deriveActivitySteps(
    { ...idle, phase: 'done', promptMs: 1500, generateMs: 4200, tokensPerSecond: 41.26, toolCalls: 2, toolMs: 900 },
    { running: true, phase: 'ready', binaryFound: true, lastError: null },
  );
  assert.equal(finished[1].statusText, '2× 0.90s');
  assert.equal(finished[2].statusText, '4.2s');
  assert.equal(finished[3].statusText, '41.3 t/s');

  const tool = deriveActivitySteps({ ...idle, phase: 'tool', activeTool: 'create_object' }, null);
  assert.equal(tool[1].label, 'RUNNING CREATE_OBJECT...');

  const errored = deriveActivitySteps({ ...idle, phase: 'error', error: 'x' }, null);
  assert.equal(errored[4].statusText, 'ERR');
});

test('normalizeChatMessages merges duplicate turns and keeps tool messages intact', () => {
  const out = normalizeChatMessages([
    { role: 'system', content: 'A' },
    { role: 'assistant', content: 'Welcome!' },
    { role: 'user', content: 'Hi' },
    { role: 'user', content: 'Hi again' },
    { role: 'assistant', content: '' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1' }] },
    { role: 'tool', content: 'result', tool_call_id: 'c1' },
    { role: 'system', content: 'B' },
  ]);
  assert.deepEqual(
    out.map((m) => m.role),
    ['system', 'user', 'assistant', 'tool'],
  );
  assert.equal(out[0].content, 'A\n\nB');
  assert.equal(out[1].content, 'Hi\n\nHi again');
});

test('validateExternalDownloadUrl strictly allows Hugging Face, Civitai, and Civitai.red HTTPS URLs', () => {
  assert.equal(validateExternalDownloadUrl('https://huggingface.co/Qwen/Qwen2.5-7B-Instruct/resolve/main/config.json'), true);
  assert.equal(validateExternalDownloadUrl('https://civitai.com/api/download/models/12345'), true);
  assert.equal(validateExternalDownloadUrl('https://civitai.red/api/download/models/98765'), true);
  assert.equal(validateExternalDownloadUrl('http://civitai.com/api/download/models/12345'), false);
  assert.equal(validateExternalDownloadUrl('https://evil.example.com/payload.bin'), false);
});

test('INITIAL_MCP_SERVERS defaults empty and validateMcpServerInput + toggleMcpServerById work', () => {
  assert.equal(INITIAL_MCP_SERVERS.length, 0);
  assert.equal(validateMcpServerInput('', 'stdio', 'npx server').valid, false);
  assert.equal(validateMcpServerInput('GitHub MCP', 'http', 'http://evil.com/mcp').valid, false);
  assert.equal(validateMcpServerInput('Local MCP', 'http', 'http://localhost:8080/mcp').valid, true);
  assert.equal(validateMcpServerInput('Unreal LAN MCP', 'http', 'http://192.168.1.25:3001/mcp').valid, true);
  assert.equal(validateMcpServerInput('HF MCP', 'sse', 'https://huggingface.co/mcp').valid, true);
  assert.equal(validateMcpServerInput('FS MCP', 'stdio', 'npx -y @modelcontextprotocol/server-filesystem').valid, true);

  const sampleServers: NexusMcpServer[] = [
    {
      id: 'mcp-1',
      name: 'Filesystem MCP',
      transport: 'stdio',
      endpoint: 'npx -y @modelcontextprotocol/server-filesystem ./',
      description: 'Test MCP',
      capabilities: ['read_file'],
      enabled: true,
      status: 'connected',
    },
  ];
  const toggled = toggleMcpServerById(sampleServers, 'mcp-1');
  assert.equal(toggled[0].enabled, false);
  assert.equal(toggled[0].status, 'standby');
});

test('formatCoordinates, parseCoordinatePair, and describeWeatherCode behave accurately', () => {
  const sol = formatCoordinates(19.421, 72.113);
  assert.equal(sol.latText, '19.421° N');
  assert.equal(sol.lonText, '72.113° E');

  const southWest = formatCoordinates(-33.8688, -151.2093);
  assert.equal(southWest.latText, '33.869° S');
  assert.equal(southWest.lonText, '151.209° W');

  assert.equal(parseCoordinatePair('95', '10').valid, false);
  assert.equal(parseCoordinatePair('44.4268', '26.1025').valid, true);
  assert.equal(describeWeatherCode(0), 'Clear Sky');
  assert.equal(describeWeatherCode(61), 'Rain');
});

test('formatCompactCount and resolveActiveModelDescriptor work for built-in, GGUF, and external models', () => {
  assert.equal(formatCompactCount(850), '850');
  assert.equal(formatCompactCount(12500), '12.5k');
  assert.equal(formatCompactCount(2400000), '2.4M');

  const installed: InstalledExternalModel[] = [
    {
      id: 'hf:Qwen/Qwen2.5-7B-Instruct-GGUF',
      provider: 'huggingface',
      name: 'Qwen2.5-7B-Instruct-GGUF',
      author: 'Qwen',
      modelType: 'text-generation',
      downloads: 420000,
      likes: 1500,
      tags: ['gguf'],
      description: 'Open-weights instruction model.',
      downloadUrl: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-q4_k_m.gguf',
      repoUrl: 'https://huggingface.co/Qwen/Qwen2.5-7B-Instruct-GGUF',
      fileName: 'qwen2.5-7b-q4_k_m.gguf',
      sizeLabel: '4.68 GB',
      installedAt: '2026-11-26T00:00:00Z',
      localPath: '.nexus-models/hf_Qwen_Qwen2.5-7B-Instruct-GGUF',
      localFilePath: '/tmp/qwen2.5-7b-q4_k_m.gguf',
      format: 'gguf',
      isLocalGguf: true,
      status: 'ready',
    },
  ];

  const resolvedGguf = resolveActiveModelDescriptor('hf:Qwen/Qwen2.5-7B-Instruct-GGUF', installed);
  assert.equal(resolvedGguf.provider, 'llamacpp');
  assert.equal(resolvedGguf.isGguf, true);
  assert.ok(resolvedGguf.version.startsWith('GGUF'));

  const resolvedExternal = resolveActiveModelDescriptor('llamacpp:active', installed);
  assert.equal(resolvedExternal.provider, 'llamacpp');

  const resolvedFallback = resolveActiveModelDescriptor('missing-id', installed);
  assert.equal(resolvedFallback.provider, 'llamacpp', 'falls back to the local engine, never a cloud model');
});

function buildSampleGgufBuffer(kvEntries: Array<{ key: string; valueType: number; valueBytes: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const pushU32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, true);
    chunks.push(b);
  };
  const pushU64 = (n: number) => {
    const b = new Uint8Array(8);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, n >>> 0, true);
    dv.setUint32(4, Math.floor(n / 2 ** 32) >>> 0, true);
    chunks.push(b);
  };
  const pushStr = (s: string) => {
    const raw = enc.encode(s);
    pushU64(raw.byteLength);
    chunks.push(raw);
  };

  chunks.push(new Uint8Array([0x47, 0x47, 0x55, 0x46])); // GGUF
  pushU32(3); // version
  pushU64(128); // tensor_count
  pushU64(kvEntries.length); // kv_count
  for (const kv of kvEntries) {
    pushStr(kv.key);
    pushU32(kv.valueType);
    chunks.push(kv.valueBytes);
  }
  const total = chunks.reduce((s, c) => s + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function encodeGgufStringVal(str: string): Uint8Array {
  const raw = new TextEncoder().encode(str);
  const out = new Uint8Array(8 + raw.byteLength);
  new DataView(out.buffer).setUint32(0, raw.byteLength, true);
  out.set(raw, 8);
  return out;
}

function encodeGgufStringArrayVal(items: string[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const hdr = new Uint8Array(12);
  const dv = new DataView(hdr.buffer);
  dv.setUint32(0, 8, true); // elem type STRING
  dv.setUint32(4, items.length, true); // count low
  parts.push(hdr);
  for (const s of items) parts.push(encodeGgufStringVal(s));
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

test('inspectGgufMetadata parses architecture, modelName, and skips tokenizer arrays cleanly', () => {
  const ggufBytes = buildSampleGgufBuffer([
    { key: 'general.architecture', valueType: 8, valueBytes: encodeGgufStringVal('qwen2') },
    { key: 'tokenizer.ggml.tokens', valueType: 9, valueBytes: encodeGgufStringArrayVal(['<s>', 'hello']) },
    { key: 'general.name', valueType: 8, valueBytes: encodeGgufStringVal('Qwen2.5-7B-Instruct') },
  ]);

  const meta = inspectGgufMetadata(ggufBytes);
  assert.equal(meta.valid, true);
  if (meta.valid) {
    assert.equal(meta.version, 3);
    assert.equal(meta.tensorCount, 128);
    assert.equal(meta.arch, 'qwen2');
    assert.equal(meta.modelName, 'Qwen2.5-7B-Instruct');
    assert.equal(meta.hasTokenizer, true);
  }
});

test('recommendLlamaOffload sizes RTX 3060 12GB full offload, hybrid offload, and CPU fallback', () => {
  const full = recommendLlamaOffload({
    cudaAvailable: true,
    vramMb: 12288,
    modelSizeBytes: 4.7 * 1024 ** 3,
  });
  assert.equal(full.mode, 'full-gpu');
  assert.equal(full.gpuLayers, 99);
  assert.equal(full.contextSize, 8192);

  const hybrid = recommendLlamaOffload({
    cudaAvailable: true,
    vramMb: 12288,
    modelSizeBytes: 15 * 1024 ** 3,
  });
  assert.equal(hybrid.mode, 'hybrid-offload');
  assert.ok(hybrid.gpuLayers > 0 && hybrid.gpuLayers < 99);

  const cpu = recommendLlamaOffload({ cudaAvailable: false, vramMb: null });
  assert.equal(cpu.mode, 'cpu-only');
  assert.equal(cpu.gpuLayers, 0);
});

test('validateMcpToolArgs validates required MCP schema params and formats recovery guidance', () => {
  const schema = {
    type: 'object',
    properties: {
      objectName: { type: 'string', description: 'Scene object name in Blender' },
      location: { type: 'array', description: 'XYZ coordinates' },
    },
    required: ['objectName'],
  };

  const invalid = validateMcpToolArgs(schema, {});
  assert.equal(invalid.valid, false);
  if (!invalid.valid) {
    assert.deepEqual(invalid.missing, ['objectName']);
    assert.ok(invalid.errorText.includes('objectName'));
  }

  const valid = validateMcpToolArgs(schema, { objectName: 'CyberTower' });
  assert.equal(valid.valid, true);
});


test('model pulse: tokens beat, unlikely tokens flash, confidence follows probabilities, idles after end', async () => {
  const { modelPulse } = await import('./modelPulse');
  modelPulse._reset();
  modelPulse.start();
  let t = 1000;
  const step = (n = 1) => { for (let i = 0; i < n; i++) { t += 16; modelPulse.tick(t); } };
  modelPulse.token(); step();
  assert.ok(modelPulse.get().beat > 0.3, 'beat on token');
  for (let i = 0; i < 20; i++) { modelPulse.token(); modelPulse.probability(0.95); step(); }
  const sure = modelPulse.get().confidence;
  assert.ok(sure > 0.8, `confident after likely tokens (${sure})`);
  modelPulse.probability(0.05); step();
  assert.ok(modelPulse.get().surprise > 0.4, 'flash on an unlikely token');
  for (let i = 0; i < 20; i++) { modelPulse.probability(0.15); step(); }
  assert.ok(modelPulse.get().confidence < 0.4, 'confidence drops when unsure');
  modelPulse.end(); step(400);
  assert.ok(modelPulse.get().active < 0.01 && modelPulse.get().beat < 0.01, 'fades out');
  assert.equal(modelPulse.tick(t + 16), false, 'loop can stop when idle');
});

test('dream mode: prompt covers conversations, replies are parsed robustly, unchanged history is not re-dreamt', async () => {
  const d = await import('./dreamMode');
  const mk = (id: string, title: string, q: string) => ({ id, title, subtitle: '', dateLabel: '', messages: [{ id: id + 'u', role: 'user' as const, content: q, timestamp: '' }, { id: id + 'a', role: 'assistant' as const, content: 'ok', timestamp: '' }] });
  const threads = [mk('t1', 'Trailer', 'I need a dark trailer scene in Blender'), mk('t2', 'Music', 'How do I make a synthwave track?'), { id: 'e', title: 'Empty', subtitle: '', dateLabel: '', messages: [] }];
  assert.equal(d.dreamableThreads(threads).length, 2, 'threads without user messages are skipped');
  const msgs = d.buildDreamMessages(threads);
  assert.match(msgs[1].content, /\[#1\] "Trailer"[\s\S]*\[#2\] "Music"/);
  const reply = 'Sure!\n```json\n{"insights":[{"title":"Score your trailer","text":"Use the synthwave track as the trailer soundtrack.","links":[1,2,9]},],}\n```';
  const ins = d.parseDreamReply(reply, threads);
  assert.equal(ins.length, 1);
  assert.deepEqual(ins[0].threadIds, ['t1', 't2'], 'links map to conversation ids; unknown numbers dropped');
  assert.deepEqual(d.parseDreamReply('no json here', threads), []);
  const h1 = d.dreamSourceHash(threads);
  assert.equal(d.dreamSourceHash(threads), h1, 'stable');
  threads[0].messages.push({ id: 'x', role: 'user', content: 'and fog', timestamp: '' });
  assert.notEqual(d.dreamSourceHash(threads), h1, 'new messages change the fingerprint');
});

test('skills: slugs, import/export round trip, picker matching, sanitizing', async () => {
  const k = await import('./skills');
  assert.equal(k.slugify('Blender Lighting Artist!'), 'blender-lighting-artist');
  assert.equal(k.slugify('Șablon Română'), 'sablon-romana');
  const base = k.BUILTIN_SKILLS.map((s) => ({ ...s }));
  const file = k.exportSkillsJson(base);
  const again = k.importSkillsJson(file, base);
  assert.equal(again.length, base.length);
  assert.ok(again.every((s) => !base.some((b) => b.slug === s.slug)), 'imported duplicates get unique commands');
  assert.ok(again.every((s) => !s.builtIn));
  assert.throws(() => k.importSkillsJson('{"name":"x"}', base), /No skills found/);
  assert.throws(() => k.importSkillsJson('not json', base), /not valid JSON/);
  assert.deepEqual(k.matchSkills('/ble', base).map((s) => s.slug), ['blender']);
  assert.ok(k.matchSkills('/', base).length >= 4);
  const off = base.map((s) => (s.slug === 'blender' ? { ...s, enabled: false } : s));
  assert.equal(k.matchSkills('/ble', off).length, 0, 'disabled skills are not offered');
  assert.equal(k.sanitizeSkill({ name: '', instructions: 'x' }), null);
  assert.match(k.skillPromptBlock(base[0]), /^Active skill: Blender Scene Builder/);
});

test('chatModelBlockReason flags speech and projector models but not chat models', () => {
  assert.match(chatModelBlockReason({ fileName: 'Qwen3-ASR-1.7B-Q4_K_M.gguf', ggufMeta: { arch: 'qwen3_asr' } }) ?? '', /qwen3_asr/);
  assert.ok(chatModelBlockReason({ fileName: 'Qwen3-ASR-1.7B-Q4_K_M.gguf' }));
  assert.ok(chatModelBlockReason({ fileName: 'mmproj-model-f16.gguf' }));
  assert.equal(chatModelBlockReason({ fileName: 'Qwen3-8B-Q4_K_M.gguf', ggufMeta: { arch: 'qwen3' } }), null);
  assert.equal(chatModelBlockReason({ fileName: 'Llama-3.2-3B-Instruct-Q4_K_M.gguf', ggufMeta: { arch: 'llama' } }), null);
  assert.equal(chatModelBlockReason({ fileName: 'gemma-3-4b-it-Q4_K_M.gguf' }), null);
  assert.ok(isLocalGgufFile({ fileName: 'x.GGUF' }));
  assert.ok(!isLocalGgufFile({ fileName: 'x.safetensors', format: 'safetensors' }));
});

test('extractTextToolCalls finds tool calls written as text', () => {
  const reply = 'Sure!\n```json\n{\n  "name": "mcp_add_object",\n  "arguments": { "object_type": "sphere", "size": 1 }\n}\n```\n**Changed:** Added a sphere.';
  const calls = extractTextToolCalls(reply);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'mcp_add_object');
  assert.deepEqual(JSON.parse(calls[0].argumentsJson), { object_type: 'sphere', size: 1 });
  assert.ok(reply.indexOf(calls[0].raw) > 0);
  const q = extractTextToolCalls('<tool_call>\n{"name": "execute_blender_code", "arguments": {"code": "import bpy"}}\n</tool_call>');
  assert.equal(q[0].name, 'execute_blender_code');
  assert.equal(extractTextToolCalls('{"name": "execute_blender_code", "parameters": {"code": "x"}}')[0].argumentsJson, '{"code":"x"}');
  assert.equal(extractTextToolCalls('```json\n{"title": "not a tool", "items": [1]}\n```').length, 0);
  assert.equal(extractTextToolCalls('{"tool_call": {"name": "get_objects_summary", "arguments": {}}}')[0].name, 'get_objects_summary');
  assert.equal(extractTextToolCalls('{"tool_calls": [{"name": "a", "arguments": {}}, {"name": "b", "arguments": {}}]}').length, 2);
  assert.equal(extractTextToolCalls('plain answer').length, 0);
  assert.equal(extractTextToolCalls('```json\n{"name":"x"}\n```').length, 0);
});
