import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { ImagePlus, RotateCcw } from 'lucide-react';

/**
 * Modular custom images: any widget or tab can expose an "image slot" the user fills with
 * their own picture. Images are downscaled and stored locally (never uploaded anywhere).
 *
 * Slot ids: "tab:<section>" for page backgrounds, "widget:<name>" for widget art.
 */
const STORAGE_KEY = 'nexus_image_slots_v1';

type SlotMap = Record<string, string>;

interface ImageSlotsCtx {
  slots: SlotMap;
  setSlot: (slot: string, dataUrl: string | null) => void;
}

const Ctx = createContext<ImageSlotsCtx>({ slots: {}, setSlot: () => {} });

function loadSlots(): SlotMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as SlotMap) : {};
  } catch {
    return {};
  }
}

export const ImageSlotsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [slots, setSlots] = useState<SlotMap>(loadSlots);
  const setSlot = useCallback((slot: string, dataUrl: string | null) => {
    setSlots((prev) => {
      const next = { ...prev };
      if (dataUrl) next[slot] = dataUrl;
      else delete next[slot];
      // Throws on quota errors so the caller can tell the user.
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return <Ctx.Provider value={{ slots, setSlot }}>{children}</Ctx.Provider>;
};

export function useImageSlots(): ImageSlotsCtx {
  return useContext(Ctx);
}

export function useImageSlot(slot: string): string | null {
  return useContext(Ctx).slots[slot] ?? null;
}

/** Downscale an image file to a JPEG data URL no wider than maxW. */
export function imageFileToDataUrl(file: File, maxW: number, quality = 0.86): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please choose an image (PNG, JPG, WebP).'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Unsupported image format.'));
    };
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxW / (img.naturalWidth || maxW));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Could not process the image.'));
        return;
      }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.src = url;
  });
}

interface ImageSlotButtonProps {
  slot: string;
  /** Shown in the tooltip, e.g. "header image". */
  label: string;
  /** Max stored width; page backgrounds need more than small widgets. */
  maxWidth?: number;
  className?: string;
}

/**
 * Tiny change/reset control. Hidden until the parent (which must have the `group/slot` class)
 * is hovered or the control has focus, so it never clutters the interface.
 */
export const ImageSlotButton: React.FC<ImageSlotButtonProps> = ({ slot, label, maxWidth = 1600, className = '' }) => {
  const { slots, setSlot } = useImageSlots();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hasCustom = Boolean(slots[slot]);

  const pick = async (file: File) => {
    setError(null);
    try {
      const dataUrl = await imageFileToDataUrl(file, maxWidth);
      setSlot(slot, dataUrl);
    } catch (err: unknown) {
      const quota = err instanceof DOMException && err.name === 'QuotaExceededError';
      setError(quota ? 'Storage full: reset another custom image first.' : err instanceof Error ? err.message : 'Could not use this image.');
      window.setTimeout(() => setError(null), 4000);
    }
  };

  return (
    <div
      data-no-drag
      className={`pointer-events-auto z-20 flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/slot:opacity-100 ${className}`}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label={`Choose ${label}`}
        data-testid={`slot-input-${slot}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void pick(f);
        }}
      />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          inputRef.current?.click();
        }}
        title={`Change ${label}`}
        aria-label={`Change ${label}`}
        data-testid={`slot-button-${slot}`}
        className="flex h-6 w-6 items-center justify-center rounded-md border border-white/10 bg-[#030712]/70 text-slate-300 backdrop-blur-md hover:border-sky-400/60 hover:text-white"
      >
        <ImagePlus className="h-3.5 w-3.5" />
      </button>
      {hasCustom && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSlot(slot, null);
          }}
          title={`Reset ${label}`}
          aria-label={`Reset ${label}`}
          className="flex h-6 w-6 items-center justify-center rounded-md border border-white/10 bg-[#030712]/70 text-slate-400 backdrop-blur-md hover:border-rose-400/60 hover:text-rose-200"
        >
          <RotateCcw className="h-3 w-3" />
        </button>
      )}
      {error && (
        <span className="max-w-[220px] rounded bg-rose-950/90 px-2 py-0.5 text-[10.5px] text-rose-200">{error}</span>
      )}
    </div>
  );
};
