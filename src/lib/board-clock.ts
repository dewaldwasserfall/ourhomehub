/**
 * The board's clock, timer and stopwatch: the pure parts (no React, no
 * timers), so they can be tested.
 *
 *   * clockParts / handAngles: what the digital and analogue faces show.
 *   * isNight: the clock dims between 22:00 and 06:30 (household time).
 *   * Timer and Stopwatch: plain state objects that store *when* things
 *     happened (epoch ms), never a ticking counter. The time left / elapsed
 *     is always worked out from "now", so a reload, a sleeping tablet or a
 *     slow tab can't make them drift.
 */

// -----------------------------------------------------------------------------
// Step 1: the time on the face, in the household's time zone
// -----------------------------------------------------------------------------

export interface ClockParts {
  hours: number; // 0-23
  minutes: number;
  seconds: number;
}

export function clockParts(now: Date, timeZone: string): ClockParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    hours: get("hour") % 24,
    minutes: get("minute"),
    seconds: get("second"),
  };
}

/** Degrees clockwise from 12 o'clock for each hand. The hour and minute hands move smoothly. */
export function handAngles({ hours, minutes, seconds }: ClockParts): {
  hour: number;
  minute: number;
  second: number;
} {
  return {
    hour: ((hours % 12) + minutes / 60 + seconds / 3600) * 30,
    minute: (minutes + seconds / 60) * 6,
    second: seconds * 6,
  };
}

// -----------------------------------------------------------------------------
// Step 2: night (dim) hours
// -----------------------------------------------------------------------------

export const NIGHT_FROM = "22:00";
export const NIGHT_TO = "06:30";

/** True between `from` and `to` (wrapping past midnight), e.g. 22:00-06:30. */
export function isNight({ hours, minutes }: ClockParts, from = NIGHT_FROM, to = NIGHT_TO): boolean {
  const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const now = hours * 60 + minutes;
  const start = toMin(from);
  const end = toMin(to);
  return start <= end ? now >= start && now < end : now >= start || now < end;
}

// -----------------------------------------------------------------------------
// Step 3: durations as the board shows them
// -----------------------------------------------------------------------------

/**
 * 4:05 / 1:02:09 for timers (rounded *up*, so it never shows 0:00 while time
 * is left); the stopwatch adds tenths: 4:05.3.
 */
export function formatDuration(ms: number, { tenths = false }: { tenths?: boolean } = {}): string {
  const safe = Math.max(0, ms);
  const totalTenths = tenths ? Math.floor(safe / 100) : Math.ceil(safe / 1000) * 10;
  const totalSeconds = Math.floor(totalTenths / 10);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  const base = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  return tenths ? `${base}.${totalTenths % 10}` : base;
}

// -----------------------------------------------------------------------------
// Step 4: the timer (counts down)
// -----------------------------------------------------------------------------

/**
 *   idle:    nothing set (durationMs is the last chosen length, for the picker)
 *   running: ends at endsAt
 *   paused:  remainingMs left
 *   done:    rang at endsAt, waiting for someone to tap Stop
 */
export type Timer =
  | { status: "idle"; durationMs: number }
  | { status: "running"; durationMs: number; endsAt: number }
  | { status: "paused"; durationMs: number; remainingMs: number }
  | { status: "done"; durationMs: number; endsAt: number };

export const TIMER_PRESETS_MIN = [1, 3, 5, 10, 15, 20, 30, 60];
export const TIMER_MAX_MS = 12 * 60 * 60_000;

export function timerIdle(durationMs = 5 * 60_000): Timer {
  return { status: "idle", durationMs };
}

export function timerStart(durationMs: number, now: number): Timer {
  const d = Math.min(Math.max(durationMs, 1000), TIMER_MAX_MS);
  return { status: "running", durationMs: d, endsAt: now + d };
}

export function timerPause(t: Timer, now: number): Timer {
  return t.status === "running"
    ? {
        status: "paused",
        durationMs: t.durationMs,
        remainingMs: Math.max(0, t.endsAt - now),
      }
    : t;
}

export function timerResume(t: Timer, now: number): Timer {
  return t.status === "paused"
    ? {
        status: "running",
        durationMs: t.durationMs,
        endsAt: now + t.remainingMs,
      }
    : t;
}

/** Back to the picker, remembering the length. */
export function timerReset(t: Timer): Timer {
  return timerIdle(t.durationMs);
}

/** Time left (0 when done / idle shows the chosen length). */
export function timerRemaining(t: Timer, now: number): number {
  switch (t.status) {
    case "idle":
      return t.durationMs;
    case "running":
      return Math.max(0, t.endsAt - now);
    case "paused":
      return t.remainingMs;
    case "done":
      return 0;
  }
}

/** A running timer whose time is up becomes "done" (the caller rings). */
export function timerTick(t: Timer, now: number): Timer {
  return t.status === "running" && now >= t.endsAt ? { status: "done", durationMs: t.durationMs, endsAt: t.endsAt } : t;
}

// -----------------------------------------------------------------------------
// Step 5: the stopwatch (counts up)
// -----------------------------------------------------------------------------

/** startedAt is set while running; elapsedMs holds the time banked before the last pause. */
export interface Stopwatch {
  startedAt: number | null;
  elapsedMs: number;
}

export const STOPWATCH_ZERO: Stopwatch = { startedAt: null, elapsedMs: 0 };

export function stopwatchElapsed(s: Stopwatch, now: number): number {
  return s.elapsedMs + (s.startedAt === null ? 0 : Math.max(0, now - s.startedAt));
}

export function stopwatchToggle(s: Stopwatch, now: number): Stopwatch {
  return s.startedAt === null
    ? { startedAt: now, elapsedMs: s.elapsedMs }
    : { startedAt: null, elapsedMs: stopwatchElapsed(s, now) };
}

// -----------------------------------------------------------------------------
// Step 6: reading saved state back (localStorage can hold anything)
// -----------------------------------------------------------------------------

export function parseTimer(raw: unknown): Timer | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  if (!num(t.durationMs)) return null;
  const durationMs = t.durationMs as number;
  if (t.status === "idle") return { status: "idle", durationMs };
  if ((t.status === "running" || t.status === "done") && num(t.endsAt))
    return { status: t.status, durationMs, endsAt: t.endsAt as number };
  if (t.status === "paused" && num(t.remainingMs))
    return {
      status: "paused",
      durationMs,
      remainingMs: t.remainingMs as number,
    };
  return null;
}

export function parseStopwatch(raw: unknown): Stopwatch | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const okStart = s.startedAt === null || (typeof s.startedAt === "number" && Number.isFinite(s.startedAt));
  const okElapsed = typeof s.elapsedMs === "number" && Number.isFinite(s.elapsedMs) && s.elapsedMs >= 0;
  return okStart && okElapsed
    ? {
        startedAt: s.startedAt as number | null,
        elapsedMs: s.elapsedMs as number,
      }
    : null;
}
