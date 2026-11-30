import type { IpcMain } from 'electron';
import { assertNonEmptyString } from '../security';

async function fetchJsonWithTimeout(url: string, timeoutMs = 6500): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'NEXUS-AI-Electron/2.4.7',
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      throw new Error(`Upstream HTTP ${resp.status}`);
    }
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Telemetry helpers for the top bar (sector search + current weather via Open-Meteo).
 * The Gemini cloud chat that used to live here was removed: NEXUS chat is local-only.
 */
export class ElectronChatController {
  async geocodeSector(query: string): Promise<{
    results: Array<{ id: string; name: string; label: string; lat: number; lon: number }>;
  }> {
    const clean = assertNonEmptyString(query, 'query', 200);
    if (clean.length < 2) {
      throw new Error('Enter at least 2 characters to search a sector or city.');
    }
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(clean)}&count=6&language=en&format=json`;
    const data = (await fetchJsonWithTimeout(geoUrl, 6000)) as {
      results?: Array<{
        id?: number;
        name?: string;
        country?: string;
        admin1?: string;
        latitude?: number;
        longitude?: number;
      }>;
    };
    const results = (data.results || [])
      .filter((r) => typeof r.name === 'string' && typeof r.latitude === 'number' && typeof r.longitude === 'number')
      .map((r) => ({
        id: String(r.id || `${r.latitude},${r.longitude}`),
        name: r.name as string,
        label: [r.name, r.admin1, r.country].filter(Boolean).join(', '),
        lat: Number((r.latitude as number).toFixed(4)),
        lon: Number((r.longitude as number).toFixed(4)),
      }));
    return { results };
  }

  async getWeatherTelemetry(lat: number, lon: number, resolveName = false) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      throw new Error('Valid lat and lon coordinates are required.');
    }
    const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m`;
    const weatherData = (await fetchJsonWithTimeout(weatherUrl, 6500)) as {
      current?: { temperature_2m?: number; weather_code?: number; wind_speed_10m?: number };
    };
    const tempRaw = weatherData.current?.temperature_2m;
    const code = Number(weatherData.current?.weather_code ?? 0);
    const wind = weatherData.current?.wind_speed_10m;

    let resolvedPlace: string | null = null;
    if (resolveName) {
      try {
        const revUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
        const revData = (await fetchJsonWithTimeout(revUrl, 4000)) as {
          city?: string;
          locality?: string;
          principalSubdivision?: string;
        };
        resolvedPlace = revData.city || revData.locality || revData.principalSubdivision || null;
      } catch {
        resolvedPlace = null;
      }
    }

    return {
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      temperatureC: typeof tempRaw === 'number' ? Math.round(tempRaw) : 21,
      weatherCode: code,
      windKmh: typeof wind === 'number' ? Math.round(wind) : 0,
      resolvedPlace,
      updatedAt: new Date().toISOString(),
    };
  }

}

export function registerChatIpc(ipcMain: IpcMain, controller: ElectronChatController): void {
  ipcMain.handle('telemetry:geocode', async (_ev, query: unknown) =>
    controller.geocodeSector(assertNonEmptyString(query, 'query', 200)),
  );
  ipcMain.handle('telemetry:weather', async (_ev, payload: unknown) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Invalid telemetry:weather payload.');
    }
    const { lat, lon, resolveName } = payload as {
      lat?: number;
      lon?: number;
      resolveName?: boolean;
    };
    return await controller.getWeatherTelemetry(Number(lat), Number(lon), Boolean(resolveName));
  });
}
