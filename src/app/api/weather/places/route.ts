/**
 * GET /api/weather/places?q=Breda   (adults, for Household → Weather)
 *
 * Place search for the weather location, through Open-Meteo's free geocoding.
 * Proxied here so the browser doesn't talk to a third party directly.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getCaller, jsonError } from "@/lib/calendar/caller";
import { searchPlaces } from "@/lib/weather/fetch";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  // Step 1: an adult in the household.
  const result = await getCaller({ adultOnly: true });
  if (!result.ok) return result.response;

  // Step 2: search (short queries return nothing).
  const q = (request.nextUrl.searchParams.get("q") ?? "").slice(0, 80);
  try {
    return NextResponse.json({ places: await searchPlaces(q) });
  } catch (err) {
    console.error("[weather] place search failed", err);
    return jsonError(502, "search_failed", "Couldn't search places right now. Try again in a minute.");
  }
}
