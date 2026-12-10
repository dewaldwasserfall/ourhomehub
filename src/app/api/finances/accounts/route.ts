/**
 * GET /api/finances/accounts
 *
 * The owner's active bunq accounts, to choose the main account for Finances.
 * Owner only, and only with their own bunq connection.
 */
import { NextResponse } from "next/server";
import { listAccounts } from "@/lib/bunq/api";
import { getFinanceCaller } from "@/lib/bunq/finance-caller";
import { sessionFor } from "@/lib/bunq/sync";
import { jsonError } from "@/lib/calendar/caller";

export const runtime = "nodejs";

export async function GET() {
  const result = await getFinanceCaller();
  if (!result.ok) return result.response;
  try {
    const accounts = await listAccounts(await sessionFor(result.caller.householdId));
    // Step 1: just what the chooser shows (no IBANs needed).
    return NextResponse.json({ accounts: accounts.map((a) => ({ id: a.id, label: a.label, balanceCents: a.balanceCents })) });
  } catch (err) {
    console.error("[finances] accounts failed", err);
    return jsonError(502, "bunq_failed", "Couldn't reach bunq. Try again, or connect bunq again.");
  }
}
