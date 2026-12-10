/**
 * Who may use Finances: the household owner, and only with a bunq connection
 * they made themselves. SERVER ONLY. Shared by the /api/finances routes.
 */
import { getCaller, jsonError, type Caller } from "../calendar/caller";
import { connectionIsMine } from "./finance-sync";
import type { NextResponse } from "next/server";

export async function getFinanceCaller(
  opts: { needConnection?: boolean } = { needConnection: true },
): Promise<{ ok: true; caller: Caller } | { ok: false; response: NextResponse }> {
  // Step 1: signed in, in the household, and the owner.
  const result = await getCaller();
  if (!result.ok) return result;
  if (!result.caller.isOwner)
    return { ok: false, response: jsonError(403, "owner_only", "Finances is only for the household owner.") };

  // Step 2: the bunq connection must be theirs (Finances never reads anyone else's bank).
  if (opts.needConnection && !(await connectionIsMine(result.caller.householdId, result.caller.memberId))) {
    return {
      ok: false,
      response: jsonError(409, "bunq_not_yours", "Connect your own bunq first, in Groceries budget settings."),
    };
  }
  return result;
}
