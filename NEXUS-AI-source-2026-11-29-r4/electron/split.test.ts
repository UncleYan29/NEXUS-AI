import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { missingSplitParts, parseSplitGguf, splitGgufProblem, splitPartName, splitPartUrl } from './core/ggufSplit';
import { ElectronModelsController } from './ipc/models';
import { ElectronLlamaController } from './ipc/llama';
import { chatModelBlockReason } from '../src/utils/nexusLogic';

function ggufBytes(arch: string, pad = 0): Buffer {
  const s = (x: string) => {
    const b = Buffer.from(x);
    const l = Buffer.alloc(8);
    l.writeBigUInt64LE(BigInt(b.length));
    return Buffer.concat([l, b]);
  };
  const head = Buffer.alloc(24);
  head.write('GGUF', 0);
  head.writeUInt32LE(3, 4);
  head.writeBigUInt64LE(0n, 8);
  head.writeBigUInt64LE(1n, 16);
  const t = Buffer.alloc(4);
  t.writeUInt32LE(8);
  return Buffer.concat([head, s('general.architecture'), t, s(arch), Buffer.alloc(pad)]);
}

test('split GGUF names, URLs and missing-part detection', () => {
  const sp = parseSplitGguf('qwen2.5-coder-7b-instruct-q4_k_m-00001-of-00002.gguf');
  assert.deepEqual(sp, { prefix: 'qwen2.5-coder-7b-instruct-q4_k_m', index: 1, total: 2 });
  assert.equal(splitPartName(sp!, 2), 'qwen2.5-coder-7b-instruct-q4_k_m-00002-of-00002.gguf');
  assert.equal(parseSplitGguf('model-q4.gguf'), null);
  assert.equal(
    splitPartUrl('https://huggingface.co/Qwen/R/resolve/main/x-q4_k_m-00001-of-00003.gguf', 3),
    'https://huggingface.co/Qwen/R/resolve/main/x-q4_k_m-00003-of-00003.gguf',
  );
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
  const p1 = path.join(dir, 'm-00001-of-00002.gguf');
  fs.writeFileSync(p1, ggufBytes('qwen2'));
  assert.deepEqual(missingSplitParts(p1), ['m-00002-of-00002.gguf']);
  assert.match(splitGgufProblem(p1) ?? '', /missing.*m-00002-of-00002\.gguf.*Download/s);
  assert.match(splitGgufProblem(path.join(dir, 'm-00002-of-00002.gguf')) ?? '', /Load part 1/);
  fs.writeFileSync(path.join(dir, 'm-00002-of-00002.gguf'), 'x');
  assert.equal(splitGgufProblem(p1), null);
  assert.match(chatModelBlockReason({ fileName: 'm.gguf', splitMissing: ['m-00002-of-00002.gguf'] }) ?? '', /missing/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('downloadModel fetches every part of a split GGUF and resumes only missing parts', async () => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'split-dl-'));
  const realFetch = globalThis.fetch;
  const requested: string[] = [];
  const bodies: Record<string, Buffer> = {
    'q-00001-of-00002.gguf': ggufBytes('qwen2', 1000),
    'q-00002-of-00002.gguf': Buffer.alloc(3000, 7),
  };
  globalThis.fetch = (async (url: string) => {
    const name = decodeURIComponent(String(url).split('/').pop()!);
    requested.push(name);
    const b = bodies[name];
    if (!b) return new Response('nope', { status: 404 });
    return new Response(new Uint8Array(b), { status: 200, headers: { 'content-length': String(b.length) } });
  }) as typeof fetch;
  try {
    const ctrl = new ElectronModelsController(userData);
    const item = {
      id: 'hf:Qwen/Q-GGUF',
      provider: 'huggingface' as const,
      name: 'Q',
      author: 'Qwen',
      modelType: 'GGUF',
      downloads: 0,
      likes: 0,
      tags: [],
      description: '',
      downloadUrl: 'https://huggingface.co/Qwen/Q-GGUF/resolve/main/q-00001-of-00002.gguf',
      repoUrl: '',
      fileName: 'q-00001-of-00002.gguf',
      sizeLabel: '',
    };
    const progress: number[] = [];
    const res = await ctrl.downloadModel(item, (ev) => progress.push(ev.percent));
    assert.deepEqual(requested, ['q-00001-of-00002.gguf', 'q-00002-of-00002.gguf']);
    assert.equal(res.model.sizeBytes, bodies['q-00001-of-00002.gguf'].length + 3000);
    assert.equal(res.model.ggufMeta?.arch, 'qwen2');
    assert.ok(fs.existsSync(path.join(path.dirname(res.model.localFilePath!), 'q-00002-of-00002.gguf')));
    assert.equal(progress[progress.length - 1], 100);
    assert.deepEqual(ctrl.listInstalled()[0].splitMissing, []);

    // Simulate the user's case: part 2 missing → listed as missing; download again fetches only part 2.
    fs.rmSync(path.join(path.dirname(res.model.localFilePath!), 'q-00002-of-00002.gguf'));
    const listed = ctrl.listInstalled()[0];
    assert.deepEqual(listed.splitMissing, ['q-00002-of-00002.gguf']);
    // The engine refuses with a clear message instead of a generic load failure.
    const llama = new ElectronLlamaController(userData, null);
    await assert.rejects(llama.startServer({ modelPath: listed.localFilePath! }), /split into 2 files.*missing/s);
    requested.length = 0;
    await ctrl.downloadModel(listed, () => {});
    assert.deepEqual(requested, ['q-00002-of-00002.gguf']);
    assert.deepEqual(ctrl.listInstalled()[0].splitMissing, []);
    const reg = JSON.parse(fs.readFileSync(path.join(ctrl.getModelsDir(), 'registry.json'), 'utf-8').toString()) as unknown[];
    assert.ok(!JSON.stringify(reg).includes('splitMissing'));
  } finally {
    globalThis.fetch = realFetch;
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
