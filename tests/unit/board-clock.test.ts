/**
 * Unit tests for the board's clock, timer and stopwatch (src/lib/board-clock.ts).
 */
import { describe, expect, it } from "vitest";
import {
  clockParts,
  formatDuration,
  handAngles,
  isNight,
  parseStopwatch,
  parseTimer,
  STOPWATCH_ZERO,
  stopwatchElapsed,
  stopwatchToggle,
  timerPause,
  timerRemaining,
  timerReset,
  timerResume,
  timerStart,
  timerTick,
} from "@/lib/board-clock";

describe("clock face", () => {
  it("reads the time in the household's zone and points the hands", () => {
    // 13:30:15 UTC is 14:30:15 in Amsterdam in winter.
    const parts = clockParts(new Date("2026-12-05T13:30:15Z"), "Europe/Amsterdam");
    expect(parts).toEqual({ hours: 14, minutes: 30, seconds: 15 });
    const a = handAngles(parts);
    expect(a.second).toBe(90);
    expect(a.minute).toBeCloseTo(181.5);
    expect(a.hour).toBeCloseTo(75.125); // 2:30 → between 2 and 3
    expect(clockParts(new Date("2026-12-05T23:05:00Z"), "Europe/Amsterdam").hours).toBe(0);
  });

  it("is night from 22:00 to 06:30", () => {
    const at = (hours: number, minutes: number) => isNight({ hours, minutes, seconds: 0 });
    expect(at(21, 59)).toBe(false);
    expect(at(22, 0)).toBe(true);
    expect(at(3, 0)).toBe(true);
    expect(at(6, 29)).toBe(true);
    expect(at(6, 30)).toBe(false);
    expect(at(13, 0)).toBe(false);
  });
});

describe("durations", () => {
  it("shows minutes and seconds, hours when needed, tenths for the stopwatch", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(4 * 60_000 + 4_200)).toBe("4:05"); // rounds up: never 0:00 too early
    expect(formatDuration(3_723_000)).toBe("1:02:03");
    expect(formatDuration(65_430, { tenths: true })).toBe("1:05.4");
    expect(formatDuration(-5)).toBe("0:00");
  });
});

describe("timer", () => {
  it("counts down, pauses, resumes and rings once at zero", () => {
    let t = timerStart(5 * 60_000, 1_000);
    expect(timerRemaining(t, 61_000)).toBe(4 * 60_000);
    t = timerPause(t, 61_000);
    expect(timerRemaining(t, 999_999)).toBe(4 * 60_000); // frozen while paused
    t = timerResume(t, 100_000);
    expect(t).toMatchObject({ status: "running", endsAt: 340_000 });
    expect(timerTick(t, 339_999).status).toBe("running");
    t = timerTick(t, 340_000);
    expect(t.status).toBe("done");
    expect(timerRemaining(t, 400_000)).toBe(0);
    expect(timerReset(t)).toEqual({ status: "idle", durationMs: 5 * 60_000 });
  });

  it("keeps a sensible length", () => {
    expect(timerStart(0, 0)).toMatchObject({ durationMs: 1000 });
    expect(timerStart(99 * 3_600_000, 0)).toMatchObject({
      durationMs: 12 * 3_600_000,
    });
  });
});

describe("stopwatch", () => {
  it("adds up running stretches across pauses", () => {
    let s = stopwatchToggle(STOPWATCH_ZERO, 1_000);
    expect(stopwatchElapsed(s, 4_000)).toBe(3_000);
    s = stopwatchToggle(s, 4_000); // pause
    expect(stopwatchElapsed(s, 50_000)).toBe(3_000);
    s = stopwatchToggle(s, 10_000); // go again
    expect(stopwatchElapsed(s, 12_500)).toBe(5_500);
  });
});

describe("saved state", () => {
  it("accepts what we saved and rejects anything else", () => {
    expect(parseTimer({ status: "running", durationMs: 60_000, endsAt: 5 })).toEqual({
      status: "running",
      durationMs: 60_000,
      endsAt: 5,
    });
    expect(parseTimer({ status: "paused", durationMs: 60_000 })).toBeNull();
    expect(parseTimer("nope")).toBeNull();
    expect(parseStopwatch({ startedAt: null, elapsedMs: 12 })).toEqual({
      startedAt: null,
      elapsedMs: 12,
    });
    expect(parseStopwatch({ startedAt: "x", elapsedMs: 12 })).toBeNull();
  });
});
