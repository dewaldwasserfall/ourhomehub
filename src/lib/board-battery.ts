/**
 * The wall tablet's battery, for the small indicator in the board's corner.
 *
 * Kiosk mode hides Android's status bar, so the board shows the charge
 * itself. Where it comes from, in order:
 *   1. Fully Kiosk Browser's JavaScript interface (the wall tablet):
 *      fully.getBatteryLevel() (0-100) and fully.isPlugged(). Needs "Enable
 *      JavaScript Interface" in Fully's Advanced Web Settings, which the
 *      voice helper already uses.
 *   2. The Battery Status API (Chrome on Android, desktop Chrome).
 *   3. Neither: no indicator (Safari and Firefox don't share the battery).
 *
 * batteryLook() is pure and unit-tested; readBattery() does the reading.
 */

export interface BatteryReading {
  /** 0-100, whole percent. */
  percent: number;
  charging: boolean;
}

/** How the indicator looks: quiet normally, amber when low, red when nearly empty. */
export type BatteryTone = "ok" | "low" | "critical" | "charging";

export const LOW_PERCENT = 20;
export const CRITICAL_PERCENT = 10;

export function batteryLook(reading: BatteryReading): { tone: BatteryTone; label: string; fill: number } {
  // Step 1: clamp whatever the device reports to 0-100.
  const percent = Math.max(0, Math.min(100, Math.round(reading.percent)));
  // Step 2: charging is never a warning; otherwise warn at 20% and 10%.
  const tone: BatteryTone = reading.charging ? "charging" : percent <= CRITICAL_PERCENT ? "critical" : percent <= LOW_PERCENT ? "low" : "ok";
  const label = `Battery ${percent}%${reading.charging ? ", charging" : ""}`;
  return { tone, label, fill: percent / 100 };
}

interface FullyBattery {
  getBatteryLevel?: () => number | string;
  isPlugged?: () => boolean | string;
}
interface BatteryManagerLike {
  level: number;
  charging: boolean;
}

/** Step 3: read the battery now, or null when this device doesn't say. */
export async function readBattery(): Promise<BatteryReading | null> {
  if (typeof window === "undefined") return null;

  // 3a. Fully Kiosk (its interface returns numbers, or strings on some versions).
  const fully = (window as unknown as { fully?: FullyBattery }).fully;
  if (fully?.getBatteryLevel) {
    try {
      const level = Number(fully.getBatteryLevel());
      const plugged = fully.isPlugged ? String(fully.isPlugged()) === "true" : false;
      if (Number.isFinite(level) && level >= 0) return { percent: level, charging: plugged };
    } catch {
      // Interface switched off or failed: try the browser instead.
    }
  }

  // 3b. The browser's Battery Status API.
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> };
  if (nav.getBattery) {
    try {
      const b = await nav.getBattery();
      return { percent: b.level * 100, charging: b.charging };
    } catch {
      return null;
    }
  }
  return null;
}
