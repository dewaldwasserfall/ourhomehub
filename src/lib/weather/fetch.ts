/**
 * Weather, server side: fetch, trim and save each household's weather.
 *
 *   * Open-Meteo forecast (models=knmi_seamless: KNMI's HARMONIE model for the
 *     first 2.5 days, then ECMWF), in the household's time zone, as epoch
 *     seconds. Free for non-commercial use, CC BY 4.0: the board credits it.
 *   * Buienradar 2-hour rain for the exact spot (Netherlands / Belgium only),
 *     5-minute steps. Free for non-commercial use with a credit and a link.
 *   * Each part may fail on its own: the snapshot keeps whatever worked, and
 *     the board falls back to the forecast hours when the rain part is missing.
 *
 * Called by the cron job (refreshStaleWeather, every 5 minutes, refreshing
 * snapshots older than 10) and right after someone sets the location
 * (/api/weather/refresh).
 */
import { dateKey } from "@/lib/calendar/time";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseRainText, type Forecast, type RainPoint } from "@/lib/weather/summary";

const USER_AGENT = "HomeHub household app (ourhomehub.nl)";
const TIMEOUT_MS = 8_000;
/** Refresh when the saved weather is older than this. */
export const WEATHER_MAX_AGE_MIN = 10;

async function getText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  return res.text();
}

// -----------------------------------------------------------------------------
// Step 1: Open-Meteo forecast → the trimmed Forecast we save
// -----------------------------------------------------------------------------

interface OpenMeteoResponse {
  current?: Record<string, number>;
  hourly?: Record<string, Array<number | null>>;
  daily?: Record<string, Array<number | null>>;
}

function forecastUrl(lat: number, lon: number, timeZone: string, model: string | null): string {
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    timezone: timeZone,
    timeformat: "unixtime",
    forecast_days: "3",
    current: "temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m",
    hourly: "temperature_2m,weather_code,precipitation,snowfall,visibility,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum",
  });
  if (model) params.set("models", model);
  return `https://api.open-meteo.com/v1/forecast?${params}`;
}

/** Open-Meteo's column arrays → our rows (next 48 hours only). */
export function trimForecast(raw: OpenMeteoResponse, nowS: number): Forecast {
  const num = (v: number | null | undefined, fallback = 0) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  const c = raw.current;
  const h = raw.hourly ?? {};
  const d = raw.daily ?? {};
  const hourly = (h.time ?? [])
    .map((t, i) => ({
      t: num(t),
      temp: num(h.temperature_2m?.[i]),
      code: num(h.weather_code?.[i]),
      precip: num(h.precipitation?.[i]),
      snow: num(h.snowfall?.[i]),
      vis: typeof h.visibility?.[i] === "number" ? (h.visibility[i] as number) : null,
      day: num(h.is_day?.[i], 1) === 1,
    }))
    .filter((row) => row.t >= nowS - 3600 && row.t <= nowS + 48 * 3600);
  const daily = (d.time ?? []).map((t, i) => ({
    t: num(t),
    code: num(d.weather_code?.[i]),
    max: num(d.temperature_2m_max?.[i]),
    min: num(d.temperature_2m_min?.[i]),
    precip: num(d.precipitation_sum?.[i]),
  }));
  return {
    current:
      c && typeof c.time === "number"
        ? {
            t: c.time,
            temp: num(c.temperature_2m),
            feels: num(c.apparent_temperature, num(c.temperature_2m)),
            code: num(c.weather_code),
            day: num(c.is_day, 1) === 1,
            wind: num(c.wind_speed_10m),
          }
        : null,
    hourly,
    daily,
  };
}

async function fetchForecast(lat: number, lon: number, timeZone: string): Promise<Forecast> {
  const nowS = Math.floor(Date.now() / 1000);
  // Step 1a: KNMI first; if that model is unavailable, Open-Meteo's best match.
  try {
    return trimForecast(JSON.parse(await getText(forecastUrl(lat, lon, timeZone, "knmi_seamless"))), nowS);
  } catch {
    return trimForecast(JSON.parse(await getText(forecastUrl(lat, lon, timeZone, null))), nowS);
  }
}

// -----------------------------------------------------------------------------
// Step 2: Buienradar's 2-hour rain (only where their radar covers)
// -----------------------------------------------------------------------------

export function inBuienradarArea(lat: number, lon: number): boolean {
  return lat >= 49.5 && lat <= 54.5 && lon >= 1 && lon <= 9;
}

async function fetchRain(lat: number, lon: number, timeZone: string): Promise<RainPoint[]> {
  const now = new Date();
  const text = await getText(`https://gpsgadget.buienradar.nl/data/raintext?lat=${lat}&lon=${lon}`);
  return parseRainText(text, now, timeZone, dateKey(now, timeZone));
}

// -----------------------------------------------------------------------------
// Step 3: refresh one household (both parts, saved together)
// -----------------------------------------------------------------------------

export async function refreshWeather(householdId: string): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  const { data: h } = await admin
    .from("households")
    .select("timezone, weather_lat, weather_lon")
    .eq("id", householdId)
    .single<{ timezone: string; weather_lat: number | null; weather_lon: number | null }>();
  if (!h || h.weather_lat === null || h.weather_lon === null) return false;
  const lat = Number(h.weather_lat);
  const lon = Number(h.weather_lon);

  const [forecast, rain] = await Promise.allSettled([
    fetchForecast(lat, lon, h.timezone),
    inBuienradarArea(lat, lon) ? fetchRain(lat, lon, h.timezone) : Promise.resolve<RainPoint[]>([]),
  ]);
  const errors = [forecast, rain]
    .map((r, i) => (r.status === "rejected" ? `${i === 0 ? "forecast" : "rain"}: ${String(r.reason).slice(0, 200)}` : null))
    .filter(Boolean);

  // Step 3a: nothing worked: keep the old snapshot (it's still better than none).
  if (forecast.status === "rejected" && rain.status === "rejected") {
    await admin.from("weather_snapshots").update({ last_error: errors.join("; ") }).eq("household_id", householdId);
    return false;
  }

  const { error } = await admin.from("weather_snapshots").upsert({
    household_id: householdId,
    lat,
    lon,
    fetched_at: new Date().toISOString(),
    forecast: forecast.status === "fulfilled" ? forecast.value : null,
    rain: rain.status === "fulfilled" ? rain.value : null,
    last_error: errors.length ? errors.join("; ") : null,
  });
  if (error) throw error;
  return true;
}

// -----------------------------------------------------------------------------
// Step 4: the cron job: every household with a location whose weather is old
// -----------------------------------------------------------------------------

export async function refreshStaleWeather(maxAgeMinutes = WEATHER_MAX_AGE_MIN): Promise<number> {
  const admin = getSupabaseAdminClient();
  const [{ data: households }, { data: snapshots }] = await Promise.all([
    admin.from("households").select("id").not("weather_lat", "is", null),
    admin.from("weather_snapshots").select("household_id, fetched_at"),
  ]);
  const fresh = new Set(
    ((snapshots ?? []) as Array<{ household_id: string; fetched_at: string }>)
      // A minute's slack so a 5-minute cron doesn't skip a beat.
      .filter((s) => Date.now() - new Date(s.fetched_at).getTime() < (maxAgeMinutes - 1) * 60_000)
      .map((s) => s.household_id),
  );
  let refreshed = 0;
  for (const { id } of (households ?? []) as Array<{ id: string }>) {
    if (fresh.has(id)) continue;
    try {
      if (await refreshWeather(id)) refreshed++;
    } catch (err) {
      console.error("[weather] refresh failed", id, err);
    }
  }
  return refreshed;
}

// -----------------------------------------------------------------------------
// Step 5: place search for the settings screen (Open-Meteo geocoding)
// -----------------------------------------------------------------------------

export interface PlaceResult {
  name: string;
  /** "Noord-Brabant, Netherlands" */
  detail: string;
  lat: number;
  lon: number;
}

export async function searchPlaces(query: string): Promise<PlaceResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const params = new URLSearchParams({ name: q, count: "6", language: "en", format: "json" });
  const data = JSON.parse(await getText(`https://geocoding-api.open-meteo.com/v1/search?${params}`)) as {
    results?: Array<{ name: string; admin1?: string; country?: string; latitude: number; longitude: number }>;
  };
  return (data.results ?? []).map((r) => ({
    name: r.name,
    detail: [r.admin1, r.country].filter(Boolean).join(", "),
    lat: Math.round(r.latitude * 100) / 100,
    lon: Math.round(r.longitude * 100) / 100,
  }));
}
