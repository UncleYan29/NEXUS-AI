import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

/**
 * Mind Sliders: steer how the local model "thinks" with control vectors.
 *
 * The user describes two opposite styles (e.g. "warm and poetic" vs "cold and technical").
 * NEXUS builds matching prompt pairs with the model's own chat template, runs llama.cpp's
 * cvector-generator on the user's GPU to find the activation direction between them, and
 * the engine then adds that direction at a user-chosen strength (--control-vector-scaled).
 * Vectors are specific to the model they were computed for.
 */
export interface MindSlider {
  id: string;
  name: string;
  /** Style the slider moves toward at positive values. */
  positive: string;
  /** Style it moves toward at negative values. */
  negative: string;
  /** GGUF model the vector was computed for. */
  modelPath: string;
  /** Control-vector GGUF file. */
  file: string;
  /** Applied strength, -2..2 (0 = off). */
  scale: number;
  createdAt: string;
}

const NEUTRAL_QUESTIONS = [
  'Tell me about yourself.',
  'What do you think about the ocean?',
  'Describe your morning.',
  'How would you explain gravity?',
  'What makes a good friend?',
  'Give me advice for a rainy day.',
  'What is your opinion of cities at night?',
  'How should I start learning to draw?',
  'Describe a forest.',
  'What happens when a computer boots?',
  'Write a sentence about time.',
  'What would you cook for dinner?',
  'How do birds find their way?',
  'Explain what music is.',
  'What do you see when you look at the stars?',
  'Summarize what a library is.',
];

const ASSISTANT_STARTS = ['I', 'Well,', 'The', 'Sure,', 'Honestly,', 'It', 'When', 'Let me', 'Here', 'So,', 'My', 'Of course', 'This', 'There', 'You', 'At'];

export interface ContrastPair {
  positive: { system: string; user: string; prefix: string };
  negative: { system: string; user: string; prefix: string };
}

/** Same question, same answer opening, opposite style instruction: only the style differs. */
export function buildContrastPairs(positive: string, negative: string, count = NEUTRAL_QUESTIONS.length): ContrastPair[] {
  const pos = positive.trim();
  const neg = negative.trim();
  if (!pos || !neg) throw new Error('Describe both sides of the slider.');
  const persona = (s: string) => `Respond in a style that is ${s}. Stay fully in this style.`;
  return NEUTRAL_QUESTIONS.slice(0, Math.max(2, Math.min(count, NEUTRAL_QUESTIONS.length))).map((q, i) => ({
    positive: { system: persona(pos), user: q, prefix: ASSISTANT_STARTS[i % ASSISTANT_STARTS.length] },
    negative: { system: persona(neg), user: q, prefix: ASSISTANT_STARTS[i % ASSISTANT_STARTS.length] },
  }));
}

/** cvector-generator reads one prompt per line and un-escapes \n, \\ etc. */
export function escapeForPromptFile(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\r/g, '').replace(/\n/g, '\\n');
}

/** Fallback when the server cannot format with the model's template (ChatML). */
export function chatMlPrompt(system: string, user: string, prefix: string): string {
  return `<|im_start|>system\n${system}<|im_end|>\n<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n${prefix}`;
}

/** Engine args for the active vectors; newer builds take FNAME:SCALE,... , older ones FNAME SCALE. */
export function controlVectorArgs(vectors: Array<{ file: string; scale: number }>, colonFormat: boolean): string[] {
  const active = vectors.filter((v) => v.scale !== 0 && Number.isFinite(v.scale));
  if (active.length === 0) return [];
  if (colonFormat) {
    return ['--control-vector-scaled', active.map((v) => `${v.file}:${round(v.scale)}`).join(',')];
  }
  return active.flatMap((v) => ['--control-vector-scaled', v.file, String(round(v.scale))]);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/** "Evaluating prompt[3/16]" → 3/16 */
export function parseGeneratorProgress(line: string): { done: number; total: number } | null {
  const m = /Evaluating prompt\[(\d+)\/(\d+)\]/.exec(line);
  return m ? { done: Number(m[1]), total: Number(m[2]) } : null;
}

export function clampScale(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.min(2, Math.max(-2, v)) * 100) / 100;
}

export class MindSliderStore {
  readonly dir: string;
  private file: string;

  constructor(userDataDir: string) {
    this.dir = path.join(userDataDir, 'mind-sliders');
    this.file = path.join(this.dir, 'sliders.json');
  }

  private read(): MindSlider[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf-8'));
      return Array.isArray(raw) ? (raw as MindSlider[]).filter((s) => s && typeof s.id === 'string') : [];
    } catch {
      return [];
    }
  }

  private write(list: MindSlider[]): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(list, null, 2), 'utf-8');
  }

  list(modelPath?: string | null): MindSlider[] {
    const all = this.read().filter((s) => fs.existsSync(s.file));
    if (!modelPath) return all;
    const key = path.resolve(modelPath).toLowerCase();
    return all.filter((s) => path.resolve(s.modelPath).toLowerCase() === key);
  }

  newVectorPath(): { id: string; file: string } {
    const id = crypto.randomBytes(6).toString('hex');
    fs.mkdirSync(this.dir, { recursive: true });
    return { id, file: path.join(this.dir, `${id}.gguf`) };
  }

  add(slider: MindSlider): MindSlider {
    const list = this.read().filter((s) => s.id !== slider.id);
    list.push(slider);
    this.write(list);
    return slider;
  }

  setScale(id: string, scale: unknown): MindSlider | null {
    const list = this.read();
    const s = list.find((x) => x.id === id);
    if (!s) return null;
    s.scale = clampScale(scale);
    this.write(list);
    return s;
  }

  remove(id: string): boolean {
    const list = this.read();
    const s = list.find((x) => x.id === id);
    if (!s) return false;
    try {
      fs.rmSync(s.file, { force: true });
    } catch {
      // ignore
    }
    this.write(list.filter((x) => x.id !== id));
    return true;
  }

  /** Vectors to load with this model (non-zero strength only). */
  activeVectors(modelPath: string): Array<{ file: string; scale: number }> {
    return this.list(modelPath)
      .filter((s) => s.scale !== 0)
      .map((s) => ({ file: s.file, scale: s.scale }));
  }
}
