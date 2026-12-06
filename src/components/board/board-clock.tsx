/**
 * The board's resting screen: a giant clock with today's date.
 *
 *   * Digital or analogue: the small button under the date switches, and this
 *     tablet remembers the choice (localStorage).
 *   * Dims between 22:00 and 06:30 (household time) so it doesn't light up
 *     the room at night.
 *   * Drifts slowly around the screen (a new spot every minute) on top of the
 *     shell's burn-in shift, so the big digits never sit in one place.
 *   * Timer and Stopwatch buttons open a panel below the clock. Their state
 *     lives in board-timers.tsx, so they keep running on the other tabs.
 *
 * Under the date: the temperature and an icon, a warning line when rain,
 * snow, freezing rain, thunder or fog is coming, and a faint credit line
 * (Open-Meteo / Buienradar ask for one wherever their data shows). Nothing
 * when no weather location is set.
 *
 * Resting, only the time and date (and weather) show. A tap brings back the buttons (and
 * the shell's tabs) for 10 seconds; an open panel keeps them. While they're
 * hidden, a running timer / stopwatch shows as a small line under the date.
 *
 * The board shell brings the tablet back here after 2 minutes without a touch.
 */
"use client";

import { useEffect, useState } from "react";
import { useBoardChrome } from "@/components/board/board-shell";
import { useBoardTimers } from "@/components/board/board-timers";
import { weatherCredit } from "@/components/board/weather-card";
import { useHousehold } from "@/components/household-context";
import {
  clockParts,
  formatDuration,
  handAngles,
  isNight,
  stopwatchElapsed,
  timerRemaining,
  TIMER_MAX_MS,
  TIMER_PRESETS_MIN,
} from "@/lib/board-clock";
import { dateKey } from "@/lib/calendar/time";
import { useWeather } from "@/lib/use-weather";

type Face = "digital" | "analogue";
type Panel = "none" | "timer" | "stopwatch";

const FACE_KEY = "homehub.board.clockFace";
/** Spots the clock drifts between (px), one per minute. */
const DRIFT: Array<[number, number]> = [
  [0, 0],
  [18, -10],
  [-14, 12],
  [10, 16],
  [-18, -8],
  [6, -16],
];

const dateLabel = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

export function BoardClock() {
  const { household } = useHousehold();
  const timers = useBoardTimers();

  // Step 1: the time, every second (the analogue face has a second hand).
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const parts = clockParts(now, household.timezone);
  const today = dateKey(now, household.timezone);
  const night = isNight(parts);
  const [dx, dy] = DRIFT[parts.minutes % DRIFT.length];

  // Step 1b: the weather (none until Household → Weather has a location).
  const weatherOn = household.weather_lat !== null;
  const { summary: weather } = useWeather(household.id, household.timezone, weatherOn);

  // Step 2: which face, remembered on this tablet.
  const [face, setFace] = useState<Face>("digital");
  useEffect(() => {
    try {
      if (window.localStorage.getItem(FACE_KEY) === "analogue") setFace("analogue");
    } catch {
      // No storage: digital it is.
    }
  }, []);
  function switchFace() {
    const next: Face = face === "digital" ? "analogue" : "digital";
    setFace(next);
    try {
      window.localStorage.setItem(FACE_KEY, next);
    } catch {
      // Not remembered after a reload; still switches now.
    }
  }

  // Step 3: the timer / stopwatch panel. Open the one that's running.
  const timerActive = timers.timer.status === "running" || timers.timer.status === "paused";
  const watchActive = timers.stopwatch.startedAt !== null || timers.stopwatch.elapsedMs > 0;
  const [panel, setPanel] = useState<Panel>(() => (timerActive ? "timer" : watchActive ? "stopwatch" : "none"));
  const toggle = (p: Panel) => setPanel((cur) => (cur === p ? "none" : p));

  // Step 3b: the buttons show with the shell's tabs; an open panel keeps them.
  const { shown, setHold } = useBoardChrome();
  useEffect(() => {
    setHold(panel !== "none");
    return () => setHold(false);
  }, [panel, setHold]);

  // A panel open: the clock shrinks so everything fits under the tabs.
  return (
    <div className={`board-clock${night ? " board-clock--night" : ""}${panel !== "none" ? " board-clock--compact" : ""}`}>
      <div className="board-clock__drift" style={{ transform: `translate(${dx}px, ${dy}px)` }}>
        {/* Step 4: the face */}
        {face === "digital" ? (
          <div className="board-clock__digital" role="timer" aria-label="Time">
            <span>{String(parts.hours).padStart(2, "0")}</span>
            <span className="board-clock__colon">:</span>
            <span>{String(parts.minutes).padStart(2, "0")}</span>
          </div>
        ) : (
          <AnalogueFace angles={handAngles(parts)} />
        )}

        <div className="board-clock__date">{dateLabel.format(new Date(`${today}T12:00:00Z`))}</div>

        {/* Step 4b: the weather, a warning when there is one, and the credit */}
        {weatherOn && weather && (
          <div className="board-clock__weather">
            <span className="board-clock__temp">
              <span aria-hidden="true">{weather.condition.icon}</span> {weather.temp}°
            </span>
            {weather.warning && (
              <span className={`board-clock__warning board-clock__warning--${weather.warning.kind}`}>
                {weather.warning.icon} {weather.warning.text}
              </span>
            )}
            <span className="board-clock__credit">{weatherCredit(weather)}</span>
          </div>
        )}

        {/* Resting with something running: a quiet line so it's still visible. */}
        {!shown && (timerActive || watchActive) && (
          <div className="board-clock__live">
            {timerActive && <span>⏲️ {formatDuration(timerRemaining(timers.timer, timers.now))}</span>}
            {watchActive && <span>⏱️ {formatDuration(stopwatchElapsed(timers.stopwatch, timers.now))}</span>}
          </div>
        )}

        {/* Step 5: face switch, timer, stopwatch (hidden until a tap; with no
            panel open they float below, so the clock stays centred) */}
        <div className={`board-clock__controls${panel === "none" ? " board-clock__controls--float" : ""}`} aria-hidden={!shown}>
          <div className="board-clock__buttons">
            <button type="button" className="board-clock__btn" onClick={switchFace}>
              {face === "digital" ? "Analogue" : "Digital"}
            </button>
            <button type="button" className="board-clock__btn" aria-pressed={panel === "timer"} onClick={() => toggle("timer")}>
              Timer
              {timerActive ? ` ${formatDuration(timerRemaining(timers.timer, timers.now))}` : ""}
            </button>
            <button
              type="button"
              className="board-clock__btn"
              aria-pressed={panel === "stopwatch"}
              onClick={() => toggle("stopwatch")}
            >
              Stopwatch
              {watchActive ? ` ${formatDuration(stopwatchElapsed(timers.stopwatch, timers.now))}` : ""}
            </button>
          </div>

          {panel === "timer" && <TimerPanel />}
          {panel === "stopwatch" && <StopwatchPanel />}
        </div>
      </div>
    </div>
  );
}

/** Step 6: the analogue face: 12 hour marks, three hands, all in one SVG. */
function AnalogueFace({ angles }: { angles: { hour: number; minute: number; second: number } }) {
  const hand = (angle: number, length: number, width: number, cls: string) => (
    <line
      className={cls}
      x1="100"
      y1="100"
      x2="100"
      y2={100 - length}
      strokeWidth={width}
      strokeLinecap="round"
      transform={`rotate(${angle} 100 100)`}
    />
  );
  return (
    <svg className="board-clock__analogue" viewBox="0 0 200 200" role="img" aria-label="Time">
      <circle className="board-clock__dial" cx="100" cy="100" r="96" />
      {Array.from({ length: 12 }, (_, i) => (
        <line
          key={i}
          className="board-clock__mark"
          x1="100"
          y1={i % 3 === 0 ? 10 : 13}
          x2="100"
          y2={i % 3 === 0 ? 26 : 22}
          strokeWidth={i % 3 === 0 ? 4 : 2}
          strokeLinecap="round"
          transform={`rotate(${i * 30} 100 100)`}
        />
      ))}
      {hand(angles.hour, 50, 7, "board-clock__hand")}
      {hand(angles.minute, 76, 5, "board-clock__hand")}
      {hand(angles.second, 82, 2, "board-clock__hand board-clock__hand--second")}
      <circle className="board-clock__pin" cx="100" cy="100" r="5" />
    </svg>
  );
}

/** Step 7: pick a length (presets or ±1 minute), then start / pause / reset. */
function TimerPanel() {
  const { now, timer, startTimer, pauseTimer, resumeTimer, resetTimer, setTimerLength } = useBoardTimers();
  const remaining = timerRemaining(timer, now);
  const adjust = (deltaMin: number) =>
    setTimerLength(Math.min(TIMER_MAX_MS, Math.max(60_000, timer.durationMs + deltaMin * 60_000)));

  return (
    <div className="board-clock__panel">
      <div className="board-clock__readout">{formatDuration(remaining)}</div>

      {timer.status === "idle" && (
        <>
          <div className="board-clock__presets">
            {TIMER_PRESETS_MIN.map((m) => (
              <button
                key={m}
                type="button"
                className="board-clock__chip"
                aria-pressed={timer.durationMs === m * 60_000}
                onClick={() => setTimerLength(m * 60_000)}
              >
                {m < 60 ? `${m} min` : "1 hour"}
              </button>
            ))}
          </div>
          <div className="board-clock__row">
            <button type="button" className="board-clock__btn" onClick={() => adjust(-1)} aria-label="One minute less">
              −1 min
            </button>
            <button type="button" className="board-clock__btn board-clock__btn--go" onClick={() => startTimer(timer.durationMs)}>
              Start
            </button>
            <button type="button" className="board-clock__btn" onClick={() => adjust(1)} aria-label="One minute more">
              +1 min
            </button>
          </div>
        </>
      )}

      {(timer.status === "running" || timer.status === "paused") && (
        <div className="board-clock__row">
          {timer.status === "running" ? (
            <button type="button" className="board-clock__btn board-clock__btn--go" onClick={pauseTimer}>
              Pause
            </button>
          ) : (
            <button type="button" className="board-clock__btn board-clock__btn--go" onClick={resumeTimer}>
              Resume
            </button>
          )}
          <button type="button" className="board-clock__btn" onClick={resetTimer}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** Step 8: start / pause and reset. */
function StopwatchPanel() {
  const { now, stopwatch, toggleStopwatch, resetStopwatch } = useBoardTimers();
  const runningNow = stopwatch.startedAt !== null;
  const elapsed = stopwatchElapsed(stopwatch, now);
  return (
    <div className="board-clock__panel">
      <div className="board-clock__readout">{formatDuration(elapsed, { tenths: true })}</div>
      <div className="board-clock__row">
        <button type="button" className="board-clock__btn board-clock__btn--go" onClick={toggleStopwatch}>
          {runningNow ? "Pause" : elapsed > 0 ? "Resume" : "Start"}
        </button>
        <button type="button" className="board-clock__btn" onClick={resetStopwatch} disabled={elapsed === 0}>
          Reset
        </button>
      </div>
    </div>
  );
}
