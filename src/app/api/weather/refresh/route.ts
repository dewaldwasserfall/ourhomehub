/**
 * POST /api/weather/refresh   (adults, right after setting the location)
 *
 * Fetches the household's weather now instead of waiting for the next cron
 * run (up to 5 minutes). The location itself is saved by the browser
 * (households update, adults only), so this only reads it.
 */
import { NextResponse } from "next/server";
import { getCaller, jsonError } from "@/lib/calendar/caller";
import { refreshWeather } from "@/lib/weather/fetch";

export const runtime = "nodejs";

export async function POST() {
  // Step 1: an adult in the household.
  const result = await getCaller({ adultOnly: true });
  if (!result.ok) return result.response;

  // Step 2: fetch and save (the board updates live from the saved row).
  try {
    const ok = await refreshWeather(result.caller.householdId);
    return NextResponse.json({ ok });
  } catch (err) {
    console.error("[weather] refresh failed", err);
    return jsonError(502, "refresh_failed", "Couldn't fetch the weather right now. It will try again in a few minutes.");
  }
}
