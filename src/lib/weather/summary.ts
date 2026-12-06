/**
 * Weather: from the saved snapshot to what the board shows. Pure functions,
 * no fetching (the server side is fetch.ts), so it can be tested.
 *
 *   * Snapshot shape: what the cron job saves in weather_snapshots, trimmed
 *     from Open-Meteo (forecast, KNMI HARMONIE model) and Buienradar (2-hour
 *     rain, 5-minute steps).
 *   * conditionOf(): WMO weather code → icon and words.
 *   * parseRainText(): Buienradar's "value|HH:MM" lines → [{ at, mmh }].
 *   * summarise(): now + snapshot → temperature, icon, high / low, the next
 *     hours, the 2-hour rain bars and one warning line (thunder, rain, snow,
 *     freezing rain or fog). Worked out on the device, so "in 15 minutes"
 *     stays right between the 10-minute refreshes.
 */
import { instantOf } from "@/lib/calendar/time";

// -----------------------------------------------------------------------------
// Step 1: what the server saves (all times are epoch seconds)
// -----------------------------------------------------------------------------

export interface ForecastHour {
  t: number;
  temp: number;
  code: number;
  /** mm in that hour */
  precip: number;
  /** cm in that hour */
  snow: number;
  /** metres; null when the model doesn't give it */
  vis: number | null;
  day: boolean;
}

export interface ForecastDay {
  /** local midnight */
  t: number;
  code: number;
  max: number;
  min: number;
  precip: number;
}

export interface Forecast {
  current: { t: number; temp: number; feels: number; code: number; day: boolean; wind: number } | null;
  hourly: ForecastHour[];
  daily: ForecastDay[];
}

export interface RainPoint {
  /** epoch seconds */
  at: number;
  mmh: number;
}

export interface WeatherSnapshot {
  fetched_at: string;
  forecast: Forecast | null;
  rain: RainPoint[] | null;
}

// -----------------------------------------------------------------------------
// Step 2: weather codes (WMO, as Open-Meteo uses them) → icon and words
// -----------------------------------------------------------------------------

export type Kind = "clear" | "cloudy" | "fog" | "drizzle" | "rain" | "freezing" | "snow" | "thunder";

export interface Condition {
  icon: string;
  label: string;
  kind: Kind;
}

export function conditionOf(code: number, day = true): Condition {
  if (code === 0) return { icon: day ? "☀️" : "🌙", label: "Clear", kind: "clear" };
  if (code === 1) return { icon: day ? "🌤️" : "🌙", label: "Mostly clear", kind: "clear" };
  if (code === 2) return { icon: day ? "⛅" : "☁️", label: "Partly cloudy", kind: "cloudy" };
  if (code === 3) return { icon: "☁️", label: "Cloudy", kind: "cloudy" };
  if (code === 45) return { icon: "🌫️", label: "Fog", kind: "fog" };
  if (code === 48) return { icon: "🌫️", label: "Freezing fog", kind: "fog" };
  if (code >= 51 && code <= 55) return { icon: "🌦️", label: "Drizzle", kind: "drizzle" };
  if (code === 56 || code === 57) return { icon: "🧊", label: "Freezing drizzle", kind: "freezing" };
  if (code >= 61 && code <= 65) return { icon: "🌧️", label: code === 65 ? "Heavy rain" : "Rain", kind: "rain" };
  if (code === 66 || code === 67) return { icon: "🧊", label: "Freezing rain", kind: "freezing" };
  if (code >= 71 && code <= 77) return { icon: "❄️", label: "Snow", kind: "snow" };
  if (code >= 80 && code <= 82) return { icon: "🌦️", label: "Showers", kind: "rain" };
  if (code === 85 || code === 86) return { icon: "🌨️", label: "Snow showers", kind: "snow" };
  if (code >= 95) return { icon: "⛈️", label: code === 95 ? "Thunderstorm" : "Thunderstorm with hail", kind: "thunder" };
  return { icon: "☁️", label: "Cloudy", kind: "cloudy" };
}

// -----------------------------------------------------------------------------
// Step 3: Buienradar's 2-hour rain text
// -----------------------------------------------------------------------------

/** Below this (mm/h) counts as dry: radar noise, not rain you'd notice. */
export const WET_MMH = 0.1;

/** Buienradar's 0-255 value → mm/h (their formula; 0 is dry). */
export function mmhOf(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(10 ** ((value - 109) / 32) * 100) / 100;
}

/**
 * "077|14:05" lines (local time, sometimes "77" or "77.0") → points. The
 * times carry no date: the first one is put on the day that makes it closest
 * to `now`, and later ones roll past midnight.
 */
export function parseRainText(text: string, now: Date, timeZone: string, today: string): RainPoint[] {
  const points: RainPoint[] = [];
  let dayOffset = 0;
  let prevMinutes = -1;
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+(?:[.,]\d+)?)\|(\d{1,2}):(\d{2})$/);
    if (!m) continue;
    const minutes = Number(m[2]) * 60 + Number(m[3]);
    const hm = `${m[2].padStart(2, "0")}:${m[3]}`;
    if (prevMinutes < 0) {
      // Step 3a: the first line goes on whichever day puts it nearest to now
      //          (23:55 fetched at 00:02 is yesterday; 00:05 at 23:58 is tomorrow).
      const gap = instantOf(today, hm, timeZone).getTime() - now.getTime();
      if (gap > 12 * 3600_000) dayOffset = -1;
      else if (gap < -12 * 3600_000) dayOffset = 1;
    } else if (minutes < prevMinutes) {
      dayOffset += 1; // Step 3b: rolled past midnight
    }
    prevMinutes = minutes;
    const at = Math.round(instantOf(shiftDate(today, dayOffset), hm, timeZone).getTime() / 1000);
    points.push({ at, mmh: mmhOf(Number(m[1].replace(",", "."))) });
  }
  return points;
}

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// -----------------------------------------------------------------------------
// Step 4: the summary the board shows
// -----------------------------------------------------------------------------

export type WarningKind = "thunder" | "rain" | "snow" | "freezing" | "fog";

export interface WeatherWarning {
  kind: WarningKind;
  icon: string;
  text: string;
}

export interface WeatherSummary {
  temp: number;
  feels: number | null;
  condition: Condition;
  high: number | null;
  low: number | null;
  /** The next few hours, starting with the next full hour. */
  hours: Array<{ t: number; temp: number; condition: Condition; precip: number }>;
  /** 5-minute rain for the next 2 hours (Buienradar), when it's fresh. */
  rainBars: RainPoint[];
  /** One line for the clock and the tile; null when nothing to warn about. */
  warning: WeatherWarning | null;
  /** For the tile when there's no warning: "Dry for the next 2 hours". */
  outlook: string;
}

/** Older than this, the snapshot isn't shown at all. */
const SNAPSHOT_MAX_AGE_S = 6 * 3600;
/** Buienradar's 2 hours are only trusted while this fresh. */
const RAIN_MAX_AGE_S = 30 * 60;

const timeFmtCache = new Map<string, Intl.DateTimeFormat>();
function hhmm(t: number, timeZone: string): string {
  let fmt = timeFmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
    timeFmtCache.set(timeZone, fmt);
  }
  return fmt.format(new Date(t * 1000));
}

function intensityOf(mmh: number): string {
  if (mmh < 1) return "light";
  if (mmh < 4) return "moderate";
  return "heavy";
}

/** Which kind of wet it'll be at time t, from the forecast hour it falls in. */
function wetKindAt(hourly: ForecastHour[], t: number): "rain" | "snow" | "freezing" {
  const hour = [...hourly].reverse().find((h) => h.t <= t) ?? hourly[0];
  if (!hour) return "rain";
  const c = conditionOf(hour.code);
  if (c.kind === "snow" || hour.snow > 0) return "snow";
  if (c.kind === "freezing") return "freezing";
  return "rain";
}

const WET_WORDS: Record<"rain" | "snow" | "freezing", { icon: string; noun: string }> = {
  rain: { icon: "🌧️", noun: "Rain" },
  snow: { icon: "❄️", noun: "Snow" },
  freezing: { icon: "🧊", noun: "Freezing rain" },
};

export function summarise(snapshot: WeatherSnapshot | null, now: Date, timeZone: string): WeatherSummary | null {
  // Step 4a: nothing (or nothing recent) to show.
  const forecast = snapshot?.forecast;
  if (!snapshot || !forecast || forecast.hourly.length === 0) return null;
  const nowS = Math.floor(now.getTime() / 1000);
  const fetchedS = Math.floor(new Date(snapshot.fetched_at).getTime() / 1000);
  if (nowS - fetchedS > SNAPSHOT_MAX_AGE_S) return null;

  // Step 4b: now. The "current" block while it's recent, else the hour we're in.
  const hourly = forecast.hourly;
  const thisHour = [...hourly].reverse().find((h) => h.t <= nowS) ?? hourly[0];
  const cur = forecast.current && nowS - forecast.current.t < 45 * 60 ? forecast.current : null;
  const temp = cur ? cur.temp : thisHour.temp;
  const condition = conditionOf(cur ? cur.code : thisHour.code, cur ? cur.day : thisHour.day);

  // Step 4c: today's high / low (the daily row for today's local midnight).
  const today = [...forecast.daily].reverse().find((d) => d.t <= nowS) ?? null;

  // Step 4d: the next 6 full hours.
  const hours = hourly
    .filter((h) => h.t > nowS)
    .slice(0, 6)
    .map((h) => ({ t: h.t, temp: h.temp, condition: conditionOf(h.code, h.day), precip: h.precip }));

  // Step 4e: the 2-hour rain, when Buienradar's is fresh (else the forecast).
  const rainFresh = (snapshot.rain?.length ?? 0) > 0 && nowS - fetchedS <= RAIN_MAX_AGE_S;
  const rainBars = rainFresh ? (snapshot.rain ?? []).filter((p) => p.at + 300 > nowS) : [];

  // Step 4f: one warning, most important first.
  const warning =
    thunderWarning(hourly, nowS, timeZone) ??
    wetWarning(rainBars, hourly, nowS, timeZone, rainFresh) ??
    fogWarning(hourly, cur, nowS, timeZone);

  return {
    temp: Math.round(temp),
    feels: cur ? Math.round(cur.feels) : null,
    condition,
    high: today ? Math.round(today.max) : null,
    low: today ? Math.round(today.min) : null,
    hours,
    rainBars,
    warning,
    outlook: warning ? warning.text : "Dry for the next 2 hours",
  };
}

/** Thunder in the next 3 hours. */
function thunderWarning(hourly: ForecastHour[], nowS: number, timeZone: string): WeatherWarning | null {
  const hit = hourly.find((h) => h.t + 3600 > nowS && h.t <= nowS + 3 * 3600 && conditionOf(h.code).kind === "thunder");
  if (!hit) return null;
  return {
    kind: "thunder",
    icon: "⛈️",
    text: hit.t <= nowS ? "Thunderstorms now" : `Thunderstorms likely around ${hhmm(hit.t, timeZone)}`,
  };
}

/** Rain / snow / freezing rain in the next 2 hours. */
function wetWarning(
  bars: RainPoint[],
  hourly: ForecastHour[],
  nowS: number,
  timeZone: string,
  rainFresh: boolean,
): WeatherWarning | null {
  if (rainFresh) {
    // Step 4f-i: Buienradar's 5-minute steps: when it starts, how long, how hard.
    const startIdx = bars.findIndex((p) => p.mmh >= WET_MMH);
    if (startIdx < 0) return null;
    let endIdx = startIdx;
    while (endIdx + 1 < bars.length && bars[endIdx + 1].mmh >= WET_MMH) endIdx++;
    const start = bars[startIdx];
    const peak = Math.max(...bars.slice(startIdx, endIdx + 1).map((p) => p.mmh));
    const kind = wetKindAt(hourly, start.at);
    const { icon, noun } = WET_WORDS[kind];
    const strength = intensityOf(peak);
    const runsOut = endIdx === bars.length - 1;
    const minutes = Math.max(5, Math.round((start.at - nowS) / 300) * 5);
    if (start.at <= nowS + 150) {
      const until = runsOut ? "for the next while" : `until about ${hhmm(bars[endIdx].at + 300, timeZone)}`;
      return { kind, icon, text: `${noun} now (${strength}), ${until}` };
    }
    const lasting = runsOut ? "" : `, ~${(endIdx - startIdx + 1) * 5} min`;
    return { kind, icon, text: `${noun} in about ${minutes} minutes (${strength}${lasting})` };
  }

  // Step 4f-ii: no fresh radar: the forecast hours (coarser, so say "around").
  const hit = hourly.find((h) => h.t + 3600 > nowS && h.t <= nowS + 2 * 3600 && h.precip >= 0.2);
  if (!hit) return null;
  const kind = wetKindAt(hourly, hit.t);
  const { icon, noun } = WET_WORDS[kind];
  return {
    kind,
    icon,
    text: hit.t <= nowS ? `${noun} this hour` : `${noun} expected around ${hhmm(hit.t, timeZone)}`,
  };
}

/** Fog now or in the next 3 hours (fog code, or visibility under 1 km). */
function fogWarning(
  hourly: ForecastHour[],
  cur: Forecast["current"],
  nowS: number,
  timeZone: string,
): WeatherWarning | null {
  const foggy = (h: ForecastHour) => conditionOf(h.code).kind === "fog" || (h.vis !== null && h.vis < 1000);
  const hit = hourly.find((h) => h.t + 3600 > nowS && h.t <= nowS + 3 * 3600 && foggy(h));
  const curFog = cur ? conditionOf(cur.code).kind === "fog" : false;
  if (!hit && !curFog) return null;
  const h = hit ?? null;
  const freezing = (h && h.code === 48) || cur?.code === 48;
  const noun = freezing ? "Freezing fog" : "Fog";
  const vis = h?.vis !== null && h?.vis !== undefined && h.vis < 1000 ? ` (visibility ~${Math.max(50, Math.round(h.vis / 50) * 50)} m)` : "";
  const when = curFog || (h && h.t <= nowS) ? "" : ` around ${hhmm(h!.t, timeZone)}`;
  return { kind: "fog", icon: "🌫️", text: `${noun}${when}${vis}` };
}
