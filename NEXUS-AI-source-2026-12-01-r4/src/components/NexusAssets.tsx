import React, { useEffect, useState } from 'react';

export const REFERENCE_IMAGE_URL =
  './assets/aistudio/UniversalUpscaler_Pro_Precise_2_1f1e9995-6de1-68a0-b26f-ebf85ef00f5f__1__8d40f964.jpg';

export const NEXUS_BACKGROUND_URL = './assets/aistudio/nexus-background.jpg';

export interface CroppedNexusAssets {
  characterBackdrop: string | null;
  bannerCity: string | null;
  userAvatar: string | null;
  planetEdge: string | null;
}

function cropRegion(
  img: HTMLImageElement,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): string {
  const sx = Math.round(img.naturalWidth * rx);
  const sy = Math.round(img.naturalHeight * ry);
  const sw = Math.max(1, Math.round(img.naturalWidth * rw));
  const sh = Math.max(1, Math.round(img.naturalHeight * rh));

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  return canvas.toDataURL('image/jpeg', 0.92);
}

export function useNexusCroppedAssets(): CroppedNexusAssets {
  const [assets, setAssets] = useState<CroppedNexusAssets>({
    characterBackdrop: null,
    bannerCity: null,
    userAvatar: null,
    planetEdge: null,
  });

  useEffect(() => {
    let active = true;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!active) return;
      try {
        setAssets({
          // Full cyberpunk portrait cleanly framed between banner subtitle and bottom composer
          characterBackdrop: cropRegion(img, 0.155, 0.23, 0.28, 0.625),
          // Center gothic skyline & moonlit planet without left/right baked-in text
          bannerCity: cropRegion(img, 0.515, 0.095, 0.165, 0.205),
          // Top-right user portrait avatar
          userAvatar: cropRegion(img, 0.938, 0.014, 0.044, 0.076),
          // Bottom-right glowing blue planet arc without baked-in card text
          planetEdge: cropRegion(img, 0.885, 0.735, 0.105, 0.185),
        });
      } catch {
        // Fallback gradients remain active if canvas extraction fails
      }
    };
    img.src = REFERENCE_IMAGE_URL;
    return () => {
      active = false;
    };
  }, []);

  return assets;
}

export const NexusPrismLogo: React.FC<{
  size?: number;
  className?: string;
  thinking?: boolean;
}> = ({ size = 24, className = '', thinking = false }) => {
  const gradId = thinking ? 'nexusPrismThinkingStroke' : 'nexusPrismStroke';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={`${thinking ? 'animate-nexus-triangle-pulse' : ''} ${className}`}
    >
      <defs>
        <linearGradient id={gradId} x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8">
            {thinking && (
              <animate
                attributeName="stop-color"
                values="#22d3ee;#3b82f6;#a855f7;#ec4899;#22d3ee"
                dur="2.8s"
                repeatCount="indefinite"
              />
            )}
          </stop>
          <stop offset="55%" stopColor="#0ea5e9">
            {thinking && (
              <animate
                attributeName="stop-color"
                values="#0ea5e9;#8b5cf6;#ec4899;#38bdf8;#0ea5e9"
                dur="2.8s"
                repeatCount="indefinite"
              />
            )}
          </stop>
          <stop offset="100%" stopColor="#a855f7">
            {thinking && (
              <animate
                attributeName="stop-color"
                values="#a855f7;#ec4899;#22d3ee;#6366f1;#a855f7"
                dur="2.8s"
                repeatCount="indefinite"
              />
            )}
          </stop>
        </linearGradient>
      </defs>
      <path
        d="M16 5L27 25H5L16 5Z"
        stroke={`url(#${gradId})`}
        strokeWidth={thinking ? '2.8' : '2.5'}
        strokeLinejoin="round"
      />
      <path
        d="M16 11.5L21.5 21.5H10.5L16 11.5Z"
        stroke={thinking ? `url(#${gradId})` : '#7dd3fc'}
        strokeWidth={thinking ? '1.8' : '1.4'}
        strokeLinejoin="round"
        opacity={thinking ? '0.96' : '0.85'}
      />
    </svg>
  );
};

