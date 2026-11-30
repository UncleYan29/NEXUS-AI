import React, { useEffect, useRef } from 'react';

interface LiveActivityWaveformProps {
  isThinking: boolean;
  animationsEnabled: boolean;
  streamTelemetry: boolean;
  /** 0..1 real activity level (e.g. generation speed). Idle engines show a near-flat line. */
  level?: number;
}

/**
 * High-density symmetric glowing mirrored needle spectrum matching the reference
 * LIVE ACTIVITY waveform (electric cyan on left -> indigo/violet on right).
 */
export const LiveActivityWaveform: React.FC<LiveActivityWaveformProps> = ({
  isThinking,
  animationsEnabled,
  streamTelemetry,
  level = 1,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({ isThinking, animationsEnabled, streamTelemetry, level });
  stateRef.current = { isThinking, animationsEnabled, streamTelemetry, level };
  const smoothLevel = useRef(level);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;
    let phase = 0;

    const drawFrame = (timeMs: number) => {
      const { isThinking: thinking, animationsEnabled: anim, streamTelemetry: stream, level: target } =
        stateRef.current;
      // Ease toward the real activity level so the waveform rises and falls with the engine.
      smoothLevel.current += (Math.max(0.04, Math.min(1, target)) - smoothLevel.current) * 0.08;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssWidth = canvas.clientWidth || 242;
      const cssHeight = canvas.clientHeight || 54;
      const targetW = Math.round(cssWidth * dpr);
      const targetH = Math.round(cssHeight * dpr);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssWidth, cssHeight);

      const midY = cssHeight / 2;
      const needleCount = 116;
      const step = cssWidth / needleCount;

      if (anim && (thinking || stream)) {
        phase = timeMs * (thinking ? 0.0052 : 0.0022);
      }

      // Soft horizontal gradient from electric cyan to deep blue to vivid purple-violet
      const strokeGrad = ctx.createLinearGradient(0, 0, cssWidth, 0);
      strokeGrad.addColorStop(0.0, 'rgba(14, 165, 233, 0.72)');
      strokeGrad.addColorStop(0.24, '#22d3ee');
      strokeGrad.addColorStop(0.48, '#38bdf8');
      strokeGrad.addColorStop(0.64, '#6366f1');
      strokeGrad.addColorStop(0.8, '#8b5cf6');
      strokeGrad.addColorStop(1.0, 'rgba(124, 58, 237, 0.78)');

      // Center razor-thin glowing horizon line
      ctx.save();
      ctx.strokeStyle = strokeGrad;
      ctx.globalAlpha = 0.42;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(cssWidth, midY);
      ctx.stroke();
      ctx.restore();

      const maxAmp = cssHeight * 0.44 * smoothLevel.current;

      // Compute mirrored asymmetric harmonic heights matching the reference multi-peak silhouette
      const getHeight = (i: number) => {
        const u = i / (needleCount - 1); // 0..1

        // Edge taper so ends gently dissolve to zero
        const edge = Math.pow(Math.sin(Math.PI * u), 0.75);

        // 3 primary spectral lobes matching the reference:
        // Left lobe (~0.13), main cyan lobe (~0.28), right violet lobe (~0.68), tail (~0.88)
        const lobe1 = 0.48 * Math.exp(-Math.pow((u - 0.13) / 0.048, 2));
        const lobe2 = 0.88 * Math.exp(-Math.pow((u - 0.28) / 0.055, 2));
        const lobe3 = 0.78 * Math.exp(-Math.pow((u - 0.68) / 0.052, 2));
        const lobe4 = 0.42 * Math.exp(-Math.pow((u - 0.87) / 0.055, 2));
        const baseBed = 0.14 + lobe1 + lobe2 + lobe3 + lobe4;

        // Fine needle-to-needle harmonic carrier (gives crisp spiky alternation like audio spectrum)
        const spikeA = Math.abs(Math.sin(i * 1.47 + phase * 1.15));
        const spikeB = Math.abs(Math.cos(i * 2.31 - phase * 0.85));
        const fineCarrier = 0.34 + 0.66 * (0.62 * spikeA + 0.38 * spikeB);

        // Live thinking surge wave
        const surge = thinking
          ? 0.88 + 0.34 * Math.sin(u * 12 - phase * 2.1)
          : 0.94 + 0.08 * Math.sin(u * 9 - phase * 1.1);

        const norm = Math.min(1, Math.max(0.03, edge * baseBed * fineCarrier * surge));
        return norm * maxAmp;
      };

      // Pass 1: Soft outer neon aura around active spectral needles
      ctx.save();
      ctx.strokeStyle = strokeGrad;
      ctx.lineWidth = 2.4;
      ctx.globalAlpha = thinking ? 0.28 : 0.18;
      ctx.shadowColor = thinking ? '#a855f7' : '#22d3ee';
      ctx.shadowBlur = thinking ? 12 : 8;
      ctx.beginPath();
      for (let i = 0; i < needleCount; i++) {
        const x = i * step + step * 0.5;
        const h = getHeight(i);
        ctx.moveTo(x, midY - h);
        ctx.lineTo(x, midY + h);
      }
      ctx.stroke();
      ctx.restore();

      // Pass 2: Razor-sharp glowing 1px vertical spectrum needles
      ctx.save();
      ctx.strokeStyle = strokeGrad;
      ctx.lineWidth = 1.05;
      ctx.globalAlpha = 0.94;
      ctx.beginPath();
      for (let i = 0; i < needleCount; i++) {
        const x = i * step + step * 0.5;
        const h = getHeight(i);
        // Slight organic asymmetry between top and bottom tips like in the screenshot
        const topH = h * (0.92 + 0.14 * Math.sin(i * 1.9 + phase));
        const botH = h * (0.88 + 0.16 * Math.cos(i * 1.7 - phase));
        ctx.moveTo(x, midY - topH);
        ctx.lineTo(x, midY + botH);
      }
      ctx.stroke();
      ctx.restore();

      ctx.restore();

      if (anim && (thinking || stream)) {
        rafId = window.requestAnimationFrame(drawFrame);
      }
    };

    drawFrame(performance.now());
    if (animationsEnabled && (isThinking || streamTelemetry)) {
      rafId = window.requestAnimationFrame(drawFrame);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isThinking, animationsEnabled, streamTelemetry]);

  return (
    <div
      aria-hidden="true"
      data-testid="live-activity-waveform"
      className="relative mb-3 h-[54px] w-full overflow-hidden"
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
};
