/**
 * Unit tests for the weather summary (src/lib/weather/summary.ts) and the
 * Open-Meteo trimming (src/lib/weather/fetch.ts).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({}) }));

import { trimForecast } from "@/lib/weather/fetch";
import {
  conditionOf,
  mmhOf,
  parseRainText,
  summarise,
  type ForecastHour,
  type WeatherSnapshot,
} from "@/lib/weather/summary";

const TZ = "Europe/Amsterdam";
// Sunday 6 Dec 2026, 14:02 in Amsterdam (13:02 UTC).
const NOW = new Date("2026-12-06T13:02:00Z");
const nowS = NOW.getTime() / 1000;
const HOUR_14 = Date.parse("2026-12-06T13:00:00Z") / 1000;

/** 12 forecast hours from 14:00, all dry and cloudy unless changed. */
function hours(change: (h: ForecastHour, i: number) => Partial<ForecastHour> = () => ({})): ForecastHour[] {
  return Array.from({ length: 12 }, (_, i) => {
    const base: ForecastHour = { t: HOUR_14 + i * 3600, temp: 6 + i * 0.1, code: 3, precip: 0, snow: 0, vis: 20000, day: true };
    return { ...base, ...change(base, i) };
  });
}

function snapshot(over: Partial<WeatherSnapshot> & { hourly?: ForecastHour[] } = {}): WeatherSnapshot {
  return {
    fetched_at: new Date(NOW.getTime() - 3 * 60_000).toISOString(),
    forecast: {
      current: { t: nowS - 120, temp: 6.4, feels: 3.1, code: 3, day: true, wind: 14 },
      hourly: over.hourly ?? hours(),
      daily: [{ t: Date.parse("2026-12-05T23:00:00Z") / 1000, code: 61, max: 8.4, min: 2.6, precip: 3 }],
    },
    rain: over.rain ?? Array.from({ length: 25 }, (_, i) => ({ at: nowS - 120 + i * 300, mmh: 0 })),
    ...("fetched_at" in over ? { fetched_at: over.fetched_at! } : {}),
  };
}

describe("weather codes", () => {
  it("names the conditions the board warns about", () => {
    expect(conditionOf(0, false).icon).toBe("🌙");
    expect(conditionOf(45).kind).toBe("fog");
    expect(conditionOf(48).label).toBe("Freezing fog");
    expect(conditionOf(66).kind).toBe("freezing");
    expect(conditionOf(73).kind).toBe("snow");
    expect(conditionOf(86).label).toBe("Snow showers");
    expect(conditionOf(95).kind).toBe("thunder");
  });
});

describe("Buienradar rain text", () => {
  it("converts values to mm/h and dates the times, across midnight", () => {
    expect(mmhOf(0)).toBe(0);
    expect(mmhOf(109)).toBe(1);
    expect(mmhOf(77)).toBe(0.1);
    // Fetched at 23:52 local: 23:55 is today, 00:05 is tomorrow.
    const late = new Date("2026-12-06T22:52:00Z");
    const pts = parseRainText("000|23:55\n77|00:00\r\n109.0|00:05\njunk", late, TZ, "2026-12-06");
    expect(pts.map((p) => new Date(p.at * 1000).toISOString())).toEqual([
      "2026-12-06T22:55:00.000Z",
      "2026-12-06T23:00:00.000Z",
      "2026-12-06T23:05:00.000Z",
    ]);
    expect(pts.map((p) => p.mmh)).toEqual([0, 0.1, 1]);
    // Fetched at 00:02 local with a first line of 23:55 (yesterday).
    const early = new Date("2026-12-06T23:02:00Z");
    expect(new Date(parseRainText("0|23:55", early, TZ, "2026-12-07")[0].at * 1000).toISOString()).toBe("2026-12-06T22:55:00.000Z");
  });
});

describe("Open-Meteo trimming", () => {
  it("turns column arrays into rows and keeps the next 48 hours", () => {
    const f = trimForecast(
      {
        current: { time: nowS, temperature_2m: 5, apparent_temperature: 2, weather_code: 3, is_day: 1, wind_speed_10m: 10 },
        hourly: {
          time: [nowS - 7200, nowS, nowS + 3600],
          temperature_2m: [4, 5, null],
          weather_code: [3, 3, 61],
          precipitation: [0, 0, 1.2],
          snowfall: [0, 0, 0],
          visibility: [null, 9000, 400],
          is_day: [1, 1, 0],
        },
        daily: { time: [nowS], weather_code: [61], temperature_2m_max: [8], temperature_2m_min: [1], precipitation_sum: [4] },
      },
      nowS,
    );
    expect(f.hourly).toHaveLength(2); // the one 2 hours ago is dropped
    expect(f.hourly[1]).toEqual({ t: nowS + 3600, temp: 0, code: 61, precip: 1.2, snow: 0, vis: 400, day: false });
    expect(f.current).toMatchObject({ temp: 5, feels: 2 });
    expect(f.daily[0]).toMatchObject({ max: 8, min: 1 });
  });
});

describe("summary", () => {
  it("shows the temperature, high / low and next hours, and 'dry' when it is", () => {
    const s = summarise(snapshot(), NOW, TZ)!;
    expect(s).toMatchObject({ temp: 6, feels: 3, high: 8, low: 3, warning: null, outlook: "Dry for the next 2 hours" });
    expect(s.condition.label).toBe("Cloudy");
    expect(s.hours).toHaveLength(6);
    expect(s.rainBars.length).toBeGreaterThan(20);
  });

  it("says when rain starts, how hard and for how long", () => {
    // Dry, then 3 wet steps (moderate peak) from ~14:15, then dry.
    const rain = Array.from({ length: 25 }, (_, i) => ({ at: nowS - 120 + i * 300, mmh: i >= 3 && i <= 5 ? (i === 4 ? 2 : 0.4) : 0 }));
    const s = summarise(snapshot({ rain }), NOW, TZ)!;
    expect(s.warning).toEqual({ kind: "rain", icon: "🌧️", text: "Rain in about 15 minutes (moderate, ~15 min)" });
  });

  it("calls it snow or freezing rain when the forecast says so", () => {
    const rain = Array.from({ length: 25 }, (_, i) => ({ at: nowS - 120 + i * 300, mmh: i === 0 || i === 1 ? 0.5 : 0 }));
    const snowy = summarise(snapshot({ rain, hourly: hours(() => ({ code: 73, snow: 0.4, temp: -1 })) }), NOW, TZ)!;
    expect(snowy.warning?.kind).toBe("snow");
    expect(snowy.warning?.text).toMatch(/^Snow now \(light\), until about 14:/);
    const icy = summarise(snapshot({ rain, hourly: hours(() => ({ code: 67 })) }), NOW, TZ)!;
    expect(icy.warning?.text).toMatch(/^Freezing rain now/);
  });

  it("falls back to the forecast hours when the radar part is old or missing", () => {
    const s = summarise(snapshot({ rain: [], hourly: hours((_, i) => (i === 1 ? { precip: 1, code: 61 } : {})) }), NOW, TZ)!;
    expect(s.warning?.text).toBe("Rain expected around 15:00");
    expect(s.rainBars).toEqual([]);
  });

  it("warns about thunder first, then fog with the visibility", () => {
    const thunder = summarise(snapshot({ hourly: hours((_, i) => (i === 2 ? { code: 95 } : {})) }), NOW, TZ)!;
    expect(thunder.warning).toMatchObject({ kind: "thunder", text: "Thunderstorms likely around 16:00" });
    const fog = summarise(snapshot({ hourly: hours((_, i) => (i === 0 ? { code: 45, vis: 280 } : {})) }), NOW, TZ)!;
    expect(fog.warning).toMatchObject({ kind: "fog", text: "Fog (visibility ~300 m)" });
    const later = summarise(snapshot({ hourly: hours((_, i) => (i === 2 ? { code: 48, vis: 600 } : {})) }), NOW, TZ)!;
    expect(later.warning?.text).toBe("Freezing fog around 16:00 (visibility ~600 m)");
  });

  it("shows nothing when the weather is hours old", () => {
    expect(summarise(snapshot({ fetched_at: new Date(NOW.getTime() - 7 * 3600_000).toISOString() }), NOW, TZ)).toBeNull();
    expect(summarise(null, NOW, TZ)).toBeNull();
  });
});
