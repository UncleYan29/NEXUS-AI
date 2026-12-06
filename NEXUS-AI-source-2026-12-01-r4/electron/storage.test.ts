import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { classifyTensorKeys, familyFromCivitai, ImageModelLibrary, readSafetensorsKeys } from './core/imageModels';
import { buildCheckpointArgs, MediaStudio } from './core/mediaStudio';
import { planMove, readPointer, resolveDataDir, rewriteJsonPaths, writePointer } from './core/dataLocation';
import { ElectronModelsController } from './ipc/models';

function safetensors(file: string, keys: string[], meta: Record<string, string> = {}): void {
  const header: Record<string, unknown> = { __metadata__: meta };
  let off = 0;
  for (const k of keys) {
    header[k] = { dtype: 'F16', shape: [1], data_offsets: [off, off + 2] };
    off += 2;
  }
  const json = Buffer.from(JSON.stringify(header));
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(json.length));
  fs.writeFileSync(file, Buffer.concat([len, json, Buffer.alloc(off)]));
}

const SDXL = ['conditioner.embedders.0.transformer.text_model.embeddings.position_ids', 'conditioner.embedders.1.model.ln_final.weight', 'model.diffusion_model.input_blocks.0.0.weight', 'first_stage_model.decoder.conv_in.weight'];
const SD15 = ['cond_stage_model.transformer.text_model.embeddings.position_ids', 'model.diffusion_model.input_blocks.0.0.weight', 'first_stage_model.decoder.conv_in.weight'];
const FLUX = ['model.diffusion_model.double_blocks.0.img_attn.proj.weight'];
const LORA_XL = ['lora_unet_input_blocks_4_1_transformer_blocks_0_attn1_to_k.lora_down.weight', 'lora_te1_text_model_encoder_layers_0_mlp_fc1.lora_up.weight', 'lora_te2_text_model_encoder_layers_0_mlp_fc1.alpha'];
const LORA_15 = ['lora_unet_down_blocks_0_attentions_0_proj_in.lora_down.weight', 'lora_te_text_model_encoder_layers_0_mlp_fc1.lora_up.weight'];

test('image models: family and role come from the safetensors header (and Civitai metadata as fallback)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imgm-'));
  const f = path.join(dir, 'x.safetensors');
  safetensors(f, SDXL, { 'modelspec.architecture': 'stable-diffusion-xl-v1-base' });
  const r = readSafetensorsKeys(f);
  assert.equal(r.keys.length, 4);
  assert.deepEqual(classifyTensorKeys(r.keys), { role: 'checkpoint', family: 'sdxl' });
  assert.deepEqual(classifyTensorKeys(SD15), { role: 'checkpoint', family: 'sd1' });
  assert.deepEqual(classifyTensorKeys(FLUX), { role: 'checkpoint', family: 'flux' });
  assert.deepEqual(classifyTensorKeys(LORA_XL), { role: 'lora', family: 'sdxl' });
  assert.deepEqual(classifyTensorKeys(LORA_15), { role: 'lora', family: 'sd1' });
  assert.deepEqual(classifyTensorKeys(['lora_unet_x.lora_down.weight'], { ss_base_model_version: 'sdxl_base_v1-0' }), { role: 'lora', family: 'sdxl' });
  assert.deepEqual(familyFromCivitai('LORA', 'Pony'), { role: 'lora', family: 'sdxl' });
  assert.deepEqual(familyFromCivitai('Checkpoint', 'Illustrious'), { role: 'checkpoint', family: 'sdxl' });
  assert.deepEqual(familyFromCivitai('Checkpoint', 'SD 1.5'), { role: 'checkpoint', family: 'sd1' });
  assert.deepEqual(familyFromCivitai('Checkpoint', 'Flux.1 D'), { role: 'checkpoint', family: 'flux' });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('image library lists Civitai downloads + imported files, and generation uses the checkpoint and LoRA', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imglib-'));
  const dl = path.join(dir, 'downloads');
  fs.mkdirSync(dl);
  const pony = path.join(dl, 'ponyDiffusionV6XL.safetensors');
  safetensors(pony, SDXL);
  const flux = path.join(dl, 'fluxDev.safetensors');
  safetensors(flux, FLUX);
  const chat = path.join(dl, 'qwen.gguf');
  fs.writeFileSync(chat, 'GGUF');
  const own = path.join(dir, 'mine');
  fs.mkdirSync(own);
  const lora = path.join(own, 'neon_style.safetensors');
  safetensors(lora, LORA_XL);
  const registry = [
    { id: 'civitai:1', name: 'Pony Diffusion V6 XL', provider: 'civitai', modelType: 'Checkpoint', baseModel: 'Pony', localFilePath: pony },
    { id: 'civitai_red:2', name: 'Flux Dev finetune', provider: 'civitai_red', modelType: 'Checkpoint', baseModel: 'Flux.1 D', localFilePath: flux },
    { id: 'hf:qwen', name: 'Qwen', provider: 'huggingface', localFilePath: chat },
  ];
  const argsSeen: string[][] = [];
  const studio = new MediaStudio(dir, { platform: 'win32', listRegistry: () => registry });
  const added = studio.library.importFiles([lora]);
  assert.equal(added.length, 1);
  assert.equal(studio.library.importFiles([lora]).length, 0, 'no duplicates');
  assert.throws(() => studio.library.importFiles([path.join(dir, 'notes.txt')]), /not a model file/);

  const list = studio.imageModels();
  assert.deepEqual(list.map((m) => m.name).sort(), ['Flux Dev finetune', 'Pony Diffusion V6 XL', 'neon_style']);
  const ponyInfo = list.find((m) => m.id === 'civitai:1')!;
  assert.equal(ponyInfo.family, 'sdxl');
  assert.equal(ponyInfo.role, 'checkpoint');
  assert.equal(ponyInfo.unsupported, null);
  assert.match(list.find((m) => m.id === 'civitai_red:2')!.unsupported ?? '', /Flux/);
  const loraInfo = list.find((m) => m.role === 'lora')!;
  assert.equal(loraInfo.family, 'sdxl');
  assert.equal(loraInfo.source, 'imported');

  // Fake sd-cli records its arguments and writes the output.
  const engineDir = path.join(dir, 'fake');
  fs.mkdirSync(engineDir);
  const cli = path.join(engineDir, 'sd-cli');
  const argLog = path.join(dir, 'args.json');
  fs.writeFileSync(cli, `#!/usr/bin/env node
const a = process.argv.slice(2); require('fs').writeFileSync(${JSON.stringify(argLog)}, JSON.stringify(a));
require('fs').writeFileSync(a[a.indexOf('-o') + 1], Buffer.from([137,80,78,71]));
`);
  fs.chmodSync(cli, 0o755);
  fs.writeFileSync(path.join(dir, 'media', 'engines.json'), JSON.stringify({ sd: { tag: 't', variant: 'cpu', dir: engineDir, cli } }));
  // Z-Image preset NOT downloaded: library checkpoints still work.
  const item = await studio.generate({ kind: 'image', prompt: 'goth girl', modelId: 'civitai:1', loraId: loraInfo.id, loraWeight: 0.7, width: 832, height: 1216 }, () => {});
  const a = JSON.parse(fs.readFileSync(argLog, 'utf-8')) as string[];
  argsSeen.push(a);
  assert.equal(a[a.indexOf('-m') + 1], pony);
  assert.equal(a[a.indexOf('-p') + 1], 'goth girl <lora:neon_style:0.7>');
  assert.equal(a[a.indexOf('--lora-model-dir') + 1], own);
  assert.equal(a[a.indexOf('-W') + 1], '832');
  assert.equal(a[a.indexOf('--cfg-scale') + 1], '6');
  assert.ok(!a.includes('--vae'), 'no SDXL VAE fix downloaded yet');
  assert.equal(item.presetId, 'model:Pony Diffusion V6 XL');
  // With the SDXL VAE fix present it is used.
  const vae = path.join(studio.presetDir('sdxl-vae-fix'), 'sdxl_vae_fp16_fix.safetensors');
  fs.mkdirSync(path.dirname(vae), { recursive: true });
  fs.writeFileSync(vae, 'x');
  await studio.generate({ kind: 'image', prompt: 'x', modelId: 'civitai:1' }, () => {});
  const b = JSON.parse(fs.readFileSync(argLog, 'utf-8')) as string[];
  assert.equal(b[b.indexOf('--vae') + 1], vae);
  assert.equal(studio.status().aux?.[0].ready, true);
  // Refusals with clear reasons.
  await assert.rejects(studio.generate({ kind: 'image', prompt: 'x', modelId: 'civitai_red:2' }, () => {}), /Flux/);
  await assert.rejects(studio.generate({ kind: 'image', prompt: 'x', modelId: loraInfo.id }, () => {}), /lora, not a checkpoint/i);
  await assert.rejects(studio.generate({ kind: 'image', prompt: 'x', modelId: 'nope' }, () => {}), /no longer in your library/);
  await assert.rejects(studio.generate({ kind: 'image', prompt: 'x' }, () => {}), /Download the Z-Image/);
  assert.ok(studio.library.removeImported(loraInfo.id));
  assert.equal(fs.existsSync(lora), true, 'removing from the list keeps the file');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildCheckpointArgs: SD 1.5 defaults', () => {
  const a = buildCheckpointArgs('/m/v15.safetensors', 'sd1', { kind: 'image', prompt: 'cat', negative: 'blurry', seed: 5 }, '/o.png');
  assert.equal(a[a.indexOf('-W') + 1], '512');
  assert.equal(a[a.indexOf('-H') + 1], '768');
  assert.equal(a[a.indexOf('--steps') + 1], '25');
  assert.equal(a[a.indexOf('--clip-skip') + 1], '2');
  assert.equal(a[a.indexOf('-n') + 1], 'blurry');
  assert.equal(a[a.indexOf('-s') + 1], '5');
});

test('models folder move: same drive renames, other drive copies then deletes, registry is repointed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mvmodels-'));
  const ctrl = new ElectronModelsController(path.join(root, 'data'));
  const from = ctrl.getModelsDir();
  fs.mkdirSync(path.join(from, 'qwen'), { recursive: true });
  fs.writeFileSync(path.join(from, 'qwen', 'q.gguf'), Buffer.alloc(5000, 1));
  fs.writeFileSync(path.join(from, 'registry.json'), JSON.stringify([{ id: 'hf:q', name: 'Q', localPath: path.join(from, 'qwen'), localFilePath: path.join(from, 'qwen', 'q.gguf') }]));
  const to = path.join(root, 'D-drive', 'Models');
  const r = await ctrl.moveModelsDir(to);
  assert.equal(r.dir, to);
  assert.equal(ctrl.getModelsDir(), to);
  assert.equal(ctrl.listInstalled()[0].localFilePath, path.join(to, 'qwen', 'q.gguf'));
  assert.ok(fs.existsSync(path.join(to, 'qwen', 'q.gguf')));
  assert.ok(!fs.existsSync(path.join(from, 'qwen')));
  await assert.rejects(ctrl.moveModelsDir(path.join(to, 'inner')), /inside/);

  // Simulate another drive: rename fails with EXDEV, so files are copied with progress.
  const realRename = fs.renameSync;
  let calls = 0;
  (fs as { renameSync: typeof fs.renameSync }).renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
    if (String(b).includes('E-drive') && !String(b).endsWith('.gguf') && !String(a).endsWith('.moving')) {
      calls += 1;
      const e = new Error('cross-device') as NodeJS.ErrnoException;
      e.code = 'EXDEV';
      throw e;
    }
    return realRename(a, b);
  }) as typeof fs.renameSync;
  const progress: number[] = [];
  try {
    const to2 = path.join(root, 'E-drive', 'Models');
    await ctrl.moveModelsDir(to2, (p) => progress.push(p.doneBytes));
    assert.ok(calls > 0);
    assert.equal(fs.readFileSync(path.join(to2, 'qwen', 'q.gguf')).length, 5000);
    assert.ok(!fs.existsSync(path.join(to, 'qwen', 'q.gguf')), 'original removed after the copy');
    assert.equal(ctrl.listInstalled()[0].localFilePath, path.join(to2, 'qwen', 'q.gguf'));
    assert.ok(progress.length > 0);
  } finally {
    (fs as { renameSync: typeof fs.renameSync }).renameSync = realRename;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('data folder move happens at start: rename, path rewrite, failure falls back to the old folder', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'appdata-'));
  const def = path.join(appData, 'NEXUS AI');
  fs.mkdirSync(path.join(def, 'nexus-models'), { recursive: true });
  fs.writeFileSync(path.join(def, 'storage-config.json'), JSON.stringify({ modelsDir: path.join(def, 'nexus-models') }));
  fs.writeFileSync(path.join(def, 'Local State'), '{}');
  fs.mkdirSync(path.join(def, 'Cache'));
  // No pointer: default folder.
  assert.equal(resolveDataDir(appData, def).dir, def);

  const chosen = path.join(appData, 'other-drive');
  const target = planMove(def, chosen);
  assert.equal(target, path.join(chosen, 'NEXUS AI'));
  assert.throws(() => planMove(def, path.join(def, 'sub')), /inside/);
  writePointer(appData, { dataDir: target, pendingFrom: def });
  const r = resolveDataDir(appData, def);
  assert.equal(r.dir, target);
  assert.ok(!fs.existsSync(def), 'same drive: renamed, nothing left behind');
  assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'storage-config.json'), 'utf-8')).modelsDir, path.join(target, 'nexus-models'));
  assert.equal(readPointer(appData)?.movedFrom, def);
  assert.equal(readPointer(appData)?.pendingFrom, null);
  // Next start just uses it.
  assert.equal(resolveDataDir(appData, def).dir, target);

  // A move into a non-empty folder fails and keeps using the current folder.
  const busy = path.join(appData, 'busy', 'NEXUS AI');
  fs.mkdirSync(busy, { recursive: true });
  fs.writeFileSync(path.join(busy, 'x'), '1');
  writePointer(appData, { dataDir: busy, pendingFrom: target });
  const f = resolveDataDir(appData, def);
  assert.equal(f.dir, target);
  assert.match(f.pointer?.lastError ?? '', /not empty/);
  assert.ok(fs.existsSync(path.join(target, 'Local State')));

  // Folder vanished (unplugged drive): default folder, with a message.
  writePointer(appData, { dataDir: path.join(appData, 'gone') });
  const g = resolveDataDir(appData, def);
  assert.equal(g.dir, def);
  assert.match(g.pointer?.lastError ?? '', /not found/);

  // JSON rewrite covers escaped Windows-style paths too.
  const j = path.join(target, 'x.json');
  fs.writeFileSync(j, JSON.stringify({ p: path.join(target, 'a') }));
  assert.equal(rewriteJsonPaths(target, target, path.join(appData, 'z')), 2); // storage-config.json + x.json
  fs.rmSync(appData, { recursive: true, force: true });
});

test('library classification is cached and rebased', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imgcache-'));
  const lib = new ImageModelLibrary(dir);
  const f = path.join(dir, 'a.safetensors');
  safetensors(f, SD15);
  lib.importFiles([f]);
  assert.equal(lib.list([])[0].family, 'sd1');
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'image-models.json'), 'utf-8')).cache[f]);
  const moved = path.join(dir, 'moved');
  fs.mkdirSync(moved);
  fs.renameSync(f, path.join(moved, 'a.safetensors'));
  assert.equal(lib.list([])[0].missing, true);
  lib.rebase(dir, moved);
  // rebase maps <dir>/a.safetensors -> <moved>/a.safetensors
  assert.equal(lib.list([])[0].missing, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('data folder move to another drive copies (skipping caches) and keeps the old folder', () => {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'appdata2-'));
  const def = path.join(appData, 'NEXUS AI');
  fs.mkdirSync(path.join(def, 'media', 'outputs'), { recursive: true });
  fs.writeFileSync(path.join(def, 'media', 'outputs', 'img.png'), 'png');
  fs.writeFileSync(path.join(def, 'Local State'), '{"os_crypt":{}}');
  fs.mkdirSync(path.join(def, 'Code Cache'));
  fs.writeFileSync(path.join(def, 'Code Cache', 'big'), 'x');
  fs.writeFileSync(path.join(def, 'engines.json'), JSON.stringify({ cli: path.join(def, 'media', 'sd-cli.exe') }));
  const target = path.join(appData, 'E', 'NEXUS AI');
  writePointer(appData, { dataDir: target, pendingFrom: def });
  const real = fs.renameSync;
  (fs as { renameSync: typeof fs.renameSync }).renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
    if (String(a) === def) {
      const e = new Error('xdev') as NodeJS.ErrnoException;
      e.code = 'EXDEV';
      throw e;
    }
    return real(a, b);
  }) as typeof fs.renameSync;
  try {
    const r = resolveDataDir(appData, def);
    assert.equal(r.dir, target);
    assert.equal(fs.readFileSync(path.join(target, 'media', 'outputs', 'img.png'), 'utf-8'), 'png');
    assert.ok(fs.existsSync(path.join(target, 'Local State')), 'keystore file copied (encrypted API keys keep working)');
    assert.ok(!fs.existsSync(path.join(target, 'Code Cache')), 'caches skipped');
    assert.ok(fs.existsSync(def), 'old folder kept');
    assert.equal(readPointer(appData)?.oldDir, def);
    assert.equal(JSON.parse(fs.readFileSync(path.join(target, 'engines.json'), 'utf-8')).cli, path.join(target, 'media', 'sd-cli.exe'));
  } finally {
    (fs as { renameSync: typeof fs.renameSync }).renameSync = real;
    fs.rmSync(appData, { recursive: true, force: true });
  }
});

test('LoRAs for video / DiT models are recognised and not offered for SD checkpoints', () => {
  const ltx = ['diffusion_model.transformer_blocks.0.attn1.to_k.lora_A.weight', 'diffusion_model.transformer_blocks.0.attn1.to_k.lora_B.weight'];
  assert.deepEqual(classifyTensorKeys(ltx), { role: 'lora', family: 'video' });
  const wan = ['diffusion_model.blocks.0.self_attn.k.lora_A.weight', 'diffusion_model.blocks.0.self_attn.k.lora_B.weight'];
  assert.deepEqual(classifyTensorKeys(wan), { role: 'lora', family: 'video' });
  const fluxDiffusers = ['transformer.single_transformer_blocks.0.attn.to_k.lora_A.weight'];
  assert.deepEqual(classifyTensorKeys(fluxDiffusers), { role: 'lora', family: 'flux' });
  const sdxlDiffusers = ['unet.down_blocks.1.attentions.0.transformer_blocks.0.attn1.to_k.lora_A.weight', 'text_encoder_2.text_model.encoder.layers.0.mlp.fc1.lora_A.weight'];
  assert.deepEqual(classifyTensorKeys(sdxlDiffusers), { role: 'lora', family: 'sdxl' });
});

test('Civitai API key is sent only to Civitai; redirects to the CDN go without it; 401 explains what to do', async () => {
  const ctrl = new ElectronModelsController(fs.mkdtempSync(path.join(os.tmpdir(), 'civ-')));
  const seen: Array<{ url: string; auth: string | null }> = [];
  const realFetch = globalThis.fetch;
  let withKey = false;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const auth = (init.headers as Record<string, string>).Authorization ?? null;
    seen.push({ url: String(url), auth });
    if (String(url).includes('civitai.com/api/download')) {
      if (!auth) return new Response('{"error":"Unauthorized"}', { status: 401 });
      return new Response(null, { status: 307, headers: { location: 'https://cdn.example-storage.com/file?sig=abc' } });
    }
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-length': '3' } });
  }) as typeof fetch;
  try {
    const item = {
      id: 'civitai_red:1', provider: 'civitai_red' as const, name: 'CyberRealistic Pony', author: 'c', modelType: 'Checkpoint', baseModel: 'Pony',
      downloads: 0, likes: 0, tags: [], description: '', downloadUrl: 'https://civitai.com/api/download/models/42', repoUrl: '', fileName: 'cr.safetensors', sizeLabel: '',
    };
    await assert.rejects(ctrl.downloadModel(item, () => {}), /needs your API key.*Settings → Models/s);
    ctrl.getAuthToken = (host) => (withKey && /civitai/.test(host) ? 'abcdef0123456789abcdef' : null);
    withKey = true;
    seen.length = 0;
    const res = await ctrl.downloadModel(item, () => {});
    assert.equal(res.model.sizeBytes, 3);
    assert.equal(seen[0].auth, 'Bearer abcdef0123456789abcdef');
    assert.match(seen[1].url, /cdn\.example-storage\.com/);
    assert.equal(seen[1].auth, null, 'key never sent to the storage CDN');
  } finally {
    globalThis.fetch = realFetch;
  }
});
