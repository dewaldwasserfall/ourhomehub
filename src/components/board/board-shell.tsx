/**
 * Frame around every Family board screen.
 *
 *   * Top bar: the time and date (not on the clock tab, which is a giant
 *     clock already), the three tabs (Clock, Today, Calendar), a running
 *     timer / stopwatch chip, and the admin lock (a parent's PIN unlocks
 *     adding and confirming; see board-admin.tsx).
 *   * After 2 minutes without a touch, goes back to the Clock tab (the
 *     resting screen). Talking to the voice helper counts as using it (see
 *     board-activity.ts). The clock's own taps are harmless, so the first tap
 *     after resting needs no "wake" step.
 *   * The timer and stopwatch live here (board-timers.tsx), so they keep
 *     running across tabs and "Time's up" shows on any tab.
 *   * On the clock tab only the time and date show: a tap brings back the top
 *     bar and the clock's buttons, which hide again after 10 seconds without
 *     a touch (or stay while a timer / stopwatch panel is open). The clock
 *     reads this through useBoardChrome().
 *   * "Charge me" banner when the battery is low and not charging (Chrome on
 *     Android reports the battery; other browsers just don't show it).
 *   * Shifts everything by a few pixels every 10 minutes, so a static layout
 *     can't burn into an OLED screen.
 */
"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { BoardAdminProvider, BoardLockButton } from "@/components/board/board-admin";
import { BoardTimerChip, BoardTimersProvider } from "@/components/board/board-timers";
import { useHousehold } from "@/components/household-context";
import { VoiceAssistant } from "@/components/voice-assistant";
import { isBoardBusy } from "@/lib/board-activity";
import { clockParts, isNight } from "@/lib/board-clock";
import { dateKey, timeKey } from "@/lib/calendar/time";

const IDLE_MS = 2 * 60_000;
/** The resting screen the board returns to. */
const CLOCK_PATH = "/board";
/** On the clock tab, how long the tabs and buttons stay after a tap. */
const REVEAL_MS = 10_000;

/**
 * Are the board's controls showing? Always true off the clock tab. On it,
 * only after a tap (or while the clock holds them, e.g. a panel is open).
 */
interface BoardChrome {
  shown: boolean;
  setHold: (hold: boolean) => void;
}
const BoardChromeContext = createContext<BoardChrome>({ shown: true, setHold: () => {} });
export function useBoardChrome(): BoardChrome {
  return useContext(BoardChromeContext);
}
const LOW_BATTERY = 0.15;
const SHIFT_EVERY_MS = 10 * 60_000;
/** Pixel offsets cycled through for burn-in protection. */
const SHIFTS: Array<[number, number]> = [[0, 0], [3, 2], [-2, 3], [2, -3], [-3, -2]];

const dateLabel = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** The bits of the Battery Status API we use (not in TypeScript's DOM types). */
interface BatteryManagerLike extends EventTarget {
  level: number;
  charging: boolean;
}

export function BoardShell({ boardName, children }: { boardName: string; children: React.ReactNode }) {
  const { household } = useHousehold();
  const pathname = usePathname();
  const router = useRouter();
  const onClock = pathname === CLOCK_PATH;

  // Step 1: the clock, once a minute.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const today = dateKey(now, household.timezone);
  // Night on the clock tab: the whole board goes dark (see .board--night).
  const nightClock = onClock && isNight(clockParts(now, household.timezone));

  // Step 2: idle → back to the clock. Any touch restarts the countdown; so
  //         does a busy voice helper (it checks again in 2 minutes). Already
  //         on the clock: nothing to do.
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (onClock) return;
    const restart = () => {
      clearTimeout(idleTimer.current);
      idleTimer.current = setTimeout(() => {
        if (isBoardBusy()) restart();
        else router.push(CLOCK_PATH);
      }, IDLE_MS);
    };
    restart();
    window.addEventListener("pointerdown", restart, { passive: true });
    return () => {
      clearTimeout(idleTimer.current);
      window.removeEventListener("pointerdown", restart);
    };
  }, [onClock, router]);

  // Step 2b: the clock tab's tap-to-show controls. Each touch (or key) shows
  //          them and restarts the 10-second hide countdown. The touch that
  //          shows them lands on the empty clock (hidden buttons can't be
  //          hit), so it never presses anything by accident.
  const [revealed, setRevealed] = useState(false);
  const [hold, setHold] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    setRevealed(false);
    if (!onClock) return;
    const reveal = () => {
      setRevealed(true);
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setRevealed(false), REVEAL_MS);
    };
    window.addEventListener("pointerdown", reveal, { passive: true });
    window.addEventListener("keydown", reveal);
    return () => {
      clearTimeout(hideTimer.current);
      window.removeEventListener("pointerdown", reveal);
      window.removeEventListener("keydown", reveal);
    };
  }, [onClock]);
  const chromeShown = !onClock || revealed || hold;

  // Step 3: battery (where the browser tells us).
  const [lowBattery, setLowBattery] = useState(false);
  useEffect(() => {
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
    if (!nav.getBattery) return;
    let battery: BatteryManagerLike | undefined;
    const update = () => battery && setLowBattery(battery.level <= LOW_BATTERY && !battery.charging);
    nav.getBattery().then((b) => {
      battery = b;
      update();
      b.addEventListener("levelchange", update);
      b.addEventListener("chargingchange", update);
    });
    return () => {
      battery?.removeEventListener("levelchange", update);
      battery?.removeEventListener("chargingchange", update);
    };
  }, []);

  // Step 4: burn-in shift.
  const [shift, setShift] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setShift((s) => (s + 1) % SHIFTS.length), SHIFT_EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  const [dx, dy] = SHIFTS[shift];

  const tab = (href: string, label: string) => (
    <Link href={href} className="board-tab" aria-current={pathname === href ? "page" : undefined}>
      {label}
    </Link>
  );

  return (
    <BoardAdminProvider>
      <BoardTimersProvider>
        <BoardChromeContext.Provider value={{ shown: chromeShown, setHold }}>
          <div
            className={`board${onClock ? " board--clock" : ""}${chromeShown ? "" : " board--resting"}${nightClock ? " board--night" : ""}`}
            style={{ transform: `translate(${dx}px, ${dy}px)` }}
          >
            <header className="board-top">
              {/* The clock tab is a giant clock: no small one up here. */}
              <div className="board-top__when">
                {!onClock && (
                  <>
                    <span className="board-top__time">{timeKey(now, household.timezone)}</span>
                    <span className="board-top__date">{dateLabel.format(new Date(`${today}T12:00:00Z`))}</span>
                  </>
                )}
              </div>
              <nav className="board-tabs" aria-label={boardName}>
                {tab(CLOCK_PATH, "Clock")}
                {tab("/board/today", "Today")}
                {tab("/board/calendar", "Calendar")}
              </nav>
              <div className="board-top__actions">
                {!onClock && <BoardTimerChip />}
                <VoiceAssistant variant="board" />
                <BoardLockButton />
              </div>
            </header>

            {lowBattery && (
              <div className="board-battery" role="status">
                Battery low: please charge the board tonight.
              </div>
            )}

            <div className="board-body">{children}</div>
          </div>
        </BoardChromeContext.Provider>
      </BoardTimersProvider>
    </BoardAdminProvider>
  );
}
