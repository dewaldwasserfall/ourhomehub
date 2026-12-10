/**
 * Finances: pure logic for the owner's private money view. No I/O, so every
 * rule here is unit-tested (tests/unit/finances.test.ts).
 *
 *   1. merchantKey():       one name for "NETFLIX.COM" and "Netflix International B.V."
 *   2. detectRecurring():   fixed payments from 13 months of history
 *   3. payPeriod():         this money month, payday to payday
 *   4. monthPicture():      what's paid, what's still to come, and what's left
 *
 * "Fixed" means a payment that leaves on a steady rhythm for a steady amount:
 * rent, insurance, subscriptions. Groceries and other variable spending are
 * deliberately not counted.
 */
import { addDays, daysBetweenKeys } from "./calendar/time";
import { budgetPeriod } from "./budget";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

/** A payment as the server reads it from bunq (negative = money out). */
export interface FinancePayment {
  id: number;
  createdAt: string; // ISO instant
  amountCents: number;
  merchant: string | null;
}

export type Rhythm = "monthly" | "quarterly" | "yearly";

/** A fixed payment found in the history (the server stores these as suggestions). */
export interface DetectedRecurring {
  matchKey: string;
  merchantKey: string;
  name: string;
  amountCents: number; // typical amount out, positive
  rhythm: Rhythm;
  expectedDay: number;
  lastPaidOn: string; // YYYY-MM-DD
  occurrences: number;
}

/** A stored fixed payment, as the screen reads it. */
export interface RecurringPayment {
  id: string;
  match_key: string;
  merchant_key: string;
  name: string;
  amount_cents: number;
  rhythm: Rhythm;
  expected_day: number;
  last_paid_on: string | null;
  status: "suggested" | "confirmed" | "dismissed";
  source: "detected" | "manual";
}

/** A stored payment, as the screen reads it. */
export interface StoredFinancePayment {
  id: number;
  created_at: string;
  amount_cents: number;
  merchant: string | null;
  merchant_key: string;
}

// -----------------------------------------------------------------------------
// Step 1: recognising the same merchant
// -----------------------------------------------------------------------------

/** Words that say nothing about who the merchant is. */
const NOISE = new Set([
  "bv",
  "b",
  "v",
  "nv",
  "vof",
  "by",
  "via",
  "the",
  "ltd",
  "gmbh",
  "inc",
  "sa",
  "international",
  "nederland",
  "com",
  "nl",
]);

/**
 * A stable key for a counterparty name: lower case, letters and digits only,
 * legal-form and payment-processor words dropped, first three words kept.
 * "NETFLIX.COM" and "Netflix International B.V." are both "netflix".
 */
export function merchantKey(name: string | null): string {
  const words = (name ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !NOISE.has(w));
  return words.slice(0, 3).join(" ");
}

/** The key that keeps two fixed payments to one merchant apart: name + whole euros. */
export function matchKeyFor(merchantKeyValue: string, amountCents: number): string {
  return `${merchantKeyValue}:${Math.round(Math.abs(amountCents) / 100)}`;
}

/** Does a payment of this size count as this fixed payment? Within 20% or €5. */
export function amountMatches(paidCents: number, typicalCents: number): boolean {
  const diff = Math.abs(Math.abs(paidCents) - typicalCents);
  return diff <= Math.max(typicalCents * 0.2, 500);
}

// -----------------------------------------------------------------------------
// Step 2: finding fixed payments
// -----------------------------------------------------------------------------

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

/** Each rhythm: the gap it expects, how far a gap may wander, and how many payments prove it. */
const RHYTHMS: Array<{ rhythm: Rhythm; days: number; slack: number; minCount: number }> = [
  { rhythm: "monthly", days: 30.4, slack: 6, minCount: 3 },
  { rhythm: "quarterly", days: 91.3, slack: 12, minCount: 2 },
  { rhythm: "yearly", days: 365, slack: 20, minCount: 2 },
];

/**
 * Fixed payments in a history of money out.
 *
 *   * `dayOf` turns an instant into a household day (YYYY-MM-DD)
 *   * `ownNames` are the account holder's names: transfers to their own
 *     accounts (savings, the groceries account) are not bills
 *
 * Per merchant, payments are split into amount groups (so two policies with
 * one insurer stay apart); a group is fixed when its gaps match a rhythm,
 * its amounts are steady, and it's still going (seen within 1.5 gaps).
 */
export function detectRecurring(
  payments: FinancePayment[],
  today: string,
  dayOf: (iso: string) => string,
  ownNames: string[] = [],
): DetectedRecurring[] {
  const own = new Set(ownNames.map(merchantKey).filter(Boolean));

  // Step 2a: money out, to someone else, grouped by merchant.
  const byMerchant = new Map<string, Array<{ day: string; cents: number; name: string }>>();
  for (const p of payments) {
    if (p.amountCents >= 0) continue;
    const key = merchantKey(p.merchant);
    if (!key || own.has(key)) continue;
    const list = byMerchant.get(key) ?? [];
    list.push({ day: dayOf(p.createdAt), cents: -p.amountCents, name: (p.merchant ?? "").trim() });
    byMerchant.set(key, list);
  }

  const found: DetectedRecurring[] = [];
  for (const [key, list] of byMerchant) {
    // Step 2b: split by amount: each payment joins the first group whose
    //          typical amount it matches, or starts a new one.
    const groups: Array<typeof list> = [];
    for (const item of [...list].sort((a, b) => a.cents - b.cents)) {
      const group = groups.find((g) => amountMatches(item.cents, median(g.map((x) => x.cents))));
      if (group) group.push(item);
      else groups.push([item]);
    }

    for (const group of groups) {
      // Step 2c: one payment per day at most, in date order, and the gaps between them.
      const days = [...new Set(group.map((g) => g.day))].sort();
      if (days.length < 2) continue;
      const gaps = days.slice(1).map((d, i) => daysBetweenKeys(days[i], d));
      const gap = median(gaps);

      // Step 2d: which rhythm (if any), with enough payments and steady gaps.
      const rule = RHYTHMS.find((r) => Math.abs(gap - r.days) <= r.slack);
      if (!rule || days.length < rule.minCount) continue;
      const steady = gaps.filter((g) => Math.abs(g - rule.days) <= rule.slack).length;
      if (steady < Math.ceil(gaps.length * 0.75)) continue;

      // Step 2e: still going? The last one within 1.5 gaps of today.
      const lastPaidOn = days[days.length - 1];
      if (daysBetweenKeys(lastPaidOn, today) > rule.days * 1.5) continue;

      // Step 2f: steady amounts (every one within 20% / €5 of the typical).
      const typical = median(group.map((g) => g.cents));
      if (!group.every((g) => amountMatches(g.cents, typical))) continue;

      // Step 2g: the usual day of the month, and the latest name bunq gave.
      const expectedDay = median(days.map((d) => Number(d.slice(8, 10))));
      const latest = group.reduce((a, b) => (b.day > a.day ? b : a));
      found.push({
        matchKey: matchKeyFor(key, typical),
        merchantKey: key,
        name: latest.name || key,
        amountCents: typical,
        rhythm: rule.rhythm,
        expectedDay,
        lastPaidOn,
        occurrences: days.length,
      });
    }
  }

  // Biggest first: the ones that matter most for the month.
  return found.sort((a, b) => b.amountCents - a.amountCents);
}

// -----------------------------------------------------------------------------
// Step 3: the money month
// -----------------------------------------------------------------------------

export interface PayPeriod {
  start: string; // payday this month (or last month, before payday)
  end: string; // the day before the next payday
  nextPayday: string;
}

/** Payday to payday (same rules as the grocery budget month). */
export function payPeriod(today: string, payday: number): PayPeriod {
  const p = budgetPeriod(today, payday);
  return { start: p.start, end: p.end, nextPayday: addDays(p.end, 1) };
}

/** A date with this day of the month, inside the period (clamped to short months). */
function dayInPeriod(period: PayPeriod, day: number): string {
  // The period spans two calendar months; days from payday on fall in the first.
  const [sy, sm, sd] = period.start.split("-").map(Number);
  const inFirst = day >= sd;
  const year = inFirst ? sy : sm === 12 ? sy + 1 : sy;
  const month = inFirst ? sm : (sm % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const d = Math.min(day, last);
  return `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Add whole months to a date, keeping the day where the month allows. */
function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/**
 * When a fixed payment is due in this period, or null if it isn't.
 *   * monthly: its usual day of the month
 *   * quarterly / yearly: 3 or 12 months after the last one; if that date
 *     has already gone by without a payment, it counts as due now (late)
 *   * quarterly / yearly with no payment on record: not counted
 */
export function dueDateInPeriod(
  r: Pick<RecurringPayment, "rhythm" | "expected_day" | "last_paid_on">,
  period: PayPeriod,
): string | null {
  if (r.rhythm === "monthly") return dayInPeriod(period, r.expected_day);
  if (!r.last_paid_on) return null;
  const next = addMonths(r.last_paid_on, r.rhythm === "quarterly" ? 3 : 12);
  if (next > period.end) return null;
  return next < period.start ? period.start : next;
}

// -----------------------------------------------------------------------------
// Step 4: this month's picture
// -----------------------------------------------------------------------------

export interface MonthLine {
  recurring: RecurringPayment;
  dueOn: string;
  /** Paid: the matching payment's day and amount. */
  paidOn?: string;
  paidCents?: number;
  /** Not paid yet, and its day has passed (bunq may just be late). */
  late?: boolean;
}

export interface MonthPicture {
  period: PayPeriod;
  balanceCents: number;
  /** Fixed payments still to leave before payday. */
  outstanding: MonthLine[];
  outstandingCents: number;
  /** Fixed payments already gone this period. */
  paid: MonthLine[];
  paidCents: number;
  /** The balance minus what's still to come: the actual cash left. */
  leftCents: number;
  daysToPayday: number;
}

/**
 * Balance, minus every confirmed fixed payment due this period that hasn't
 * left yet. A payment counts as paid when one to the same merchant, of a
 * matching amount, left this period.
 */
export function monthPicture(
  recurring: RecurringPayment[],
  payments: StoredFinancePayment[],
  balanceCents: number,
  today: string,
  payday: number,
  dayOf: (iso: string) => string,
): MonthPicture {
  const period = payPeriod(today, payday);

  // Step 4a: this period's money out, by merchant.
  const outThisPeriod = payments
    .map((p) => ({ ...p, day: dayOf(p.created_at) }))
    .filter((p) => p.amount_cents < 0 && p.day >= period.start && p.day <= period.end);

  const outstanding: MonthLine[] = [];
  const paid: MonthLine[] = [];
  const used = new Set<number>();

  // Step 4b: each confirmed fixed payment due this period: paid, or still to come.
  for (const r of recurring.filter((x) => x.status === "confirmed")) {
    const dueOn = dueDateInPeriod(r, period);
    const match = outThisPeriod.find(
      (p) => !used.has(p.id) && p.merchant_key === r.merchant_key && amountMatches(p.amount_cents, r.amount_cents),
    );
    if (match) {
      used.add(match.id);
      paid.push({ recurring: r, dueOn: dueOn ?? match.day, paidOn: match.day, paidCents: -match.amount_cents });
      continue;
    }
    if (!dueOn) continue; // quarterly / yearly not due this period
    outstanding.push({ recurring: r, dueOn, late: dueOn < today });
  }

  outstanding.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  paid.sort((a, b) => (b.paidOn ?? "").localeCompare(a.paidOn ?? ""));
  const outstandingCents = outstanding.reduce((sum, l) => sum + l.recurring.amount_cents, 0);
  const paidCents = paid.reduce((sum, l) => sum + (l.paidCents ?? 0), 0);

  return {
    period,
    balanceCents,
    outstanding,
    outstandingCents,
    paid,
    paidCents,
    leftCents: balanceCents - outstandingCents,
    daysToPayday: daysBetweenKeys(today, period.nextPayday),
  };
}
