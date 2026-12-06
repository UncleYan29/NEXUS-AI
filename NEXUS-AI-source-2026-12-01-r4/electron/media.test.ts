import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildAceRequest,
  buildSdArgs,
  isAllowedMediaHost,
  MEDIA_PRESETS,
  MediaStudio,
  parseSdProgress,
  pickSdAssets,
  splitMultipartMixed,
} from './core/mediaStudio';

const asset = (name: string) => ({ name, size: 1, browser_download_url: `https://github.com/x/${name}`, digest: null });

test('media: picks the newest release that ships the Windows build (skips macOS-only releases)', () => {
  const releases = [
    { tag_name: 'master-921', assets: [asset('sd-master-aaa-bin-Darwin-macOS-26-arm64.zip')] },
    { tag_name: 'master-920', assets: [asset('sd-master-2f88688-bin-win-cuda12-x64.zip'), asset('cudart-sd-bin-win-cu12-x64.zip'), asset('sd-master-2f88688-bin-win-vulkan-x64.zip'), asset('sd-master-2f88688-bin-win-cpu-x64.zip')] },
  ];
  const cuda = pickSdAssets(releases, 'cuda12');
  assert.equal(cuda?.tag, 'master-920');
  assert.equal(cuda?.main.name, 'sd-master-2f88688-bin-win-cuda12-x64.zip');
  assert.equal(cuda?.cudart?.name, 'cudart-sd-bin-win-cu12-x64.zip');
  assert.equal(pickSdAssets(releases, 'vulkan')?.cudart, null);
  assert.equal(pickSdAssets([releases[0]], 'cuda12'), null);
});

test('media: progress parsing, allowed hosts, multipart audio extraction', () => {
  assert.deepEqual(parseSdProgress('\r|====>     | 3/8 - 1.20s/it\x1b[K\r|======>  | 5/8 - 1.10s/it'), { step: 5, total: 8 });
  assert.deepEqual(parseSdProgress('|==| 2/20 - 3.10it/s'), { step: 2, total: 20 });
  assert.equal(parseSdProgress('loading model'), null);
  assert.ok(isAllowedMediaHost('https://huggingface.co/a/b/resolve/main/c.gguf'));
  assert.ok(isAllowedMediaHost('https://cas-bridge.xethub.hf.co/x'));
  assert.ok(isAllowedMediaHost('https://objects.githubusercontent.com/x'));
  assert.ok(!isAllowedMediaHost('http://huggingface.co/x'), 'https only');
  assert.ok(!isAllowedMediaHost('https://evil.example.com/huggingface.co'));
  const b = 'ace-batch-boundary';
  const audio = Buffer.from('ID3fake-mp3-bytes\r\n--not-a-boundary');
  const body = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Type: audio/mpeg\r\n\r\n`), audio, Buffer.from(`\r\n--${b}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: form-data; name="latent"\r\n\r\n`),
    Buffer.from([1, 2, 3, 4]), Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  const parts = splitMultipartMixed(body, b);
  assert.equal(parts.length, 2);
  assert.equal(parts[0].headers['content-type'], 'audio/mpeg');
  assert.ok(parts[0].data.equals(audio), 'binary audio intact');
});

test('media: sd-cli and ACE-Step arguments follow the engines’ documented options', () => {
  const img = MEDIA_PRESETS.find((p) => p.kind === 'image')!;
  const a = buildSdArgs(img, '/m', { kind: 'image', prompt: 'cat', width: 1000, height: 3000, seed: 42 }, '/o/x.png');
  const at = (f: string) => a[a.indexOf(f) + 1];
  assert.equal(at('--diffusion-model'), path.join('/m', 'z_image_turbo-Q4_K.gguf'));
  assert.equal(at('--llm'), path.join('/m', 'Qwen3-4B-Instruct-2507-Q4_K_M.gguf'));
  assert.equal(at('--cfg-scale'), '1.0');
  assert.equal(at('-W'), '1008', 'snapped to a multiple of 16');
  assert.equal(at('-H'), '2048', 'clamped');
  assert.equal(at('-s'), '42');
  const vid = MEDIA_PRESETS.find((p) => p.kind === 'video')!;
  const v = buildSdArgs(vid, '/m', { kind: 'video', prompt: 'rain', frames: 30 }, '/o/x.webm');
  assert.equal(v[0], '-M');
  assert.equal(v[1], 'vid_gen');
  assert.equal(v[v.indexOf('--video-frames') + 1], '29', 'frames are 4n+1');
  assert.equal(v[v.indexOf('--t5xxl') + 1], path.join('/m', 'umt5-xxl-encoder-Q4_K_M.gguf'));
  assert.deepEqual(buildAceRequest({ kind: 'music', prompt: ' synthwave ', instrumental: true, durationSec: 999 }), {
    caption: 'synthwave', lyrics: '[Instrumental]', duration: 240, seed: -1, output_format: 'mp3', mp3_bitrate: 192,
  });
});

test('media: generation runs the engine, reports progress, frees and restores the chat model, saves to the gallery', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-media-'));
  const events: string[] = [];
  const studio = new MediaStudio(dir, {
    platform: 'win32',
    pauseChat: async () => {
      events.push('pause');
      return async () => {
        events.push('resume');
      };
    },
  });
  // Fake sd-cli: prints progress like the real one and writes the -o file.
  const engineDir = path.join(dir, 'fake');
  fs.mkdirSync(engineDir);
  const cli = path.join(engineDir, 'sd-cli');
  fs.writeFileSync(cli, `#!/usr/bin/env node
const a = process.argv.slice(2); const out = a[a.indexOf('-o') + 1];
for (let i = 1; i <= 4; i++) process.stdout.write('\\r|===| ' + i + '/4 - 0.10s/it');
require('fs').writeFileSync(out, Buffer.from([137,80,78,71]));
`);
  fs.chmodSync(cli, 0o755);
  fs.writeFileSync(path.join(dir, 'media', 'engines.json'), JSON.stringify({ sd: { tag: 't', variant: 'cpu', dir: engineDir, cli } }));
  const preset = MEDIA_PRESETS.find((p) => p.kind === 'image')!;
  fs.mkdirSync(studio.presetDir(preset.id), { recursive: true });
  for (const f of preset.files) fs.writeFileSync(path.join(studio.presetDir(preset.id), f.file), 'x');
  const progress: string[] = [];
  const item = await studio.generate({ kind: 'image', prompt: 'a neon cat' }, (p) => progress.push(p.label));
  assert.deepEqual(events, ['pause', 'resume']);
  assert.ok(progress.some((l) => l === 'Generating 4/4'), progress.join(' | '));
  assert.equal(studio.list()[0].id, item.id);
  assert.ok(studio.resolveOutput(item.file));
  assert.equal(studio.resolveOutput('../engines.json'), null, 'cannot escape the outputs folder');
  assert.ok(studio.remove(item.id));
  assert.equal(studio.list().length, 0);
  await assert.rejects(studio.generate({ kind: 'video', prompt: 'x' }, () => {}), /Download the Wan/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('media: music flow talks to ace-server the documented way (/lm, poll, /synth, multipart)', { skip: process.platform === 'win32' }, async () => {
  // Fake ace-server implementing the job API from docs/ARCHITECTURE.md.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-ace-'));
  const engineDir = path.join(dir, 'ace');
  fs.mkdirSync(engineDir);
  const server = path.join(engineDir, 'ace-server');
  fs.writeFileSync(server, `#!/usr/bin/env node
const http = require('http'); const a = process.argv.slice(2); const port = +a[a.indexOf('--port') + 1];
const jobs = {}; let n = 0; const seen = [];
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let body = '';
  req.on('data', (c) => body += c); req.on('end', () => {
    if (u.pathname === '/health') return res.end('{"status":"ok"}');
    if (req.method === 'POST' && (u.pathname === '/lm' || u.pathname === '/synth')) {
      const id = String(++n); jobs[id] = { kind: u.pathname, req: JSON.parse(body), polls: 0 };
      return res.end(JSON.stringify({ id }));
    }
    if (u.pathname === '/job') {
      const j = jobs[u.searchParams.get('id')];
      if (!u.searchParams.get('result')) { j.polls++; return res.end(JSON.stringify({ status: j.polls > 1 ? 'done' : 'running' })); }
      if (j.kind === '/lm') return res.end(JSON.stringify([{ ...j.req, lyrics: '[verse] la la', audio_codes: '1,2,3' }]));
      if (j.req.audio_codes !== '1,2,3' || j.req.caption !== 'synthwave') { res.statusCode = 500; return res.end('{"error":"bad synth request"}'); }
      const b = 'ace-batch-boundary'; res.setHeader('Content-Type', 'multipart/mixed; boundary=' + b);
      return res.end(Buffer.concat([Buffer.from('--' + b + '\\r\\nContent-Type: audio/mpeg\\r\\n\\r\\n'), Buffer.alloc(2048, 7), Buffer.from('\\r\\n--' + b + '\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\n'), Buffer.alloc(16), Buffer.from('\\r\\n--' + b + '--\\r\\n')]));
    }
    res.statusCode = 404; res.end('{}');
  });
}).listen(port, '127.0.0.1');
`);
  fs.chmodSync(server, 0o755);
  const studio = new MediaStudio(dir, { platform: 'win32' });
  fs.writeFileSync(path.join(dir, 'media', 'engines.json'), JSON.stringify({ ace: { variant: 'cpu', dir: engineDir, server } }));
  const preset = MEDIA_PRESETS.find((p) => p.kind === 'music')!;
  fs.mkdirSync(studio.presetDir(preset.id), { recursive: true });
  for (const f of preset.files) fs.writeFileSync(path.join(studio.presetDir(preset.id), f.file), 'x');
  const labels: string[] = [];
  const item = await studio.generate({ kind: 'music', prompt: 'synthwave', durationSec: 30 }, (p) => labels.push(p.label));
  assert.equal(item.file.endsWith('.mp3'), true);
  const bytes = fs.readFileSync(path.join(studio.outputsDir, item.file));
  assert.equal(bytes.length, 2048, 'only the audio part is saved');
  assert.ok(labels.some((l) => l.startsWith('Writing the song')) && labels.some((l) => l.startsWith('Rendering audio')));
  fs.rmSync(dir, { recursive: true, force: true });
  void http; // keep import used
});

test('media: outputs folder holds only the media files; old .json sidecars are moved out', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-media-clean-'));
  // An output + sidecar written by an older version.
  const outputs = path.join(dir, 'media', 'outputs');
  fs.mkdirSync(outputs, { recursive: true });
  fs.writeFileSync(path.join(outputs, 'image-old.png'), 'png');
  fs.writeFileSync(path.join(outputs, 'image-old.json'), JSON.stringify({ id: 'image-old', kind: 'image', file: 'image-old.png', prompt: 'p', presetId: 'z', createdAt: '2026-01-01', params: {}, durationMs: 1 }));
  const studio = new MediaStudio(dir, { platform: 'win32' });
  assert.deepEqual(fs.readdirSync(outputs), ['image-old.png']);
  assert.equal(studio.list()[0].id, 'image-old');
  // New generations don't write .json into outputs either.
  const engineDir = path.join(dir, 'fake');
  fs.mkdirSync(engineDir);
  const cli = path.join(engineDir, 'sd-cli');
  fs.writeFileSync(cli, `#!/usr/bin/env node
const a = process.argv.slice(2); require('fs').writeFileSync(a[a.indexOf('-o') + 1], 'png');`);
  fs.chmodSync(cli, 0o755);
  fs.writeFileSync(path.join(dir, 'media', 'engines.json'), JSON.stringify({ sd: { tag: 't', variant: 'cpu', dir: engineDir, cli } }));
  const preset = MEDIA_PRESETS.find((p) => p.kind === 'image')!;
  fs.mkdirSync(studio.presetDir(preset.id), { recursive: true });
  for (const f of preset.files) fs.writeFileSync(path.join(studio.presetDir(preset.id), f.file), 'x');
  const item = await studio.generate({ kind: 'image', prompt: 'x', width: 1000, height: 700 }, () => {});
  assert.ok(fs.readdirSync(outputs).every((n) => !n.endsWith('.json')), fs.readdirSync(outputs).join(','));
  assert.equal(studio.list().length, 2);
  assert.ok(studio.remove(item.id));
  assert.ok(!fs.existsSync(path.join(outputs, item.file)));
  assert.ok(studio.remove('image-old'));
  assert.equal(studio.list().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('media: video defaults to 10 s at 16 fps and allows up to 20 s; custom sizes are rounded', () => {
  const v = MEDIA_PRESETS.find((p) => p.kind === 'video')!;
  const a = buildSdArgs(v, '/m', { kind: 'video', prompt: 'rain' }, '/o.webm');
  assert.equal(a[a.indexOf('--video-frames') + 1], '161');
  assert.equal(a[a.indexOf('--fps') + 1], '16');
  const b = buildSdArgs(v, '/m', { kind: 'video', prompt: 'rain', frames: 999, width: 1000, height: 562 }, '/o.webm');
  assert.equal(b[b.indexOf('--video-frames') + 1], '321');
  assert.equal(b[b.indexOf('-W') + 1], '1008');
  assert.equal(b[b.indexOf('-H') + 1], '560');
  const i = buildSdArgs(MEDIA_PRESETS[0], '/m', { kind: 'image', prompt: 'x', width: 1920, height: 1080 }, '/o.png');
  assert.equal(i[i.indexOf('-W') + 1], '1920');
  assert.equal(i[i.indexOf('-H') + 1], '1088');
});
