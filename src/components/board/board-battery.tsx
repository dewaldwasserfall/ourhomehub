/**
 * The board's battery: a tiny gauge and percentage in the bottom-right
 * corner, on every board tab, day and night (kiosk mode hides Android's own).
 *
 *   * normally: small and faint, easy to ignore
 *   * charging: a small bolt
 *   * 20% or less: amber; 10% or less: red and gently pulsing
 *
 * Read every minute (Fully Kiosk has no change event we can listen to).
 * Shows nothing on devices that don't report a battery.
 */
"use client";

import { useEffect, useState } from "react";
import { batteryLook, readBattery, type BatteryReading } from "@/lib/board-battery";

const READ_EVERY_MS = 60_000;

/** The latest reading (null: unknown). Shared by the indicator and the low-battery banner. */
export function useBoardBattery(): BatteryReading | null {
  const [reading, setReading] = useState<BatteryReading | null>(null);
  useEffect(() => {
    let alive = true;
    // Step 1: read now, then every minute, and when the screen comes back on.
    const read = () => readBattery().then((r) => alive && setReading(r));
    read();
    const timer = setInterval(read, READ_EVERY_MS);
    const onVisible = () => document.visibilityState === "visible" && read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return reading;
}

export function BoardBattery({ reading }: { reading: BatteryReading | null }) {
  if (!reading) return null;
  const { tone, label, fill } = batteryLook(reading);
  const percent = Math.round(fill * 100);

  // Step 2: a 20x10 battery outline, filled to the charge, plus the number.
  return (
    <div className={`board-batt board-batt--${tone}`} role="img" aria-label={label} title={label}>
      <svg width="20" height="10" viewBox="0 0 20 10" aria-hidden="true">
        <rect x="0.5" y="0.5" width="16" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1" />
        <rect x="17.5" y="3" width="1.5" height="4" rx="0.5" fill="currentColor" />
        <rect x="2" y="2" width={Math.max(1, 13 * fill)} height="6" rx="1" fill="currentColor" />
      </svg>
      {tone === "charging" && (
        <svg width="7" height="10" viewBox="0 0 7 10" aria-hidden="true">
          <path d="M4.2 0 0.4 5.6h2.6L2.4 10l4.2-6H4z" fill="currentColor" />
        </svg>
      )}
      <span>{percent}%</span>
    </div>
  );
}
