/**
 * POST /api/finances/setup   { accountId: number, payday?: number }
 *
 * Choose (or change) the account Finances reads, then run the first sync,
 * which scans 13 months for fixed payments. Owner only, own bunq only.
 */
import { NextResponse, type NextRequest } from "next/server";
import { listAccounts } from "@/lib/bunq/api";
import { getFinanceCaller } from "@/lib/bunq/finance-caller";
import { syncFinances } from "@/lib/bunq/finance-sync";
import { sessionFor } from "@/lib/bunq/sync";
import { jsonError } from "@/lib/calendar/caller";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const result = await getFinanceCaller();
  if (!result.ok) return result.response;
  const { householdId, memberId } = result.caller;

  // Step 1: a sensible request.
  const body = (await request.json().catch(() => ({}))) as { accountId?: unknown; payday?: unknown };
  const accountId = Number(body.accountId);
  const payday = body.payday === undefined ? 26 : Number(body.payday);
  if (!Number.isInteger(accountId) || !Number.isInteger(payday) || payday < 1 || payday > 28) {
    return jsonError(400, "bad_request", "Choose an account and a payday between 1 and 28.");
  }

  try {
    // Step 2: the account must be one of the caller's own active accounts.
    const account = (await listAccounts(await sessionFor(householdId))).find((a) => a.id === accountId);
    if (!account) return jsonError(404, "account_not_found", "That account isn't in your bunq.");

    // Step 3: save. A different account starts over: its payments, and a fresh scan.
    const admin = getSupabaseAdminClient();
    const { data: before } = await admin
      .from("finance_settings")
      .select("account_id")
      .eq("member_id", memberId)
      .maybeSingle<{ account_id: number | null }>();
    const changed = before?.account_id !== accountId;
    if (changed) await admin.from("finance_payments").delete().eq("member_id", memberId);
    const { error } = await admin.from("finance_settings").upsert({
      member_id: memberId,
      household_id: householdId,
      account_id: accountId,
      account_label: account.label,
      balance_cents: account.balanceCents,
      payday,
      ...(changed ? { scanned_at: null } : {}),
    });
    if (error) throw new Error(error.message);

    // Step 4: the first sync (and scan) right away.
    const stored = await syncFinances(memberId, { scan: changed });
    return NextResponse.json({ stored });
  } catch (err) {
    console.error("[finances] setup failed", err);
    return jsonError(502, "bunq_failed", "Couldn't read from bunq. Try again in a moment.");
  }
}
