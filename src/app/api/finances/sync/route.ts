/**
 * POST /api/finances/sync   { scan?: boolean }
 *
 * "Update now" on Finances, or "Scan again" for fixed payments (13 months).
 * Owner only, own bunq only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getFinanceCaller } from "@/lib/bunq/finance-caller";
import { syncFinances } from "@/lib/bunq/finance-sync";
import { jsonError } from "@/lib/calendar/caller";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const result = await getFinanceCaller();
  if (!result.ok) return result.response;
  const body = (await request.json().catch(() => ({}))) as { scan?: unknown };
  try {
    return NextResponse.json({ stored: await syncFinances(result.caller.memberId, { scan: body.scan === true }) });
  } catch {
    return jsonError(502, "bunq_failed", "Couldn't update from bunq. Try again in a moment.");
  }
}
