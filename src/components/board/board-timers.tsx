/**
 * The board's timer and stopwatch, shared by every board tab.
 *
 *   * Lives in the board shell (not the clock page), so a running timer keeps
 *     going while someone checks Today or the calendar.
 *   * Saved to this tablet's localStorage, so a reload or a Fully Kiosk
 *     restart picks up where it was (times are stored as "ends at", so
 *     nothing drifts; see src/lib/board-clock.ts).
 *   * When the timer runs out, a full-screen "Time's up" appears on whatever
 *     tab is showing, and the alarm repeats every few seconds until someone
 *     taps Stop (it gives up by itself after 2 minutes).
 *   * <BoardTimerChip/>: a small running timer / stopwatch in the top bar on
 *     the other tabs; tapping it goes to the clock.
 */
"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  formatDuration,
  parseStopwatch,
  parseTimer,
  STOPWATCH_ZERO,
  stopwatchElapsed,
  stopwatchToggle,
  timerIdle,
  timerPause,
  timerRemaining,
  timerReset,
  timerResume,
  timerStart,
  timerTick,
  type Stopwatch,
  type Timer,
} from "@/lib/board-clock";
import { playAlarm, unlockChime } from "@/lib/chime";

const TIMER_KEY = "homehub.board.timer";
const STOPWATCH_KEY = "homehub.board.stopwatch";
/** How often the alarm repeats, and when it gives up if nobody taps Stop. */
const ALARM_EVERY_MS = 4_000;
const ALARM_GIVE_UP_MS = 2 * 60_000;

interface BoardTimers {
  now: number;
  timer: Timer;
  stopwatch: Stopwatch;
  startTimer: (durationMs: number) => void;
  pauseTimer: () => void;
  resumeTimer: () => void;
  resetTimer: () => void;
  setTimerLength: (durationMs: number) => void;
  toggleStopwatch: () => void;
  resetStopwatch: () => void;
}

const Ctx = createContext<BoardTimers | null>(null);

export function useBoardTimers(): BoardTimers {
  const value = useContext(Ctx);
  if (!value) throw new Error("useBoardTimers outside BoardTimersProvider");
  return value;
}

/** Step 0: localStorage, which can throw (private mode, full) or hold junk. */
function load<T>(key: string, parse: (raw: unknown) => T | null, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return (raw && parse(JSON.parse(raw))) || fallback;
  } catch {
    return fallback;
  }
}
function save(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not saved: it still works until the page reloads.
  }
}

export function BoardTimersProvider({ children }: { children: React.ReactNode }) {
  // Step 1: state, read back from the tablet on first render in the browser.
  const [timer, setTimer] = useState<Timer>(() => timerIdle());
  const [stopwatch, setStopwatch] = useState<Stopwatch>(STOPWATCH_ZERO);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setTimer(load(TIMER_KEY, parseTimer, timerIdle()));
    setStopwatch(load(STOPWATCH_KEY, parseStopwatch, STOPWATCH_ZERO));
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) save(TIMER_KEY, timer);
  }, [timer, loaded]);
  useEffect(() => {
    if (loaded) save(STOPWATCH_KEY, stopwatch);
  }, [stopwatch, loaded]);

  // Step 2: tick ten times a second while something runs (for the
  //         stopwatch's tenths), otherwise not at all.
  const [now, setNow] = useState(() => Date.now());
  const running = timer.status === "running" || stopwatch.startedAt !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, [running]);

  // Step 3: time's up → "done" (this also catches a timer that ended while
  //         the tablet was asleep or the page was reloading).
  useEffect(() => {
    setTimer((t) => timerTick(t, now));
  }, [now]);

  // Step 4: ring while done: at once, then every few seconds; give up after
  //         a while so a forgotten timer doesn't beep all evening.
  const ringing = timer.status === "done" && Date.now() - timer.endsAt < ALARM_GIVE_UP_MS;
  useEffect(() => {
    if (timer.status !== "done") return;
    const ring = () => {
      if (Date.now() - timer.endsAt < ALARM_GIVE_UP_MS) playAlarm();
    };
    ring();
    const id = setInterval(ring, ALARM_EVERY_MS);
    return () => clearInterval(id);
  }, [timer]);

  // Step 5: sound needs a tap first (browser rule): unlock on any touch.
  useEffect(() => {
    const unlock = () => unlockChime();
    window.addEventListener("pointerdown", unlock, { passive: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  // Step 6: the actions (each reads the clock itself, so a tap is exact).
  const startTimer = useCallback((durationMs: number) => {
    unlockChime();
    setNow(Date.now());
    setTimer(timerStart(durationMs, Date.now()));
  }, []);
  const pauseTimer = useCallback(() => setTimer((t) => timerPause(t, Date.now())), []);
  const resumeTimer = useCallback(() => {
    setNow(Date.now());
    setTimer((t) => timerResume(t, Date.now()));
  }, []);
  const resetTimer = useCallback(() => setTimer((t) => timerReset(t)), []);
  const setTimerLength = useCallback((durationMs: number) => setTimer(timerIdle(durationMs)), []);
  const toggleStopwatch = useCallback(() => {
    setNow(Date.now());
    setStopwatch((s) => stopwatchToggle(s, Date.now()));
  }, []);
  const resetStopwatch = useCallback(() => setStopwatch(STOPWATCH_ZERO), []);

  const value = useMemo<BoardTimers>(
    () => ({
      now,
      timer,
      stopwatch,
      startTimer,
      pauseTimer,
      resumeTimer,
      resetTimer,
      setTimerLength,
      toggleStopwatch,
      resetStopwatch,
    }),
    [now, timer, stopwatch, startTimer, pauseTimer, resumeTimer, resetTimer, setTimerLength, toggleStopwatch, resetStopwatch],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      {/* Step 7: "Time's up", over any tab, until Stop. */}
      {timer.status === "done" && (
        <div className="board-alarm" role="alertdialog" aria-label="Timer finished">
          <span className="board-alarm__icon" aria-hidden="true">
            ⏲️
          </span>
          <span className="board-alarm__title">Time&rsquo;s up!</span>
          <span className="board-alarm__sub">
            {formatDuration(timer.durationMs)} timer
            {ringing ? "" : " (finished a while ago)"}
          </span>
          <button type="button" className="board-alarm__stop" onClick={resetTimer}>
            Stop
          </button>
        </div>
      )}
    </Ctx.Provider>
  );
}

/** A running (or paused) timer / stopwatch in the top bar on the other tabs. */
export function BoardTimerChip() {
  const { now, timer, stopwatch } = useBoardTimers();
  const showTimer = timer.status === "running" || timer.status === "paused";
  const showWatch = stopwatch.startedAt !== null || stopwatch.elapsedMs > 0;
  if (!showTimer && !showWatch) return null;
  return (
    <Link href="/board" className="board-timer-chip" aria-label="Open the clock">
      {showTimer && (
        <span>
          ⏲️ {formatDuration(timerRemaining(timer, now))}
          {timer.status === "paused" ? " ⏸" : ""}
        </span>
      )}
      {showWatch && (
        <span>
          ⏱️ {formatDuration(stopwatchElapsed(stopwatch, now))}
          {stopwatch.startedAt === null ? " ⏸" : ""}
        </span>
      )}
    </Link>
  );
}
