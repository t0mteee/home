import type { SolarForecast, SolarForecastHour } from '../shared/types.js';

export interface SolarForecastParams {
  lat: number;
  lon: number;
  locationLabel: string;
  kwp: number;
  tilt: number;
  azimuth: number; // Open-Meteo convention: 0 = South, -90 = East, 90 = West
}

interface CacheEntry {
  key: string;
  data: SolarForecast;
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const SYSTEM_PERFORMANCE_RATIO = 0.82; // Inverter + cable + temperature losses (~18%)

export async function fetchSolarForecast(
  params: SolarForecastParams,
  forceRefresh = false,
): Promise<SolarForecast> {
  const key = `${params.lat.toFixed(3)},${params.lon.toFixed(3)},${params.kwp},${params.tilt},${params.azimuth}`;
  if (!forceRefresh && cache && cache.key === key && Date.now() - cache.fetchedAt < CACHE_TTL_MS) {
    return cache.data;
  }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', params.lat.toFixed(4));
  url.searchParams.set('longitude', params.lon.toFixed(4));
  url.searchParams.set('hourly', 'global_tilted_irradiance,cloud_cover,temperature_2m');
  url.searchParams.set('current', 'cloud_cover,temperature_2m');
  url.searchParams.set('tilt', String(params.tilt));
  url.searchParams.set('azimuth', String(params.azimuth));
  url.searchParams.set('timezone', 'Europe/Stockholm');
  url.searchParams.set('forecast_days', '2');

  try {
    const res = await fetch(url.toString(), {
      headers: {
        'User-Agent': 'HomeEnergyPanel/1.0.0',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      current?: { cloud_cover?: number; temperature_2m?: number };
      hourly?: {
        time?: string[];
        global_tilted_irradiance?: Array<number | null>;
        cloud_cover?: Array<number | null>;
        temperature_2m?: Array<number | null>;
      };
    };

    const times = json.hourly?.time ?? [];
    const gti = json.hourly?.global_tilted_irradiance ?? [];
    const clouds = json.hourly?.cloud_cover ?? [];
    const temps = json.hourly?.temperature_2m ?? [];

    const hourly: SolarForecastHour[] = times.map((t, i) => {
      const irr = Math.max(0, Number(gti[i] ?? 0));
      const tempC = temps[i] != null ? Number(temps[i]) : null;
      // Mild cold-weather efficiency boost / hot-weather derating (-0.35%/°C relative to 25°C cell temp)
      const cellTemp = tempC != null ? tempC + (irr / 800) * 20 : 25;
      const tempFactor = Math.max(0.75, Math.min(1.08, 1 - 0.0035 * (cellTemp - 25)));
      // Irradiance in W/m² relative to STC (1000 W/m²) * installed kWp * system efficiency
      const rawKw = (irr / 1000) * params.kwp * SYSTEM_PERFORMANCE_RATIO * tempFactor;
      const estimatedKw = Number(Math.min(params.kwp, Math.max(0, rawKw)).toFixed(3));

      return {
        time: t,
        estimatedKw,
        cloudCover: Math.round(Number(clouds[i] ?? 0)),
        irradianceWm2: Math.round(irr),
        temperatureC: tempC,
      };
    });

    const todayKey = times[0]?.slice(0, 10) ?? '';
    const tomorrowKey = times.find((t) => !t.startsWith(todayKey))?.slice(0, 10) ?? '';

    const todayHours = hourly.filter((h) => h.time.startsWith(todayKey));
    const tomorrowHours = hourly.filter((h) => tomorrowKey && h.time.startsWith(tomorrowKey));

    const todayEstimatedKwh = Number(
      todayHours.reduce((sum, h) => sum + h.estimatedKw, 0).toFixed(2),
    );
    const tomorrowEstimatedKwh = Number(
      tomorrowHours.reduce((sum, h) => sum + h.estimatedKw, 0).toFixed(2),
    );

    let peakTodayKw = 0;
    let peakTodayTime: string | null = null;
    for (const h of todayHours) {
      if (h.estimatedKw > peakTodayKw) {
        peakTodayKw = h.estimatedKw;
        peakTodayTime = h.time;
      }
    }

    const result: SolarForecast = {
      configured: true,
      locationLabel: params.locationLabel,
      kwp: params.kwp,
      tilt: params.tilt,
      azimuth: params.azimuth,
      currentCloudCover:
        json.current?.cloud_cover != null ? Math.round(Number(json.current.cloud_cover)) : null,
      currentWeatherTemp:
        json.current?.temperature_2m != null ? Number(json.current.temperature_2m) : null,
      todayEstimatedKwh,
      tomorrowEstimatedKwh,
      peakTodayKw: Number(peakTodayKw.toFixed(2)),
      peakTodayTime,
      hourly,
      fetchedAt: new Date().toISOString(),
    };

    cache = { key, data: result, fetchedAt: Date.now() };
    return result;
  } catch (err) {
    return {
      configured: true,
      locationLabel: params.locationLabel,
      kwp: params.kwp,
      tilt: params.tilt,
      azimuth: params.azimuth,
      currentCloudCover: null,
      currentWeatherTemp: null,
      todayEstimatedKwh: 0,
      tomorrowEstimatedKwh: 0,
      peakTodayKw: 0,
      peakTodayTime: null,
      hourly: [],
      fetchedAt: null,
      error: err instanceof Error ? err.message : 'Kunde inte hämta solprognos',
    };
  }
}
