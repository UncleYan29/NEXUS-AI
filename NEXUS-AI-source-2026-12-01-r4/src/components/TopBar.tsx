import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Camera,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  Cpu,
  Globe2,
  ImageIcon,
  LocateFixed,
  Lock,
  MapPin,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Sun,
  Unlock,
  Wind,
  X,
} from 'lucide-react';
import { DEFAULT_SECTOR_TELEMETRY } from '../data/nexusSeed';
import {
  ActiveModelDescriptor,
  NexusAccountProfile,
  NexusNavSection,
  SectorTelemetryState,
} from '../types/nexus';
import {
  describeWeatherCode,
  formatCoordinates,
  parseCoordinatePair,
} from '../utils/nexusLogic';
import { desktopGeocodeSector, desktopWeatherTelemetry } from '@desktop-bridge';

interface TopBarProps {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  userAvatarUrl: string | null;
  accountProfile: NexusAccountProfile;
  onUpdateAccountProfile: (next: NexusAccountProfile) => void;
  hasCustomBackground?: boolean;
  backgroundDim?: number;
  onSetBackground?: (dataUrl: string | null) => Promise<void> | void;
  onSetBackgroundDim?: (dim: number) => void;
  sectorTelemetry: SectorTelemetryState;
  onUpdateSectorTelemetry: (next: SectorTelemetryState) => void;
  activeModelDescriptor: ActiveModelDescriptor;
  installedModelsCount: number;
  activeMcpCount: number;
  onNavigate: (section: NexusNavSection) => void;
  onNewChat: () => void;
}

interface GeocodeCandidate {
  id: string;
  name: string;
  label: string;
  lat: number;
  lon: number;
}

/** Scale a wallpaper to at most 2560 px wide (keeps aspect) so it stays small enough to store locally. */
export function resizeBackgroundFileToDataUrl(file: File, maxW = 2560): Promise<string> {
  return new Promise((resolve, reject) => {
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
      resolve(canvas.toDataURL('image/jpeg', 0.88));
    };
    img.src = url;
  });
}

function resizeImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read selected image.'));
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) {
        reject(new Error('Invalid image file.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported image format.'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        const minSide = Math.min(img.width, img.height) || 1;
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        try {
          resolve(canvas.toDataURL('image/webp', 0.86));
        } catch {
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        }
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

function renderWeatherIcon(weatherLabel: string) {
  const lower = weatherLabel.toLowerCase();
  if (lower.includes('thunder')) {
    return <CloudLightning className="h-4 w-4 text-amber-300" />;
  }
  if (lower.includes('rain')) {
    return <CloudRain className="h-4 w-4 text-sky-300" />;
  }
  if (lower.includes('snow')) {
    return <CloudSnow className="h-4 w-4 text-cyan-200" />;
  }
  if (lower.includes('cloud') || lower.includes('mist')) {
    return <Cloud className="h-4 w-4 text-sky-200" />;
  }
  return <Sun className="h-4 w-4 text-amber-400" />;
}

export const TopBar: React.FC<TopBarProps> = ({
  searchQuery,
  onSearchChange,
  userAvatarUrl,
  accountProfile,
  onUpdateAccountProfile,
  hasCustomBackground = false,
  backgroundDim = 0,
  onSetBackground,
  onSetBackgroundDim,
  sectorTelemetry,
  onUpdateSectorTelemetry,
  activeModelDescriptor,
  installedModelsCount,
  activeMcpCount,
  onNavigate,
  onNewChat,
}) => {
  const [showAlerts, setShowAlerts] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showSectorMenu, setShowSectorMenu] = useState(false);
  const [editingIdentity, setEditingIdentity] = useState(false);
  const [draftName, setDraftName] = useState(accountProfile.displayName);
  const [draftHandle, setDraftHandle] = useState(accountProfile.handle);
  const [draftRole, setDraftRole] = useState(accountProfile.role);
  const [draftSector, setDraftSector] = useState(accountProfile.sector);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Sector & Live Weather Telemetry State
  const [geoSearchQuery, setGeoSearchQuery] = useState('');
  const [geoResults, setGeoResults] = useState<GeocodeCandidate[]>([]);
  const [draftLat, setDraftLat] = useState(String(sectorTelemetry.lat));
  const [draftLon, setDraftLon] = useState(String(sectorTelemetry.lon));
  const [draftSectorLabel, setDraftSectorLabel] = useState(sectorTelemetry.sectorName);
  const [telemetryBusy, setTelemetryBusy] = useState(false);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);

  const accountRef = useRef<HTMLDivElement | null>(null);
  const sectorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bgInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setDraftName(accountProfile.displayName);
    setDraftHandle(accountProfile.handle);
    setDraftRole(accountProfile.role);
    setDraftSector(accountProfile.sector);
  }, [
    accountProfile.displayName,
    accountProfile.handle,
    accountProfile.role,
    accountProfile.sector,
  ]);

  useEffect(() => {
    setDraftLat(String(sectorTelemetry.lat));
    setDraftLon(String(sectorTelemetry.lon));
    setDraftSectorLabel(sectorTelemetry.sectorName);
  }, [sectorTelemetry.lat, sectorTelemetry.lon, sectorTelemetry.sectorName]);

  useEffect(() => {
    if (!showAccountMenu && !showSectorMenu) return;
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (showAccountMenu && accountRef.current && !accountRef.current.contains(target)) {
        setShowAccountMenu(false);
      }
      if (showSectorMenu && sectorRef.current && !sectorRef.current.contains(target)) {
        setShowSectorMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showAccountMenu, showSectorMenu]);

  const handleSaveIdentity = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = draftName.trim();
    if (!cleanName) return;
    const rawHandle = draftHandle.trim();
    const cleanHandle = rawHandle
      ? rawHandle.startsWith('@')
        ? rawHandle
        : `@${rawHandle}`
      : accountProfile.handle;
    onUpdateAccountProfile({
      ...accountProfile,
      displayName: cleanName,
      handle: cleanHandle,
      role: draftRole.trim() || accountProfile.role,
      sector: draftSector.trim() || accountProfile.sector,
    });
    setEditingIdentity(false);
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadError(null);
    if (!file.type.startsWith('image/')) {
      setUploadError('Please select an image file (PNG, JPG, WebP).');
      return;
    }
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      onUpdateAccountProfile({
        ...accountProfile,
        customAvatarUrl: dataUrl,
      });
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Failed to load profile photo.');
    }
  };

  const fetchLiveWeatherForCoords = async (
    lat: number,
    lon: number,
    sectorNameOverride?: string,
    resolveName = false,
  ) => {
    setTelemetryBusy(true);
    setTelemetryError(null);
    try {
      const data = await desktopWeatherTelemetry(lat, lon, resolveName);
      const nextName =
        sectorNameOverride ||
        data.resolvedPlace ||
        sectorTelemetry.sectorName ||
        'Custom Sector';

      onUpdateSectorTelemetry({
        ...sectorTelemetry,
        sectorName: nextName,
        lat: typeof data.lat === 'number' ? data.lat : lat,
        lon: typeof data.lon === 'number' ? data.lon : lon,
        temperatureC: typeof data.temperatureC === 'number' ? data.temperatureC : 21,
        weatherLabel: describeWeatherCode(Number(data.weatherCode ?? 0)),
        windKmh: data.windKmh,
        isLiveSynced: true,
        updatedAt: data.updatedAt,
      });
      setGeoResults([]);
    } catch (err: unknown) {
      setTelemetryError(err instanceof Error ? err.message : 'Telemetry update failed.');
    } finally {
      setTelemetryBusy(false);
    }
  };

  const handleUseRealGps = () => {
    if (!navigator.geolocation) {
      setTelemetryError('Geolocation is not supported in this browser.');
      return;
    }
    setTelemetryBusy(true);
    setTelemetryError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void fetchLiveWeatherForCoords(pos.coords.latitude, pos.coords.longitude, undefined, true);
      },
      (err) => {
        setTelemetryBusy(false);
        setTelemetryError(
          err.code === err.PERMISSION_DENIED
            ? 'Location permission denied. Search a city or enter coordinates below.'
            : 'Unable to acquire device GPS coordinates.',
        );
      },
      { timeout: 8000, maximumAge: 60000 },
    );
  };

  const handleSearchCity = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = geoSearchQuery.trim();
    if (q.length < 2) {
      setTelemetryError('Enter at least 2 characters to search a city.');
      return;
    }
    setTelemetryBusy(true);
    setTelemetryError(null);
    try {
      const data = await desktopGeocodeSector(q);
      const list = data.results || [];
      setGeoResults(list);
      if (list.length === 0) {
        setTelemetryError(`No locations matched "${q}".`);
      }
    } catch (err: unknown) {
      setTelemetryError(err instanceof Error ? err.message : 'Location search failed.');
    } finally {
      setTelemetryBusy(false);
    }
  };

  const handleApplyManualCoords = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseCoordinatePair(draftLat, draftLon);
    if (!parsed.valid || parsed.lat === undefined || parsed.lon === undefined) {
      setTelemetryError(parsed.error || 'Invalid coordinates.');
      return;
    }
    const label = draftSectorLabel.trim() || 'Custom Sector';
    void fetchLiveWeatherForCoords(parsed.lat, parsed.lon, label, false);
  };

  const formattedCoords = formatCoordinates(sectorTelemetry.lat, sectorTelemetry.lon);

  return (
    <header
      data-window-drag
      className="nexus-topbar relative z-30 flex h-[56px] shrink-0 items-center justify-between gap-4 border-b border-[#162d54]/70 px-4"
    >
      {/* Left Brand Lockup */}
      <button
        type="button"
        onClick={() => {
          onNavigate('chat');
          onNewChat();
        }}
        className="flex shrink-0 flex-col items-start text-left focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        <div className="flex items-start gap-1">
          <span className="font-display text-[20px] font-bold tracking-[0.14em] text-white">
            NEXUS
          </span>
          <span className="mt-0.5 text-[9px] font-semibold tracking-wider text-sky-400">
            AI
          </span>
        </div>
        <span className="-mt-1 text-[8px] font-medium tracking-[0.26em] text-slate-400">
          THINK FURTHER
        </span>
      </button>

      {/* Center Search Bar */}
      <div className="hidden max-w-[490px] flex-1 md:block">
        <div className="flex items-center gap-2 rounded-lg border border-[#172b4d] bg-[#071022]/80 px-3 py-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)] focus-within:border-sky-400/70 focus-within:shadow-[0_0_14px_rgba(14,165,233,0.18)]">
          <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search anything..."
            aria-label="Search conversations and topics"
            className="w-full min-w-0 bg-transparent text-[12px] text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
              className="rounded p-0.5 text-slate-400 hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Right Telemetry & Single-Operator Account Strip */}
      <div className="flex shrink-0 items-center gap-4">
        {/* Interactive Sector, Coordinates & Live Ambient Weather */}
        <div ref={sectorRef} className="relative hidden items-center gap-4 sm:flex">
          <button
            type="button"
            onClick={() => {
              setShowSectorMenu((v) => !v);
              setShowAlerts(false);
              setShowAccountMenu(false);
            }}
            data-testid="sector-telemetry-button"
            aria-label={`Configure sector and coordinates (${sectorTelemetry.sectorName})`}
            aria-expanded={showSectorMenu}
            className="group flex items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-[#0d1c36]/75 focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-full border border-sky-400/40 bg-sky-500/10 text-sky-400 shadow-[0_0_12px_rgba(14,165,233,0.28)] transition-transform group-hover:scale-105">
              <Globe2 className="h-4 w-4" />
            </div>
            <div className="leading-tight">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
                <span data-testid="sector-name-label">{sectorTelemetry.sectorName}</span>
                {sectorTelemetry.isLiveSynced && (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
                  />
                )}
              </div>
              <div
                data-testid="sector-coords-label"
                className="font-mono-tabular text-[9.5px] text-slate-400"
              >
                {formattedCoords.latText} &nbsp;{formattedCoords.lonText}
              </div>
            </div>
          </button>

          <span className="h-6 w-px bg-[#152847]" />

          <button
            type="button"
            onClick={() => {
              setShowSectorMenu((v) => !v);
              setShowAlerts(false);
              setShowAccountMenu(false);
            }}
            data-testid="weather-telemetry-button"
            aria-label={`Weather telemetry: ${sectorTelemetry.temperatureC} degrees Celsius (${sectorTelemetry.weatherLabel})`}
            className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-[#0d1c36]/75 focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            {renderWeatherIcon(sectorTelemetry.weatherLabel)}
            <span
              data-testid="sector-temp-label"
              className="font-mono-tabular text-[12px] font-medium text-slate-200"
            >
              {sectorTelemetry.temperatureC}°C
            </span>
          </button>

          {showSectorMenu && (
            <div
              data-testid="sector-telemetry-popover"
              data-no-drag
              className="animate-nexus-msg-in absolute right-0 top-11 z-50 w-80 rounded-xl border border-[#22477d]/90 bg-[#050d1e]/[0.98] p-4 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
            >
              <div className="flex items-center justify-between border-b border-[#163059] pb-2.5">
                <div>
                  <div className="text-[10px] font-semibold tracking-[0.16em] text-sky-400">
                    SECTOR &amp; LIVE GEO TELEMETRY
                  </div>
                  <div className="mt-0.5 text-[12.5px] font-semibold text-white">
                    {sectorTelemetry.sectorName} · {sectorTelemetry.temperatureC}°C ({sectorTelemetry.weatherLabel})
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSectorMenu(false)}
                  aria-label="Close sector telemetry"
                  className="rounded p-1 text-slate-400 hover:bg-[#0e1e38] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Current Weather & Quick GPS / Refresh */}
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-[#162d52] bg-[#081428]/90 px-2.5 py-2 text-[11px]">
                <div className="flex items-center gap-2 text-slate-200">
                  <Wind className="h-3.5 w-3.5 text-sky-400" />
                  <span className="font-mono-tabular">
                    {formattedCoords.latText}, {formattedCoords.lonText}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={telemetryBusy}
                  onClick={() =>
                    void fetchLiveWeatherForCoords(
                      sectorTelemetry.lat,
                      sectorTelemetry.lon,
                      sectorTelemetry.sectorName,
                      false,
                    )
                  }
                  aria-label="Refresh live weather"
                  className="inline-flex items-center gap-1 rounded border border-[#1d3c6e] bg-[#0a1933] px-2 py-1 text-[10.5px] font-medium text-sky-300 hover:border-sky-400 hover:text-white disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${telemetryBusy ? 'animate-spin' : ''}`} />
                  <span>Sync Live</span>
                </button>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  disabled={telemetryBusy}
                  onClick={handleUseRealGps}
                  data-testid="use-gps-button"
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-sky-400/50 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                >
                  <LocateFixed className="h-3.5 w-3.5 text-sky-300" />
                  <span>Detect My Real Location</span>
                </button>
                <button
                  type="button"
                  disabled={telemetryBusy}
                  onClick={() => {
                    setTelemetryError(null);
                    setGeoResults([]);
                    onUpdateSectorTelemetry({
                      ...DEFAULT_SECTOR_TELEMETRY,
                      syncToChat: sectorTelemetry.syncToChat,
                    });
                  }}
                  title="Reset to Sol Sector defaults"
                  aria-label="Reset to Sol Sector"
                  className="inline-flex items-center gap-1 rounded-lg border border-[#1b3863] bg-[#081326] px-2.5 py-1.5 text-[11px] text-slate-300 hover:border-sky-400 hover:text-white"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Sol</span>
                </button>
              </div>

              {/* Search City */}
              <form onSubmit={(e) => void handleSearchCity(e)} className="mt-2.5 flex gap-1.5">
                <input
                  type="text"
                  value={geoSearchQuery}
                  onChange={(e) => setGeoSearchQuery(e.target.value)}
                  placeholder="Search real city (e.g. Bucharest, Tokyo)..."
                  aria-label="Search real city"
                  className="min-w-0 flex-1 rounded-lg border border-[#1b3863] bg-[#040a16] px-2.5 py-1.5 text-[11.5px] text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={telemetryBusy}
                  className="rounded-lg bg-[#0b5ed7] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1974f5] disabled:opacity-50"
                >
                  Find
                </button>
              </form>

              {geoResults.length > 0 && (
                <div className="studio-scroll mt-2 max-h-32 space-y-1 overflow-y-auto rounded-lg border border-[#163059] bg-[#040b18] p-1.5">
                  {geoResults.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() =>
                        void fetchLiveWeatherForCoords(cand.lat, cand.lon, cand.name, false)
                      }
                      className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left text-[11px] text-slate-200 hover:bg-sky-500/20 hover:text-white"
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <MapPin className="h-3 w-3 shrink-0 text-sky-400" />
                        <span className="truncate">{cand.label}</span>
                      </span>
                      <span className="shrink-0 font-mono-tabular text-[9.5px] text-slate-400">
                        {cand.lat.toFixed(2)}, {cand.lon.toFixed(2)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Custom Coordinates Form */}
              <form
                onSubmit={handleApplyManualCoords}
                className="mt-2.5 space-y-1.5 rounded-lg border border-[#162d52] bg-[#081326]/75 p-2.5"
              >
                <div className="text-[9.5px] font-semibold tracking-wider text-slate-400">
                  CUSTOM COORDINATES &amp; LABEL
                </div>
                <input
                  type="text"
                  value={draftSectorLabel}
                  onChange={(e) => setDraftSectorLabel(e.target.value)}
                  placeholder="Sector Label"
                  aria-label="Sector label"
                  className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 text-[11px] text-white focus:border-sky-400 focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <input
                    type="text"
                    value={draftLat}
                    onChange={(e) => setDraftLat(e.target.value)}
                    placeholder="Lat (-90..90)"
                    aria-label="Latitude"
                    className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 font-mono-tabular text-[11px] text-white focus:border-sky-400 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={draftLon}
                    onChange={(e) => setDraftLon(e.target.value)}
                    placeholder="Lon (-180..180)"
                    aria-label="Longitude"
                    className="rounded border border-[#1b3863] bg-[#040a16] px-2 py-1 font-mono-tabular text-[11px] text-white focus:border-sky-400 focus:outline-none"
                  />
                </div>
                <div className="flex items-center justify-between pt-0.5">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[10.5px] text-slate-300">
                    <input
                      type="checkbox"
                      checked={sectorTelemetry.syncToChat}
                      onChange={(e) =>
                        onUpdateSectorTelemetry({
                          ...sectorTelemetry,
                          syncToChat: e.target.checked,
                        })
                      }
                      className="accent-sky-400"
                    />
                    <span>Sync to AI Context</span>
                  </label>
                  <button
                    type="submit"
                    disabled={telemetryBusy}
                    data-testid="apply-coords-button"
                    className="rounded bg-[#0b5ed7] px-2.5 py-1 text-[10.5px] font-semibold text-white hover:bg-[#1974f5] disabled:opacity-50"
                  >
                    Apply Coords
                  </button>
                </div>
              </form>

              {telemetryError && (
                <div className="mt-2 text-[11px] text-rose-300">{telemetryError}</div>
              )}
            </div>
          )}
        </div>

        <span className="hidden h-6 w-px bg-[#152847] sm:block" />

        {/* Notification Bell */}
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              setShowAlerts((v) => !v);
              setShowAccountMenu(false);
              setShowSectorMenu(false);
            }}
            aria-label="Notifications"
            aria-expanded={showAlerts}
            className="flex h-8 w-8 items-center justify-center rounded-full text-slate-300 transition-colors hover:bg-[#0d1c36] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            <Bell className="h-4 w-4" />
          </button>

          {showAlerts && (
            <div data-no-drag className="absolute right-0 top-10 w-64 rounded-xl border border-[#1a345c] bg-[#070f21]/95 p-3 shadow-2xl backdrop-blur-lg">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold tracking-wider text-slate-200">
                  SYSTEM NOTICES
                </span>
                <button
                  type="button"
                  onClick={() => setShowAlerts(false)}
                  aria-label="Close notifications"
                  className="text-slate-400 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="space-y-2 text-[11px] text-slate-300">
                <div className="rounded-lg border border-[#142747] bg-[#0b162c] p-2">
                  NEXUS AI v2.4.7 connected to {activeModelDescriptor.name}.
                </div>
                <div className="rounded-lg border border-[#142747] bg-[#0b162c] p-2">
                  {activeMcpCount} MCP server{activeMcpCount === 1 ? '' : 's'} active in pipeline.
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Circular User Account Avatar (Single Editable Operator + Custom Photo Upload) */}
        <div ref={accountRef} className="relative">
          <button
            type="button"
            onClick={() => {
              setShowAccountMenu((v) => !v);
              setShowAlerts(false);
              setShowSectorMenu(false);
            }}
            aria-label="Open operator account menu"
            aria-expanded={showAccountMenu}
            data-testid="account-avatar-button"
            className="relative h-9 w-9 shrink-0 overflow-hidden rounded-full border border-sky-400/75 bg-[#0b1933] shadow-[0_0_14px_rgba(14,165,233,0.38)] transition-transform hover:scale-105 focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            {userAvatarUrl ? (
              <img
                src={userAvatarUrl}
                alt={accountProfile.displayName}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="flex h-full w-full items-center justify-center bg-gradient-to-br from-sky-500/30 to-fuchsia-600/30 text-[12px] font-semibold text-sky-200">
                NX
              </span>
            )}
          </button>

          {showAccountMenu && (
            <div
              data-testid="account-popover"
              data-no-drag
              className="animate-nexus-msg-in absolute right-0 top-11 z-50 w-80 rounded-xl border border-[#22477d]/90 bg-[#050d1e]/[0.98] p-4 shadow-[0_18px_42px_rgba(0,0,0,0.75)] backdrop-blur-xl"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleAvatarUpload(e)}
                aria-label="Upload profile photo"
                data-testid="account-photo-input"
                className="sr-only"
              />

              <div className="flex items-start justify-between gap-2 border-b border-[#163059] pb-3">
                <div className="flex min-w-0 items-center gap-3">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    title="Change profile photo"
                    aria-label="Change profile photo"
                    className="group relative h-12 w-12 shrink-0 overflow-hidden rounded-full border border-sky-400/75 bg-[#0b1933] focus-visible:outline-2 focus-visible:outline-sky-400"
                  >
                    {userAvatarUrl ? (
                      <img
                        src={userAvatarUrl}
                        alt={accountProfile.displayName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <span className="flex h-full w-full items-center justify-center text-[12px] font-semibold text-sky-200">
                        NX
                      </span>
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-[#030917]/65 opacity-0 transition-opacity group-hover:opacity-100">
                      <Camera className="h-4 w-4 text-sky-300" />
                    </span>
                  </button>

                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        data-testid="account-display-name"
                        className="truncate text-[13.5px] font-semibold text-white"
                      >
                        {accountProfile.displayName}
                      </span>
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    </div>
                    <div className="truncate text-[11px] text-slate-300">
                      {accountProfile.role} · {accountProfile.handle}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 rounded bg-sky-500/20 px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider text-sky-300">
                        <Sparkles className="h-2.5 w-2.5" />
                        <span>{accountProfile.tier}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowAccountMenu(false)}
                  aria-label="Close account menu"
                  className="rounded p-1 text-slate-400 hover:bg-[#0e1e38] hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Profile Photo Controls */}
              <div className="mt-2.5 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  data-testid="upload-avatar-button"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#1d3c6e] bg-[#09172e] px-2.5 py-1.5 text-[11px] font-medium text-sky-200 transition-colors hover:border-sky-400 hover:text-white"
                >
                  <Camera className="h-3.5 w-3.5 text-sky-400" />
                  <span>Upload Profile Photo</span>
                </button>

                {accountProfile.customAvatarUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateAccountProfile({
                        ...accountProfile,
                        customAvatarUrl: null,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] text-slate-300 hover:bg-[#0d1d38] hover:text-white"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>Default</span>
                  </button>
                )}
              </div>

              {/* App background: subtle row, local only */}
              {onSetBackground && (
                <div className="mt-2 flex items-center gap-2 text-[11px]" data-testid="background-controls">
                  <input
                    ref={bgInputRef}
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    aria-label="Choose background image"
                    data-testid="background-input"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setUploadError(null);
                      if (!file.type.startsWith('image/')) {
                        setUploadError('Please select an image file (PNG, JPG, WebP).');
                        return;
                      }
                      void resizeBackgroundFileToDataUrl(file)
                        .then((url) => onSetBackground(url))
                        .catch((err: unknown) =>
                          setUploadError(err instanceof Error ? err.message : 'Could not use this image.'),
                        );
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => bgInputRef.current?.click()}
                    data-testid="change-background-button"
                    title="Use your own image as the app background"
                    className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-slate-300 transition-colors hover:bg-[#0d1d38] hover:text-white"
                  >
                    <ImageIcon className="h-3.5 w-3.5 text-sky-400" />
                    <span>Background</span>
                  </button>
                  {hasCustomBackground && (
                    <button
                      type="button"
                      onClick={() => void onSetBackground(null)}
                      title="Restore the default background"
                      className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[10.5px] text-slate-400 hover:bg-[#0d1d38] hover:text-white"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Default</span>
                    </button>
                  )}
                  {onSetBackgroundDim && (
                    <label className="ml-auto flex items-center gap-1.5 text-[10px] text-slate-400" title="Darken the background so text stays readable">
                      <span>Dim</span>
                      <input
                        type="range"
                        min={0}
                        max={80}
                        step={5}
                        value={backgroundDim}
                        onChange={(e) => onSetBackgroundDim(Number(e.target.value))}
                        aria-label="Background dim"
                        className="h-1 w-16 accent-sky-400"
                      />
                    </label>
                  )}
                </div>
              )}

              {uploadError && (
                <div className="mt-1.5 text-[11px] text-rose-300">{uploadError}</div>
              )}

              {/* Operator Session & Local Vault Stats */}
              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg border border-[#162d52] bg-[#09152a]/80 p-2">
                  <div className="text-[9.5px] tracking-wider text-slate-400">ACTIVE ENGINE</div>
                  <div className="mt-0.5 truncate font-semibold text-sky-300">
                    {activeModelDescriptor.name}
                  </div>
                </div>
                <div className="rounded-lg border border-[#162d52] bg-[#09152a]/80 p-2">
                  <div className="text-[9.5px] tracking-wider text-slate-400">LOCAL VAULT</div>
                  <div className="mt-0.5 font-mono-tabular font-semibold text-slate-100">
                    {installedModelsCount} model{installedModelsCount === 1 ? '' : 's'} · {activeMcpCount} MCP
                  </div>
                </div>
              </div>

              {/* Single Editable Operator Identity */}
              {editingIdentity ? (
                <form
                  onSubmit={handleSaveIdentity}
                  className="mt-3 space-y-2 rounded-lg border border-[#1a3763] bg-[#081326] p-2.5"
                >
                  <input
                    type="text"
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    placeholder="Operator Name"
                    aria-label="Operator display name"
                    className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2.5 py-1.5 text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      type="text"
                      value={draftHandle}
                      onChange={(e) => setDraftHandle(e.target.value)}
                      placeholder="@handle"
                      aria-label="Operator handle"
                      className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2.5 py-1.5 text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={draftRole}
                      onChange={(e) => setDraftRole(e.target.value)}
                      placeholder="Role"
                      aria-label="Operator role"
                      className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2.5 py-1.5 text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
                    />
                  </div>
                  <input
                    type="text"
                    value={draftSector}
                    onChange={(e) => setDraftSector(e.target.value)}
                    placeholder="Sector / Node"
                    aria-label="Operator sector"
                    className="w-full rounded border border-[#1b3863] bg-[#040a16] px-2.5 py-1.5 text-[11.5px] text-white focus:border-sky-400 focus:outline-none"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditingIdentity(false)}
                      className="rounded px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="rounded bg-[#0b5ed7] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1974f5]"
                    >
                      Save Identity
                    </button>
                  </div>
                </form>
              ) : (
                <div className="mt-3 flex items-center justify-between rounded-lg border border-[#162d52] bg-[#081326]/80 px-2.5 py-2 text-[11px]">
                  <div className="min-w-0">
                    <div className="text-[9.5px] tracking-wider text-slate-400">OPERATOR NODE</div>
                    <div className="truncate font-medium text-slate-200">
                      {accountProfile.sector}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingIdentity(true)}
                    data-testid="edit-operator-button"
                    className="inline-flex shrink-0 items-center gap-1 rounded border border-[#1e4074] bg-[#0a1a36] px-2 py-1 text-[10.5px] font-medium text-sky-300 hover:border-sky-400 hover:text-white"
                  >
                    <Pencil className="h-3 w-3" />
                    <span>Edit</span>
                  </button>
                </div>
              )}

              {/* Account Session Actions */}
              <div className="mt-3 flex items-center justify-between gap-2 border-t border-[#163059] pt-3">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateAccountProfile({
                      ...accountProfile,
                      sessionStatus:
                        accountProfile.sessionStatus === 'active' ? 'locked' : 'active',
                    })
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition-colors ${
                    accountProfile.sessionStatus === 'active'
                      ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                      : 'border-amber-500/50 bg-amber-500/20 text-amber-200'
                  }`}
                >
                  {accountProfile.sessionStatus === 'active' ? (
                    <>
                      <Unlock className="h-3.5 w-3.5" />
                      <span>Session Active</span>
                    </>
                  ) : (
                    <>
                      <Lock className="h-3.5 w-3.5" />
                      <span>Session Locked</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    onNavigate('models');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#1d3c6e] bg-[#0a1933] px-2.5 py-1.5 text-[11px] font-medium text-sky-300 hover:border-sky-400 hover:text-white"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Local Models</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
