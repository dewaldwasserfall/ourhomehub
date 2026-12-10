/**
 * The board's battery indicator: quiet when fine, amber when low, red when
 * nearly empty, never a warning while charging.
 */
import { describe, expect, it } from "vitest";
import { batteryLook } from "../../src/lib/board-battery";

describe("batteryLook", () => {
  it("stays quiet above 20%", () => {
    expect(batteryLook({ percent: 64, charging: false })).toEqual({ tone: "ok", label: "Battery 64%", fill: 0.64 });
  });

  it("warns at 20% and 10%", () => {
    expect(batteryLook({ percent: 20, charging: false }).tone).toBe("low");
    expect(batteryLook({ percent: 11, charging: false }).tone).toBe("low");
    expect(batteryLook({ percent: 10, charging: false }).tone).toBe("critical");
    expect(batteryLook({ percent: 3, charging: false }).tone).toBe("critical");
  });

  it("never warns while charging", () => {
    expect(batteryLook({ percent: 5, charging: true })).toEqual({ tone: "charging", label: "Battery 5%, charging", fill: 0.05 });
  });

  it("rounds and clamps odd readings", () => {
    expect(batteryLook({ percent: 57.6, charging: false }).label).toBe("Battery 58%");
    expect(batteryLook({ percent: 140, charging: false }).fill).toBe(1);
    expect(batteryLook({ percent: -3, charging: false }).fill).toBe(0);
  });
});
