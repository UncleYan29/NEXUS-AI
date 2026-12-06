import React, { useEffect, useRef } from 'react';
import { modelPulse } from '../utils/modelPulse';

/**
 * Living UI: the room reacts to the model while it writes.
 *  - cool cyan wash when the model is sure of its words, warm magenta when it is unsure
 *  - neon flicker when it picks an unlikely token (a "hesitation")
 *  - a heartbeat on every token (also drives the AI status emblem via --nx-beat)
 *  - violet haze while it is thinking (reasoning tokens)
 * Values are written as CSS variables on <html>, so no React re-render happens per frame.
 */
export const LivingAmbience: React.FC<{ enabled: boolean }> = ({ enabled }) => {
  const raf = useRef<number | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    const write = (a: number, c: number, s: number, b: number, r: number) => {
      root.style.setProperty('--nx-active', a.toFixed(3));
      root.style.setProperty('--nx-conf', c.toFixed(3));
      root.style.setProperty('--nx-surprise', s.toFixed(3));
      root.style.setProperty('--nx-beat', b.toFixed(3));
      root.style.setProperty('--nx-reason', r.toFixed(3));
    };
    if (!enabled) {
      write(0, 0.6, 0, 0, 0);
      return;
    }
    let running = false;
    const loop = (now: number) => {
      const alive = modelPulse.tick(now);
      const st = modelPulse.get();
      // Flicker: jitter the surprise flash so it reads as failing neon, not a fade.
      const jitter = st.surprise > 0.05 ? 0.55 + Math.random() * 0.45 : 1;
      write(st.active, st.confidence, st.surprise * jitter, st.beat, st.reasoning);
      if (alive) raf.current = requestAnimationFrame(loop);
      else running = false;
    };
    const wake = () => {
      if (running) return;
      running = true;
      raf.current = requestAnimationFrame(loop);
    };
    // Poll cheaply for new activity while idle (no per-token React work needed).
    const idle = window.setInterval(() => {
      if (!running && (modelPulse.isActive() || modelPulse.get().beat > 0.01)) wake();
    }, 120);
    wake();
    return () => {
      window.clearInterval(idle);
      if (raf.current) cancelAnimationFrame(raf.current);
      write(0, 0.6, 0, 0, 0);
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div aria-hidden="true" data-testid="living-ambience" className="pointer-events-none absolute inset-0">
      <div className="nx-amb-cool absolute inset-0" />
      <div className="nx-amb-warm absolute inset-0" />
      <div className="nx-amb-reason absolute inset-0" />
      <div className="nx-amb-flicker absolute inset-0" />
    </div>
  );
};
