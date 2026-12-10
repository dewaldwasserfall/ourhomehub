/**
 * Finances: recognising merchants, finding fixed payments in a year of
 * history, the payday-to-payday month, and the "left this month" sum.
 */
import { describe, expect, it } from "vitest";
import {
  amountMatches,
  detectRecurring,
  dueDateInPeriod,
  merchantKey,
  monthPicture,
  payPeriod,
  type FinancePayment,
  type RecurringPayment,
  type StoredFinancePayment,
} from "../../src/lib/finances";

const dayOf = (iso: string) => iso.slice(0, 10);
let nextId = 1;
const out = (day: string, euros: number, merchant: string): FinancePayment => ({
  id: nextId++,
  createdAt: `${day}T09:00:00.000Z`,
  amountCents: -Math.round(euros * 100),
  merchant,
});

/** One payment on `day` of each month from `from` (YYYY-MM) for `count` months. */
function monthly(from: string, count: number, day: number, euros: number, merchant: string, jitter: number[] = []) {
  const [y, m] = from.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(Date.UTC(y, m - 1 + i, day + (jitter[i] ?? 0)));
    return out(date.toISOString().slice(0, 10), euros, merchant);
  });
}

describe("merchantKey", () => {
  it("gives one key for the forms one merchant comes in", () => {
    expect(merchantKey("NETFLIX.COM")).toBe("netflix");
    expect(merchantKey("Netflix International B.V.")).toBe("netflix");
    expect(merchantKey("Zilveren Kruis Achmea")).toBe("zilveren kruis achmea");
    expect(merchantKey("Énergie Direct")).toBe("energie direct");
    expect(merchantKey(null)).toBe("");
  });

  it("matches amounts within 20% or €5", () => {
    expect(amountMatches(-10400, 10000)).toBe(true);
    expect(amountMatches(-1450, 1000)).toBe(true); // €4.50 off a €10 bill
    expect(amountMatches(-13000, 10000)).toBe(false);
  });
});

describe("detectRecurring", () => {
  const today = "2026-12-10";

  it("finds monthly, quarterly and yearly bills and their usual day", () => {
    const history = [
      ...monthly("2025-12", 12, 1, 1450, "Woonstichting Breda", [0, 1, 0, -1]),
      ...monthly("2025-12", 12, 18, 17.99, "NETFLIX.COM"),
      out("2026-03-05", 240, "Gemeente Breda"),
      out("2026-06-05", 240, "Gemeente Breda"),
      out("2026-09-04", 240, "Gemeente Breda"),
      out("2026-12-05", 240, "Gemeente Breda"),
      out("2025-12-20", 89, "ANWB"),
      out("2026-12-08", 92, "ANWB"),
    ];
    const found = detectRecurring(history, today, dayOf);
    const by = Object.fromEntries(found.map((f) => [f.merchantKey, f]));

    expect(by["woonstichting breda"]).toMatchObject({ rhythm: "monthly", amountCents: 145000, expectedDay: 1 });
    expect(by["netflix"]).toMatchObject({ rhythm: "monthly", amountCents: 1799, expectedDay: 18, name: "NETFLIX.COM" });
    expect(by["gemeente breda"]).toMatchObject({ rhythm: "quarterly", amountCents: 24000, lastPaidOn: "2026-12-05" });
    expect(by["anwb"]).toMatchObject({ rhythm: "yearly", lastPaidOn: "2026-12-08" });
    // Biggest first.
    expect(found[0].merchantKey).toBe("woonstichting breda");
  });

  it("keeps two policies with one insurer apart", () => {
    const history = [...monthly("2026-05", 7, 1, 142, "Zilveren Kruis"), ...monthly("2026-05", 7, 1, 38.5, "Zilveren Kruis")];
    const found = detectRecurring(history, today, dayOf);
    expect(found.map((f) => f.amountCents).sort((a, b) => a - b)).toEqual([3850, 14200]);
    expect(new Set(found.map((f) => f.matchKey)).size).toBe(2);
  });

  it("ignores variable spending, one-offs, stopped bills and transfers to own accounts", () => {
    const groceries = Array.from({ length: 40 }, (_, i) =>
      out(new Date(Date.UTC(2026, 0, 3 + i * 8)).toISOString().slice(0, 10), 40 + (i % 7) * 23, "Albert Heijn"),
    );
    const stopped = monthly("2025-12", 6, 10, 9.99, "Spotify"); // last one in May
    const savings = monthly("2025-12", 12, 26, 500, "D. Wasserfall");
    const varying = [
      out("2026-08-02", 30, "Eneco"),
      out("2026-09-02", 120, "Eneco"),
      out("2026-10-02", 65, "Eneco"),
      out("2026-11-02", 140, "Eneco"),
    ];
    const found = detectRecurring(
      [...groceries, ...stopped, ...savings, ...varying, out("2026-07-01", 900, "Coolblue")],
      today,
      dayOf,
      ["D. Wasserfall"],
    );
    expect(found).toEqual([]);
  });

  it("ignores money coming in", () => {
    const salary = monthly("2026-01", 11, 25, 4000, "Damen Shipyards").map((p) => ({ ...p, amountCents: -p.amountCents }));
    expect(detectRecurring(salary, today, dayOf)).toEqual([]);
  });
});

describe("payPeriod and due dates", () => {
  it("runs payday to payday, either side of the 26th", () => {
    expect(payPeriod("2026-12-10", 26)).toEqual({ start: "2026-11-26", end: "2026-12-25", nextPayday: "2026-12-26" });
    expect(payPeriod("2026-12-27", 26)).toEqual({ start: "2026-12-26", end: "2027-01-25", nextPayday: "2027-01-26" });
  });

  it("places monthly days in the right month and quarterly / yearly from the last payment", () => {
    const period = payPeriod("2026-12-10", 26);
    expect(dueDateInPeriod({ rhythm: "monthly", expected_day: 1, last_paid_on: null }, period)).toBe("2026-12-01");
    expect(dueDateInPeriod({ rhythm: "monthly", expected_day: 28, last_paid_on: null }, period)).toBe("2026-11-28");
    expect(dueDateInPeriod({ rhythm: "quarterly", expected_day: 5, last_paid_on: "2026-09-15" }, period)).toBe("2026-12-15");
    expect(dueDateInPeriod({ rhythm: "quarterly", expected_day: 5, last_paid_on: "2026-11-30" }, period)).toBeNull();
    // Overdue from an earlier month: due now.
    expect(dueDateInPeriod({ rhythm: "yearly", expected_day: 5, last_paid_on: "2025-11-01" }, period)).toBe("2026-11-26");
    expect(dueDateInPeriod({ rhythm: "yearly", expected_day: 5, last_paid_on: null }, period)).toBeNull();
    // A short month: the 31st becomes the 28th of February.
    expect(dueDateInPeriod({ rhythm: "monthly", expected_day: 31, last_paid_on: null }, payPeriod("2027-02-10", 26))).toBe(
      "2027-01-31",
    );
    expect(dueDateInPeriod({ rhythm: "monthly", expected_day: 31, last_paid_on: null }, payPeriod("2027-03-10", 26))).toBe(
      "2027-02-28",
    );
  });
});

describe("monthPicture", () => {
  const rec = (over: Partial<RecurringPayment>): RecurringPayment => ({
    id: Math.random().toString(36),
    match_key: "x",
    merchant_key: "x",
    name: "X",
    amount_cents: 1000,
    rhythm: "monthly",
    expected_day: 1,
    last_paid_on: null,
    status: "confirmed",
    source: "detected",
    ...over,
  });
  const paidOut = (id: number, day: string, cents: number, key: string): StoredFinancePayment => ({
    id,
    created_at: `${day}T08:00:00Z`,
    amount_cents: -cents,
    merchant: key,
    merchant_key: key,
  });

  it("takes what's still to come off the balance", () => {
    const recurring = [
      rec({ name: "Rent", merchant_key: "rent", amount_cents: 145000, expected_day: 1 }),
      rec({ name: "Netflix", merchant_key: "netflix", amount_cents: 1799, expected_day: 18 }),
      rec({ name: "Insurance", merchant_key: "ins", amount_cents: 14200, expected_day: 20 }),
      rec({ name: "Suggested only", merchant_key: "sugg", amount_cents: 5000, status: "suggested" }),
      rec({ name: "Dismissed", merchant_key: "dis", amount_cents: 5000, status: "dismissed" }),
      rec({
        name: "Yearly, not this month",
        merchant_key: "year",
        amount_cents: 9000,
        rhythm: "yearly",
        last_paid_on: "2026-06-01",
      }),
    ];
    const payments = [paidOut(1, "2026-12-01", 145000, "rent"), paidOut(2, "2026-11-20", 1799, "netflix")];
    const picture = monthPicture(recurring, payments, 300000, "2026-12-10", 26, dayOf);

    expect(picture.paid.map((l) => l.recurring.name)).toEqual(["Rent"]);
    expect(picture.outstanding.map((l) => [l.recurring.name, l.dueOn])).toEqual([
      ["Netflix", "2026-12-18"],
      ["Insurance", "2026-12-20"],
    ]);
    expect(picture.outstandingCents).toBe(1799 + 14200);
    expect(picture.leftCents).toBe(300000 - 1799 - 14200);
    expect(picture.daysToPayday).toBe(16);
  });

  it("marks a bill late when its day has passed without a payment", () => {
    const picture = monthPicture(
      [rec({ name: "Gym", merchant_key: "gym", expected_day: 1 })],
      [],
      10000,
      "2026-12-10",
      26,
      dayOf,
    );
    expect(picture.outstanding[0]).toMatchObject({ dueOn: "2026-12-01", late: true });
  });

  it("matches one payment to one bill only", () => {
    const recurring = [
      rec({ name: "Policy A", merchant_key: "ins", amount_cents: 14200 }),
      rec({ name: "Policy B", merchant_key: "ins", amount_cents: 14000 }),
    ];
    const picture = monthPicture(recurring, [paidOut(9, "2026-12-01", 14200, "ins")], 50000, "2026-12-10", 26, dayOf);
    expect(picture.paid).toHaveLength(1);
    expect(picture.outstanding).toHaveLength(1);
  });
});
