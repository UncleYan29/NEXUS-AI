/**
 * Model pulse: a tiny real-time signal of what the local model is doing, fed by the token
 * stream (and token probabilities when Thought Lens data is available). The Living UI layer
 * reads it every animation frame; nothing here touches React state, so it costs ~nothing.
 */
export interface PulseState {
  /** 0..1, eased: is a reply being generated right now */
  active: number;
  /** 0..1, eased: how sure the model is about recent tokens (0.6 when unknown) */
  confidence: number;
  /** 0..1, decays: flash when a token was unlikely (the model "hesitated") */
  surprise: number;
  /** 0..1, decays: a beat on every token */
  beat: number;
  /** 0..1, decays: thinking (reasoning) tokens */
  reasoning: number;
}

const target = { active: 0, confidence: 0.6 };
const state: PulseState = { active: 0, confidence: 0.6, surprise: 0, beat: 0, reasoning: 0 };
let lastTick = 0;

export const modelPulse = {
  start(): void {
    target.active = 1;
    target.confidence = 0.6;
  },
  /** One streamed token. */
  token(kind: 'content' | 'reasoning' = 'content'): void {
    target.active = 1;
    state.beat = Math.min(1, state.beat + 0.55);
    if (kind === 'reasoning') state.reasoning = Math.min(1, state.reasoning + 0.35);
  },
  /** Probability of the token the model actually picked (from Thought Lens data). */
  probability(p: number): void {
    if (!Number.isFinite(p)) return;
    target.confidence = target.confidence * 0.7 + p * 0.3;
    if (p < 0.35) state.surprise = Math.min(1, state.surprise + (0.35 - p) * 2.4);
  },
  end(): void {
    target.active = 0;
  },
  /** Advance easing/decay; call once per animation frame. Returns false when fully idle. */
  tick(now: number): boolean {
    const dt = lastTick ? Math.min(0.1, (now - lastTick) / 1000) : 0.016;
    lastTick = now;
    const k = (rate: number) => 1 - Math.exp(-rate * dt);
    state.active += (target.active - state.active) * k(target.active > state.active ? 8 : 1.6);
    state.confidence += (target.confidence - state.confidence) * k(4);
    state.beat *= Math.exp(-9 * dt);
    state.surprise *= Math.exp(-5 * dt);
    state.reasoning *= Math.exp(-2 * dt);
    return state.active > 0.002 || state.beat > 0.002 || state.surprise > 0.002 || target.active > 0;
  },
  isActive(): boolean {
    return target.active > 0;
  },
  get(): Readonly<PulseState> {
    return state;
  },
  /** For tests. */
  _reset(): void {
    target.active = 0;
    target.confidence = 0.6;
    Object.assign(state, { active: 0, confidence: 0.6, surprise: 0, beat: 0, reasoning: 0 });
    lastTick = 0;
  },
};
