/**
 * Finances: the owner's own main bank account, for their eyes only.
 *
 *   * left this month: the balance minus fixed payments still to leave
 *     before payday (rent, insurance, subscriptions; not groceries)
 *   * still to pay, and already paid, this pay month
 *   * fixed payments found in the last 13 months to confirm or dismiss, and
 *     ones added by hand
 *   * settings: the account, payday, scan again, remove my data
 *
 * Only the owner sees the link to this screen (canUseFinances); the database
 * returns nothing to anyone else, so even typing the address shows nothing.
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { useHousehold } from "@/components/household-context";
import { RefreshIcon } from "@/components/icons";
import { Navbar } from "@/components/navbar";
import { Sheet } from "@/components/sheet";
import { useToast } from "@/components/toast";
import { euros, merchantName } from "@/lib/budget";
import { calendarApi } from "@/lib/calendar/use-calendar";
import { matchKeyFor, merchantKey, type MonthLine, type RecurringPayment, type Rhythm } from "@/lib/finances";
import { describeDay } from "@/lib/plan";
import { canUseFinances } from "@/lib/roles";
import { useFinances } from "@/lib/use-finances";

const dayMonth = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const short = (d: string) => dayMonth.format(new Date(`${d}T12:00:00Z`));
const RHYTHM_LABEL: Record<Rhythm, string> = { monthly: "Monthly", quarterly: "Every 3 months", yearly: "Yearly" };
const HIDE_KEY = "hh-finances-hide-amounts";

interface AccountOption {
  id: number;
  label: string;
  balanceCents: number;
}

export default function FinancesPage() {
  const { household, me } = useHousehold();
  const allowed = canUseFinances(me);
  const fin = useFinances(household.timezone, allowed);
  const { settings, picture, recurring, today } = fin;
  const toast = useToast();
  const [busy, setBusy] = useState<"" | "sync" | "scan" | "setup">("");
  const [adding, setAdding] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  // Step 1: amounts can be blurred on this device (for a shared screen).
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDE_KEY) === "1");
    } catch {
      // Storage unavailable: show amounts.
    }
  }, []);
  const toggleHidden = () => {
    setHidden(!hidden);
    try {
      localStorage.setItem(HIDE_KEY, hidden ? "0" : "1");
    } catch {
      // Not remembered; fine.
    }
  };
  const money = (cents: number) => (hidden ? "€ •••" : euros(cents));

  // Step 2: talking to the server (bunq reads happen there, never here).
  async function sync(scan = false) {
    setBusy(scan ? "scan" : "sync");
    const r = await calendarApi("/api/finances/sync", "POST", { scan });
    setBusy("");
    if (!r.ok) toast.show(r.message ?? "Couldn't update from bunq.");
    else if (scan) toast.show("Scanned the last 13 months");
    await fin.reload();
  }

  // Step 2b: on open, refresh if our copy is more than 15 minutes old.
  const staleChecked = useRef(false);
  useEffect(() => {
    if (staleChecked.current || !settings?.account_id) return;
    staleChecked.current = true;
    const age = settings.last_synced_at ? Date.now() - new Date(settings.last_synced_at).getTime() : Infinity;
    if (age > 15 * 60_000) calendarApi("/api/finances/sync", "POST", {}).then(() => fin.reload());
  }, [settings, fin]);

  // Step 3: not for anyone but the owner.
  if (!allowed) {
    return (
      <main className="screen">
        <Navbar title="Finances" />
        <div className="group empty">
          <span className="empty__title">Not available</span>
          Finances is private to the household owner.
        </div>
      </main>
    );
  }

  const suggestions = recurring.filter((r) => r.status === "suggested");
  const confirmed = recurring.filter((r) => r.status === "confirmed");
  const dismissed = recurring.filter((r) => r.status === "dismissed");

  return (
    <main className="screen">
      <Navbar
        title="Finances"
        subtitle={picture ? `Payday ${short(picture.period.nextPayday)}` : undefined}
        trailing={
          <>
            {settings?.account_id && (
              <button
                type="button"
                className="nav-button nav-button--icon"
                aria-label="Update from bunq"
                onClick={() => sync()}
                disabled={!!busy}
              >
                <RefreshIcon size={21} style={busy === "sync" ? { animation: "spin 0.8s linear infinite" } : undefined} />
              </button>
            )}
            {settings && (
              <button type="button" className="nav-button" onClick={() => setShowSettings(!showSettings)}>
                {showSettings ? "Done" : "Settings"}
              </button>
            )}
          </>
        }
      />

      {/* Step 4: first time: choose the account */}
      {!fin.loading && (!settings?.account_id || showSettings) && (
        <Setup
          current={settings?.account_id ?? null}
          payday={settings?.payday ?? 26}
          busy={busy === "setup"}
          onSave={async (accountId, payday) => {
            setBusy("setup");
            const r = await calendarApi("/api/finances/setup", "POST", { accountId, payday });
            setBusy("");
            if (!r.ok) toast.show(r.message ?? "Couldn't set up Finances.");
            else setShowSettings(false);
            await fin.reload();
          }}
        />
      )}

      {settings?.status === "error" && settings.last_error && (
        <section className="section">
          <div className="notice">{settings.last_error}</div>
        </section>
      )}

      {/* Step 5: this month */}
      {picture && !showSettings && (
        <>
          <section className="section">
            <div className="group budget-hero">
              <div className="budget-hero__numbers">
                <span className={`budget-hero__spent ${picture.leftCents < 0 ? "due--overdue" : ""}`}>
                  {money(picture.leftCents)}
                </span>
                <span className="budget-hero__of">left until payday</span>
              </div>
              <div className="budget-hero__meta">
                <span>
                  {picture.daysToPayday} {picture.daysToPayday === 1 ? "day" : "days"} to go
                </span>
                <button type="button" className="section__header-action" onClick={toggleHidden}>
                  {hidden ? "Show amounts" : "Hide amounts"}
                </button>
              </div>
            </div>
          </section>

          <section className="section">
            <div className="group">
              <div className="row">
                <span className="row__body">
                  <span className="row__title">Balance</span>
                  <span className="row__subtitle">{settings?.account_label ?? "Main account"}</span>
                </span>
                <span className="row__trailing budget-figure">{money(picture.balanceCents)}</span>
              </div>
              <div className="row">
                <span className="row__body">
                  <span className="row__title">Still to pay before payday</span>
                  <span className="row__subtitle">
                    {picture.outstanding.length} fixed {picture.outstanding.length === 1 ? "payment" : "payments"}
                  </span>
                </span>
                <span className="row__trailing budget-figure">−{money(picture.outstandingCents)}</span>
              </div>
            </div>
            {settings?.last_synced_at && (
              <p className="section__footer">
                Updated {new Date(settings.last_synced_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} ·
                updates every hour. Only fixed payments are counted, not groceries or other spending.
              </p>
            )}
          </section>

          <LineList
            title="Still to pay"
            lines={picture.outstanding}
            today={today}
            money={money}
            empty="Nothing left to pay before payday"
          />
          <LineList
            title="Paid this month"
            lines={picture.paid}
            today={today}
            money={money}
            empty="No fixed payments yet this month"
          />
        </>
      )}

      {/* Step 6: fixed payments to review (found by the scan) */}
      {settings?.account_id && !showSettings && suggestions.length > 0 && (
        <section className="section">
          <div className="section__header">
            <span className="section__header-title">Are these fixed payments?</span>
          </div>
          <div className="group">
            {suggestions.map((r) => (
              <div key={r.id} className="row">
                <span className="row__body">
                  <span className="row__title">{merchantName(r.name)}</span>
                  <span className="row__subtitle">
                    {money(r.amount_cents)} · {RHYTHM_LABEL[r.rhythm]}
                    {r.rhythm === "monthly"
                      ? ` · around the ${r.expected_day}${ordinal(r.expected_day)}`
                      : r.last_paid_on
                        ? ` · last ${short(r.last_paid_on)}`
                        : ""}
                  </span>
                </span>
                <span className="row__trailing" style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className="chip-button"
                    onClick={() => fin.updateRecurring(r.id, { status: "dismissed" })}
                  >
                    No
                  </button>
                  <button
                    type="button"
                    className="chip-button chip-button--strong"
                    onClick={() => fin.updateRecurring(r.id, { status: "confirmed" })}
                  >
                    Yes
                  </button>
                </span>
              </div>
            ))}
          </div>
          <p className="section__footer">
            Found in the last 13 months: same payee, about the same amount, on a steady rhythm. Only the ones you confirm count.
          </p>
        </section>
      )}

      {/* Step 7: the confirmed list, and adding one by hand */}
      {settings?.account_id && !showSettings && (
        <section className="section">
          <div className="section__header">
            <span className="section__header-title">Fixed payments</span>
            <button type="button" className="section__header-action" onClick={() => setAdding(true)}>
              Add
            </button>
          </div>
          <div className="group">
            {confirmed.length === 0 && (
              <div className="row" style={{ color: "var(--ink-2)" }}>
                <span className="row__body">{settings.scanned_at ? "None confirmed yet" : "Scanning your last 13 months…"}</span>
              </div>
            )}
            {confirmed.map((r) => (
              <RecurringRow key={r.id} r={r} money={money} onRemove={() => fin.updateRecurring(r.id, { status: "dismissed" })} />
            ))}
          </div>
          {dismissed.length > 0 && (
            <details className="section__footer">
              <summary>{dismissed.length} marked as not fixed</summary>
              {dismissed.map((r) => (
                <div key={r.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                  <span>
                    {merchantName(r.name)} · {money(r.amount_cents)}
                  </span>
                  <button
                    type="button"
                    className="section__header-action"
                    onClick={() => fin.updateRecurring(r.id, { status: "confirmed" })}
                  >
                    Count it
                  </button>
                </div>
              ))}
            </details>
          )}
        </section>
      )}

      {/* Step 8: settings extras: payday, scan again, remove my data */}
      {settings && showSettings && (
        <SettingsExtras
          payday={settings.payday}
          scanning={busy === "scan"}
          onPayday={async (d) => {
            if (!(await fin.setPayday(d))) toast.show("Couldn't save payday.");
          }}
          onScan={() => sync(true)}
          onReset={async () => {
            const r = await calendarApi("/api/finances/reset", "POST");
            if (!r.ok) toast.show(r.message ?? "Couldn't remove the data.");
            else toast.show("Your finance data is removed");
            setShowSettings(false);
            await fin.reload();
          }}
        />
      )}

      <AddSheet
        open={adding}
        onClose={() => setAdding(false)}
        onAdd={async (row) => {
          const ok = await fin.addRecurring(row);
          if (!ok) toast.show("Couldn't add it. Is there already one with that name and amount?");
          else setAdding(false);
        }}
      />
      {toast.node}
    </main>
  );
}

// -----------------------------------------------------------------------------
// Pieces
// -----------------------------------------------------------------------------

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10] ?? "th";
}

/** Still to pay / paid: one row per fixed payment this pay month. */
function LineList({
  title,
  lines,
  today,
  money,
  empty,
}: {
  title: string;
  lines: MonthLine[];
  today: string;
  money: (c: number) => string;
  empty: string;
}) {
  return (
    <section className="section">
      <div className="section__header">
        <span className="section__header-title">{title}</span>
      </div>
      <div className="group">
        {lines.length === 0 && (
          <div className="row" style={{ color: "var(--ink-2)" }}>
            <span className="row__body">{empty}</span>
          </div>
        )}
        {lines.map((l) => (
          <div key={l.recurring.id} className="row">
            <span className="row__body">
              <span className="row__title">{merchantName(l.recurring.name)}</span>
              <span className={`row__subtitle ${l.late ? "due--overdue" : ""}`}>
                {l.paidOn
                  ? `Paid ${describeDay(l.paidOn, today)}`
                  : l.late
                    ? `Expected ${short(l.dueOn)}, not seen yet`
                    : `Expected ${describeDay(l.dueOn, today)}`}
              </span>
            </span>
            <span className="row__trailing budget-figure">{money(l.paidCents ?? l.recurring.amount_cents)}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

/** A confirmed fixed payment; tap Remove twice to stop counting it. */
function RecurringRow({ r, money, onRemove }: { r: RecurringPayment; money: (c: number) => string; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="row">
      <span className="row__body">
        <span className="row__title">{merchantName(r.name)}</span>
        <span className="row__subtitle">
          {RHYTHM_LABEL[r.rhythm]}
          {r.rhythm === "monthly" ? ` · around the ${r.expected_day}${ordinal(r.expected_day)}` : ""}
          {r.source === "manual" ? " · added by you" : ""}
        </span>
      </span>
      <span className="row__trailing" style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <span className="budget-figure">{money(r.amount_cents)}</span>
        <button
          type="button"
          className="chip-button"
          onClick={() => (confirming ? onRemove() : setConfirming(true))}
          onBlur={() => setConfirming(false)}
        >
          {confirming ? "Stop counting?" : "Remove"}
        </button>
      </span>
    </div>
  );
}

/** Choose the main account (first time, or to change it). */
function Setup({
  current,
  payday,
  busy,
  onSave,
}: {
  current: number | null;
  payday: number;
  busy: boolean;
  onSave: (accountId: number, payday: number) => void;
}) {
  const [accounts, setAccounts] = useState<AccountOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(payday);

  // Step 1: the owner's bunq accounts, read by the server.
  useEffect(() => {
    calendarApi<{ accounts: AccountOption[] }>("/api/finances/accounts", "GET").then((r) => {
      if (r.ok && r.data) setAccounts(r.data.accounts);
      else setError(r.message ?? "Couldn't reach bunq.");
    });
  }, []);

  return (
    <section className="section">
      <div className="section__header">
        <span className="section__header-title">{current ? "Main account" : "Set up Finances"}</span>
      </div>
      {error && <div className="notice">{error}</div>}
      {!error && !accounts && <div className="group empty">Reading your bunq accounts…</div>}
      {accounts && (
        <>
          <div className="group">
            <label className="form-row">
              <span className="form-row__label">Payday</span>
              <select className="pill-input" value={day} onChange={(e) => setDay(Number(e.target.value))}>
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="group" style={{ marginTop: 12 }}>
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                className="row row--pressable"
                aria-pressed={current === a.id}
                disabled={busy}
                onClick={() => onSave(a.id, day)}
              >
                <span className="row__body">
                  <span className="row__title">{a.label}</span>
                  <span className="row__subtitle">{euros(a.balanceCents)}</span>
                </span>
                {current === a.id && (
                  <span className="row__trailing" style={{ color: "var(--accent)", fontWeight: 600 }}>
                    Main
                  </span>
                )}
              </button>
            ))}
          </div>
          <p className="section__footer">
            {busy
              ? "Scanning the last 13 months for fixed payments…"
              : "Tap your main account. HomeHub reads its balance and payments (read only), keeps about three months of them, and only you can see them."}
          </p>
        </>
      )}
    </section>
  );
}

/** Payday, scan again, and removing everything. */
function SettingsExtras({
  payday,
  scanning,
  onPayday,
  onScan,
  onReset,
}: {
  payday: number;
  scanning: boolean;
  onPayday: (d: number) => void;
  onScan: () => void;
  onReset: () => void;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  return (
    <>
      <section className="section">
        <div className="group">
          <label className="form-row">
            <span className="form-row__label">Payday</span>
            <select className="pill-input" value={payday} onChange={(e) => onPayday(Number(e.target.value))}>
              {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <div className="form-row">
            <span className="form-row__label">Fixed payments</span>
            <button type="button" className="chip-button" onClick={onScan} disabled={scanning}>
              {scanning ? "Scanning…" : "Scan again"}
            </button>
          </div>
        </div>
        <p className="section__footer">
          The pay month runs from payday to the day before the next one. Scanning again looks for new fixed payments; your yes and
          no answers are kept.
        </p>
      </section>
      <section className="section">
        <button
          type="button"
          className="button button--danger"
          onClick={() => (confirmReset ? onReset() : setConfirmReset(true))}
        >
          {confirmReset ? "Tap again to remove my finance data" : "Remove my finance data"}
        </button>
        <p className="section__footer">
          Deletes the copied payments, the balance and your list of fixed payments from HomeHub. bunq stays connected for the
          groceries budget.
        </p>
      </section>
    </>
  );
}

/** Add a fixed payment by hand (one the scan didn't find). */
function AddSheet({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (
    row: Pick<
      RecurringPayment,
      "name" | "merchant_key" | "match_key" | "amount_cents" | "rhythm" | "expected_day" | "last_paid_on"
    >,
  ) => void;
}) {
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [rhythm, setRhythm] = useState<Rhythm>("monthly");
  const [day, setDay] = useState(1);
  const [lastPaid, setLastPaid] = useState("");

  const cents = Math.round(parseFloat(amount.replace(",", ".")) * 100);
  const valid = name.trim().length > 0 && Number.isFinite(cents) && cents > 0 && (rhythm === "monthly" || !!lastPaid);

  function submit() {
    if (!valid) return;
    // The payee name as bunq shows it is what matches future payments.
    const key = merchantKey(name) || name.trim().toLowerCase();
    onAdd({
      name: name.trim().slice(0, 80),
      merchant_key: key,
      match_key: matchKeyFor(key, cents),
      amount_cents: cents,
      rhythm,
      expected_day: rhythm === "monthly" ? day : Number(lastPaid.slice(8, 10)) || 1,
      last_paid_on: rhythm === "monthly" ? null : lastPaid,
    });
    setName("");
    setAmount("");
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add a fixed payment"
      leading={
        <button type="button" className="nav-button" onClick={onClose}>
          Cancel
        </button>
      }
      trailing={
        <button type="button" className="nav-button nav-button--strong" onClick={submit} disabled={!valid}>
          Add
        </button>
      }
    >
      <div className="group">
        <label className="form-row">
          <span className="form-row__label">Payee</span>
          <input
            className="pill-input"
            style={{ width: 200 }}
            placeholder="As it shows in bunq"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="form-row">
          <span className="form-row__label">Amount (€)</span>
          <input
            className="pill-input"
            style={{ width: 120 }}
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label className="form-row">
          <span className="form-row__label">How often</span>
          <select className="pill-input" value={rhythm} onChange={(e) => setRhythm(e.target.value as Rhythm)}>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Every 3 months</option>
            <option value="yearly">Yearly</option>
          </select>
        </label>
        {rhythm === "monthly" ? (
          <label className="form-row">
            <span className="form-row__label">Day of the month</span>
            <select className="pill-input" value={day} onChange={(e) => setDay(Number(e.target.value))}>
              {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label className="form-row">
            <span className="form-row__label">Last paid on</span>
            <input className="pill-input" type="date" value={lastPaid} onChange={(e) => setLastPaid(e.target.value)} />
          </label>
        )}
      </div>
      <p className="section__footer">Use the payee name as it appears in bunq, so HomeHub can tell when it&rsquo;s been paid.</p>
    </Sheet>
  );
}
