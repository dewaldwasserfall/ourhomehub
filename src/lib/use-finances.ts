/**
 * Data hook for Finances: the owner's settings row, the last ~3 months of
 * payments and their fixed payments, plus this month's picture from
 * src/lib/finances.ts.
 *
 * RLS only returns the signed-in member's own rows, so for anyone else
 * everything stays empty. Polls every 5 minutes and when the app comes back
 * into view (the server syncs hourly, or on "Update now").
 */
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { dateKey } from "./calendar/time";
import { monthPicture, type RecurringPayment, type StoredFinancePayment } from "./finances";
import { getSupabaseBrowserClient } from "./supabase/client";

export interface FinanceSettings {
  member_id: string;
  account_id: number | null;
  account_label: string | null;
  balance_cents: number | null;
  payday: number;
  status: "active" | "error";
  last_error: string | null;
  last_synced_at: string | null;
  scanned_at: string | null;
}

export function useFinances(timeZone: string, enabled: boolean) {
  const supabase = getSupabaseBrowserClient();
  const [settings, setSettings] = useState<FinanceSettings | null>(null);
  const [payments, setPayments] = useState<StoredFinancePayment[]>([]);
  const [recurring, setRecurring] = useState<RecurringPayment[]>([]);
  const [loading, setLoading] = useState(enabled);
  const today = dateKey(new Date(), timeZone);

  // Step 1: settings, payments and fixed payments (own rows only, by RLS).
  const load = useCallback(async () => {
    if (!enabled) return;
    const [{ data: s }, { data: p }, { data: r }] = await Promise.all([
      supabase.from("finance_settings").select("*").maybeSingle<FinanceSettings>(),
      supabase
        .from("finance_payments")
        .select("id, created_at, amount_cents, merchant, merchant_key")
        .order("created_at", { ascending: false }),
      supabase.from("recurring_payments").select("*").order("amount_cents", { ascending: false }),
    ]);
    setSettings(s ?? null);
    setPayments((p ?? []) as StoredFinancePayment[]);
    setRecurring((r ?? []) as RecurringPayment[]);
    setLoading(false);
  }, [supabase, enabled]);

  // Step 2: refresh on a timer and when the app is opened again.
  useEffect(() => {
    if (!enabled) return;
    load();
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    const timer = setInterval(load, 5 * 60_000);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(timer);
    };
  }, [load, enabled]);

  // Step 3: this month's picture (needs a balance from at least one sync).
  const dayOf = useCallback((iso: string) => dateKey(new Date(iso), timeZone), [timeZone]);
  const picture = useMemo(
    () =>
      settings?.account_id && settings.balance_cents != null
        ? monthPicture(recurring, payments, settings.balance_cents, today, settings.payday, dayOf)
        : null,
    [settings, recurring, payments, today, dayOf],
  );

  // Step 4: changes the member makes to their own fixed payments (RLS: own rows only).
  const updateRecurring = useCallback(
    async (
      id: string,
      patch: Partial<Pick<RecurringPayment, "status" | "name" | "amount_cents" | "rhythm" | "expected_day" | "last_paid_on">>,
    ) => {
      const { error } = await supabase.from("recurring_payments").update(patch).eq("id", id);
      await load();
      return !error;
    },
    [supabase, load],
  );
  const addRecurring = useCallback(
    async (
      row: Pick<
        RecurringPayment,
        "name" | "merchant_key" | "match_key" | "amount_cents" | "rhythm" | "expected_day" | "last_paid_on"
      >,
    ) => {
      if (!settings) return false;
      const { error } = await supabase
        .from("recurring_payments")
        .insert({ ...row, member_id: settings.member_id, status: "confirmed", source: "manual" });
      await load();
      return !error;
    },
    [supabase, load, settings],
  );
  const removeRecurring = useCallback(
    async (id: string) => {
      const { error } = await supabase.from("recurring_payments").delete().eq("id", id);
      await load();
      return !error;
    },
    [supabase, load],
  );
  const setPayday = useCallback(
    async (payday: number) => {
      if (!settings) return false;
      const { error } = await supabase.from("finance_settings").update({ payday }).eq("member_id", settings.member_id);
      await load();
      return !error;
    },
    [supabase, load, settings],
  );

  return {
    settings,
    payments,
    recurring,
    picture,
    loading,
    today,
    reload: load,
    updateRecurring,
    addRecurring,
    removeRecurring,
    setPayday,
  };
}
