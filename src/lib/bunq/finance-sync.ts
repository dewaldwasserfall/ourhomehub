/**
 * Copy the owner's main bunq account into Finances, and find fixed payments.
 * SERVER ONLY (service-role client, Vault credentials).
 *
 *   * every run: the balance, and payments of the last ~100 days (older ones
 *     are deleted, so at most about three months are ever kept)
 *   * the first run, and "Scan again": 13 months of payments are read once to
 *     find fixed payments; only the last ~100 days of them are stored
 *
 * Uses the household's bunq connection, but only when the member asking is
 * the one who connected it: Finances can only ever show your own bank.
 * All bunq calls go through the allowlist in ./api.ts (read-only).
 */
import { dateKey } from "../calendar/time";
import { amountMatches, detectRecurring, merchantKey, type FinancePayment } from "../finances";
import { getSupabaseAdminClient } from "../supabase/admin";
import { BunqError, listAccounts, listPayments } from "./api";
import { sessionFor } from "./sync";

const DAY_MS = 86_400_000;
/** How much detail is kept: enough for this pay month and the two before it. */
const KEEP_DAYS = 100;
/** How far back the scan looks: a year plus a month, so yearly bills show twice. */
const SCAN_DAYS = 400;

interface SettingsRow {
  member_id: string;
  household_id: string;
  account_id: number | null;
  scanned_at: string | null;
}

/** Step 1: is the household's bunq connection this member's own? */
export async function connectionIsMine(householdId: string, memberId: string): Promise<boolean> {
  const { data } = await getSupabaseAdminClient()
    .from("bunq_connections")
    .select("connected_by")
    .eq("household_id", householdId)
    .maybeSingle<{ connected_by: string | null }>();
  return !!data && data.connected_by === memberId;
}

/**
 * Step 2: sync one member's Finances. `scan` forces the 13-month search for
 * fixed payments (it also runs automatically the first time).
 * Returns the number of payments stored.
 */
export async function syncFinances(memberId: string, opts: { scan?: boolean } = {}): Promise<number> {
  const admin = getSupabaseAdminClient();
  const { data: settings } = await admin
    .from("finance_settings")
    .select("member_id, household_id, account_id, scanned_at")
    .eq("member_id", memberId)
    .maybeSingle<SettingsRow>();
  if (!settings?.account_id) return 0; // not set up, or bunq was disconnected

  try {
    // 2a. Only with the member's own bunq connection.
    if (!(await connectionIsMine(settings.household_id, memberId))) {
      throw new BunqError("bunq is connected by someone else in the household. Finances only reads your own bunq.", 403);
    }
    const { data: household } = await admin
      .from("households")
      .select("timezone")
      .eq("id", settings.household_id)
      .single<{ timezone: string }>();
    const timeZone = household?.timezone ?? "Europe/Amsterdam";
    const dayOf = (iso: string) => dateKey(new Date(iso), timeZone);
    const today = dateKey(new Date(), timeZone);

    // 2b. Read from bunq: the balance, and payments back to the scan or keep window.
    const scan = opts.scan || !settings.scanned_at;
    const keepSince = new Date(Date.now() - KEEP_DAYS * DAY_MS).toISOString();
    const readSince = scan ? new Date(Date.now() - SCAN_DAYS * DAY_MS).toISOString() : keepSince;
    const session = await sessionFor(settings.household_id);
    const [payments, accounts] = await Promise.all([
      listPayments(session, settings.account_id, readSince),
      listAccounts(session),
    ]);
    const account = accounts.find((a) => a.id === settings.account_id);
    if (!account) throw new BunqError("The chosen bunq account isn't there any more. Choose it again in Finances settings.", 404);

    // 2c. Store only what's needed: date, amount and merchant name. No
    //     descriptions, no IBANs. Upsert by bunq id; then forget anything older.
    const rows = payments
      .filter((p) => p.createdAt >= keepSince)
      .map((p) => ({
        id: p.id,
        member_id: memberId,
        created_at: p.createdAt,
        amount_cents: p.amountCents,
        merchant: p.counterparty,
        merchant_key: merchantKey(p.counterparty),
      }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await admin.from("finance_payments").upsert(rows.slice(i, i + 500));
      if (error) throw new Error(error.message);
    }
    await admin.from("finance_payments").delete().eq("member_id", memberId).lt("created_at", keepSince);

    // 2d. The scan: suggest fixed payments not seen before; refresh the details
    //     of ones still only suggested. Confirmed and dismissed keep their status.
    if (scan) {
      const history: FinancePayment[] = payments.map((p) => ({
        id: p.id,
        createdAt: p.createdAt,
        amountCents: p.amountCents,
        merchant: p.counterparty,
      }));
      const found = detectRecurring(history, today, dayOf, session.holderNames);
      const { data: existing } = await admin.from("recurring_payments").select("id, match_key, status").eq("member_id", memberId);
      const byKey = new Map((existing ?? []).map((r: { id: string; match_key: string; status: string }) => [r.match_key, r]));
      for (const f of found) {
        const known = byKey.get(f.matchKey);
        const details = {
          name: f.name.slice(0, 80),
          amount_cents: f.amountCents,
          rhythm: f.rhythm,
          expected_day: f.expectedDay,
          last_paid_on: f.lastPaidOn,
        };
        if (!known) {
          await admin
            .from("recurring_payments")
            .insert({
              member_id: memberId,
              match_key: f.matchKey,
              merchant_key: f.merchantKey,
              status: "suggested",
              source: "detected",
              ...details,
            });
        } else if (known.status === "suggested") {
          await admin.from("recurring_payments").update(details).eq("id", known.id);
        }
      }
    }

    // 2e. Keep "last paid" current for every fixed payment (quarterly and
    //     yearly ones count on from it).
    const { data: recurring } = await admin
      .from("recurring_payments")
      .select("id, merchant_key, amount_cents, last_paid_on")
      .eq("member_id", memberId);
    for (const r of (recurring ?? []) as Array<{
      id: string;
      merchant_key: string;
      amount_cents: number;
      last_paid_on: string | null;
    }>) {
      const latest = payments
        .filter(
          (p) =>
            p.amountCents < 0 && merchantKey(p.counterparty) === r.merchant_key && amountMatches(p.amountCents, r.amount_cents),
        )
        .map((p) => dayOf(p.createdAt))
        .sort()
        .pop();
      if (latest && (!r.last_paid_on || latest > r.last_paid_on)) {
        await admin.from("recurring_payments").update({ last_paid_on: latest }).eq("id", r.id);
      }
    }

    // 2f. The balance and a clean bill of health.
    await admin
      .from("finance_settings")
      .update({
        balance_cents: account.balanceCents,
        account_label: account.label,
        last_synced_at: new Date().toISOString(),
        status: "active",
        last_error: null,
        ...(scan ? { scanned_at: new Date().toISOString() } : {}),
      })
      .eq("member_id", memberId);
    return rows.length;
  } catch (err) {
    // 2g. Record the problem for the Finances screen.
    const status = err instanceof BunqError ? err.status : 0;
    const message =
      status === 401
        ? "bunq no longer accepts HomeHub's access. Connect bunq again in Groceries budget settings."
        : String(err instanceof Error ? err.message : err).slice(0, 300);
    await admin.from("finance_settings").update({ status: "error", last_error: message }).eq("member_id", memberId);
    throw err;
  }
}

/** Step 3: for the 5-minute job: members not synced in the last hour. */
export async function syncStaleFinances(maxAgeMinutes = 60): Promise<number> {
  const admin = getSupabaseAdminClient();
  const cutoff = new Date(Date.now() - maxAgeMinutes * 60_000).toISOString();
  const { data } = await admin
    .from("finance_settings")
    .select("member_id")
    .not("account_id", "is", null)
    .or(`last_synced_at.is.null,last_synced_at.lt.${cutoff}`);
  let synced = 0;
  for (const { member_id } of (data ?? []) as Array<{ member_id: string }>) {
    try {
      await syncFinances(member_id);
      synced++;
    } catch (err) {
      console.error("[finances] sync failed", member_id, err);
    }
  }
  return synced;
}
