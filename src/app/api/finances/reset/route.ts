/**
 * POST /api/finances/reset
 *
 * "Remove my finance data": deletes the caller's Finances settings, every
 * copied payment and their list of fixed payments. bunq itself stays
 * connected (the grocery budget uses it). Owner only.
 */
import { NextResponse } from "next/server";
import { getFinanceCaller } from "@/lib/bunq/finance-caller";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

export async function POST() {
  const result = await getFinanceCaller({ needConnection: false });
  if (!result.ok) return result.response;
  // Step 1: payments and fixed payments go with the settings row (on delete cascade).
  const { error } = await getSupabaseAdminClient().from("finance_settings").delete().eq("member_id", result.caller.memberId);
  if (error)
    return NextResponse.json({ error: "reset_failed", message: "Couldn't remove the data. Try again." }, { status: 500 });
  return NextResponse.json({ removed: true });
}
