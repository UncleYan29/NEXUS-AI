/**
 * Real-engine end-to-end test (opt-in). Runs only when LLAMA_E2E_BIN and LLAMA_E2E_MODEL are set:
 *   LLAMA_E2E_BIN=path/to/llama-server LLAMA_E2E_MODEL=path/to/model.gguf npx tsx --test scripts/e2e-llama-real.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ElectronLlamaController } from '../electron/ipc/llama';

const BIN = process.env.LLAMA_E2E_BIN;
const MODEL = process.env.LLAMA_E2E_MODEL;

test('real llama-server: start, readiness, streaming, timings, port conflict, stop', { skip: !BIN || !MODEL }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e-'));
  const ctl = new ElectronLlamaController(dir, null);
  ctl.updateConfig({ binaryPath: BIN!, port: 18181, contextSize: 1024, maxTokens: 24, threads: 2, gpuLayers: -1 });

  // Occupy the configured port with another program: NEXUS must move to a free port, not talk to it.
  const blocker = net.createServer().listen(18181, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  try {
    const st = await ctl.startServer({ modelPath: MODEL!, modelName: 'tiny' });
    assert.equal(st.running, true);
    assert.equal(st.phase, 'ready');
    assert.notEqual(new URL(st.url).port, '18181');

    let tokens = 0;
    const done = await ctl.streamChat({
      requestId: 'r1',
      messages: [
        { role: 'system', content: 'You are a test.' },
        { role: 'user', content: 'Hello' },
        { role: 'user', content: 'Hello again' }, // duplicate user turn must be merged, not rejected
      ],
      onToken: () => {
        tokens++;
      },
    });
    assert.ok(tokens > 0, 'tokens streamed');
    assert.ok(done.timings && done.timings.predictedTokens > 0, 'real timings reported');
    assert.ok(done.timings!.tokensPerSecond > 0);

    // Stop mid-generation.
    ctl.updateConfig({ maxTokens: 2000 });
    const p = ctl.streamChat({ requestId: 'r2', messages: [{ role: 'user', content: 'Long' }], onToken: () => {} });
    setTimeout(() => ctl.stopGeneration('r2'), 150);
    await assert.rejects(p, /stopped by user/);
  } finally {
    await ctl.stopServer();
    blocker.close();
  }
  const after = await ctl.getStatus();
  assert.equal(after.running, false);
});

test('real llama-server: an oversized request is reported as CONTEXT_OVERFLOW', { skip: !BIN || !MODEL }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e2-'));
  const ctl = new ElectronLlamaController(dir, null);
  ctl.updateConfig({ binaryPath: BIN!, port: 18191, contextSize: 256, maxTokens: 8, threads: 2 });
  try {
    await ctl.startServer({ modelPath: MODEL!, modelName: 'tiny' });
    await assert.rejects(
      ctl.streamChat({ requestId: 'big', messages: [{ role: 'user', content: 'word '.repeat(600) }], onToken: () => {} }),
      /CONTEXT_OVERFLOW \d+ \d+/,
    );
  } finally {
    await ctl.stopServer();
  }
});

test('real llama-server: a non-chat model type gives a clear message', { skip: !BIN || !process.env.LLAMA_E2E_BADMODEL }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e3-'));
  const ctl = new ElectronLlamaController(dir, null);
  ctl.updateConfig({ binaryPath: BIN!, port: 18201, contextSize: 512, threads: 2 });
  await assert.rejects(
    ctl.startServer({ modelPath: process.env.LLAMA_E2E_BADMODEL!, modelName: 'yue' }),
    /can't be used for chat: its model type "[^"]+" isn't supported/,
  );
  await ctl.stopServer();
});

test('real llama-server: Thought Lens probabilities and fork-from-prefix', { skip: !BIN || !MODEL }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-e2e4-'));
  const ctl = new ElectronLlamaController(dir, null);
  ctl.updateConfig({ binaryPath: BIN!, port: 18211, contextSize: 1024, maxTokens: 12, threads: 2 });
  try {
    await ctl.startServer({ modelPath: MODEL!, modelName: 'tiny' });
    const streamed: unknown[] = [];
    const r = await ctl.streamChat({
      requestId: 'lens',
      messages: [{ role: 'user', content: 'Hello' }],
      logprobs: true,
      onToken: (_d, _k, lens) => streamed.push(lens),
    });
    assert.ok(r.lens.length > 0, 'probabilities returned');
    assert.equal(r.lens.map((l) => l.t).join(''), r.content, 'pieces join to the exact reply');
    assert.ok(r.lens.every((l) => l.p > 0 && l.p <= 1));
    assert.ok(r.lens.some((l) => l.alts.length > 0), 'alternatives listed');
    assert.equal(streamed.filter(Boolean).length, r.lens.length);

    // Fork: continue an assistant reply that already starts with a chosen prefix.
    const fork = await ctl.streamChat({
      requestId: 'fork',
      messages: [{ role: 'user', content: 'Hello' }],
      prefill: 'Once upon',
      logprobs: true,
      thinkingOverride: 'off',
      onToken: () => {},
    });
    assert.ok(fork.content.length > 0, 'continuation generated after the prefix');
  } finally {
    await ctl.stopServer();
  }
});

test('real llama.cpp: Mind Slider computed with cvector-generator and loaded by the engine', { skip: !BIN || !MODEL }, async () => {
  const { ElectronLlamaController } = await import('../electron/ipc/llama');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-mind-e2e-'));
  const ctl = new ElectronLlamaController(dir, null);
  ctl.updateConfig({ binaryPath: BIN!, port: 18631, contextSize: 2048, gpuLayers: 0, maxTokens: 16 });
  try {
    await ctl.startServer({ modelPath: MODEL!, modelName: 'tiny' });
    const stages: string[] = [];
    const slider = await ctl.createMindSlider({ name: 'Warmth', positive: 'warm and kind', negative: 'cold and rude' }, (p) => stages.push(`${p.stage}${p.done ?? ''}`));
    assert.ok(fs.existsSync(slider.file) && fs.statSync(slider.file).size > 0, 'vector file written');
    assert.ok(stages.includes('formatting') && stages.some((s) => s.startsWith('computing')) && stages.includes('reloading'), stages.join(','));
    const st = await ctl.getStatus();
    assert.equal(st.running, true, 'engine reloaded after computing');
    const args = ctl.getLastArgs().join(' ');
    assert.match(args, /--control-vector-scaled .*\.gguf[: ]0\.5/, `engine started with the vector: ${args}`);
    // Change strength and reload: still generates.
    ctl.setMindSliderScale(slider.id, -1.2);
    await ctl.reloadWithSliders();
    assert.match(ctl.getLastArgs().join(' '), /[: ]-1\.2/, 'new strength applied');
    assert.equal((await ctl.getStatus()).running, true, 'engine accepts the vector at -1.2');
    const out = await ctl.streamChat({ requestId: 'm1', messages: [{ role: 'user', content: 'hi' }], onToken: () => {} });
    assert.equal(typeof out.content, 'string');
  } finally {
    await ctl.stopServer();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
