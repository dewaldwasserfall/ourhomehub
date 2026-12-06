/**
 * The board's weather tile (Today, left column) and the shared credit line.
 *
 *   * Now: icon, temperature, "feels like", today's high / low.
 *   * The warning (thunder, rain, snow, freezing rain, fog) or "Dry for the
 *     next 2 hours".
 *   * A 2-hour rain bar (Buienradar, 5-minute steps) while it's fresh.
 *   * The next 6 hours.
 *   * Credits: "Weather: Open-Meteo · Rain: Buienradar" (their terms ask for
 *     a credit wherever the data shows). Plain text on the board: a link
 *     would take the kiosk away from HomeHub. Household → Weather links them.
 *
 * Hidden when no location is set (Household → Weather) or the weather is
 * hours old.
 */
"use client";

import { useHousehold } from "@/components/household-context";
import { timeKey } from "@/lib/calendar/time";
import { useWeather } from "@/lib/use-weather";
import { WET_MMH, type WeatherSummary } from "@/lib/weather/summary";

/** "Weather: Open-Meteo" (+ "· Rain: Buienradar" when its 2 hours are shown). */
export function weatherCredit(summary: WeatherSummary): string {
  return summary.rainBars.length > 0 ? "Weather: Open-Meteo · Rain: Buienradar" : "Weather: Open-Meteo";
}

export function WeatherCard() {
  const { household } = useHousehold();
  const tz = household.timezone;
  const enabled = household.weather_lat !== null;
  const { summary } = useWeather(household.id, tz, enabled);
  if (!enabled || !summary) return null;

  // The rain bar's scale: 4 mm/h (heavy) fills it.
  const peak = Math.max(...summary.rainBars.map((p) => p.mmh), 0);

  return (
    <div className="board-card board-weather">
      {/* Step 1: now */}
      <div className="board-weather__now">
        <span className="board-weather__icon" aria-hidden="true">
          {summary.condition.icon}
        </span>
        <span className="board-weather__temp">{summary.temp}°</span>
        <span className="board-weather__meta">
          <span>{summary.condition.label}</span>
          {summary.high !== null && summary.low !== null && (
            <span className="board-muted">
              {summary.high}° / {summary.low}°{summary.feels !== null && summary.feels !== summary.temp ? ` · feels ${summary.feels}°` : ""}
            </span>
          )}
        </span>
      </div>

      {/* Step 2: the warning, or "dry" */}
      <p className={`board-weather__outlook${summary.warning ? ` board-weather__outlook--${summary.warning.kind}` : ""}`}>
        {summary.warning ? `${summary.warning.icon} ${summary.warning.text}` : summary.outlook}
      </p>

      {/* Step 3: the next 2 hours of rain, when there's any to draw */}
      {summary.rainBars.length > 0 && peak >= WET_MMH && (
        <div className="board-weather__rain" role="img" aria-label="Rain over the next 2 hours">
          {summary.rainBars.map((p) => (
            <span
              key={p.at}
              className="board-weather__bar"
              style={{ height: `${p.mmh < WET_MMH ? 0 : Math.max(8, Math.min(100, (p.mmh / 4) * 100))}%` }}
            />
          ))}
          <span className="board-weather__rain-start">Now</span>
          <span className="board-weather__rain-end">{timeKey(new Date(summary.rainBars[summary.rainBars.length - 1].at * 1000), tz)}</span>
        </div>
      )}

      {/* Step 4: the next hours */}
      <div className="board-weather__hours">
        {summary.hours.map((h) => (
          <div key={h.t} className="board-weather__hour">
            <span className="board-muted">{timeKey(new Date(h.t * 1000), tz).slice(0, 2)}</span>
            <span aria-hidden="true">{h.condition.icon}</span>
            <span>{Math.round(h.temp)}°</span>
          </div>
        ))}
      </div>

      <p className="board-weather__credit">{weatherCredit(summary)}</p>
    </div>
  );
}
