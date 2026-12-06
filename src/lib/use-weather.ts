/**
 * The household's weather, kept live: the saved snapshot (refreshed by the
 * server every ~10 minutes) turned into what the board shows. The summary is
 * worked out again every 30 seconds, so "rain in 15 minutes" counts down
 * between refreshes. Readable by everyone in the household and the board.
 */
"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "./supabase/client";
import { summarise, type WeatherSnapshot, type WeatherSummary } from "./weather/summary";

const RECOMPUTE_MS = 30_000;

export function useWeather(householdId: string, timeZone: string, enabled = true) {
  const supabase = getSupabaseBrowserClient();
  const [snapshot, setSnapshot] = useState<WeatherSnapshot | null>(null);
  const [loading, setLoading] = useState(enabled);

  // Step 1: read the saved weather (none until a location is set).
  const reload = useCallback(async () => {
    const { data } = await supabase
      .from("weather_snapshots")
      .select("fetched_at, forecast, rain")
      .eq("household_id", householdId)
      .maybeSingle<WeatherSnapshot>();
    setSnapshot(data ?? null);
    setLoading(false);
  }, [supabase, householdId]);

  // Step 2: live: the cron job's refresh lands here without a reload.
  useEffect(() => {
    if (!enabled) return;
    reload();
    const channel = supabase
      .channel(`weather:${householdId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "weather_snapshots", filter: `household_id=eq.${householdId}` }, () => reload())
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [supabase, householdId, reload, enabled]);

  // Step 3: "now" moves on every 30 seconds; the summary follows.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), RECOMPUTE_MS);
    return () => clearInterval(id);
  }, []);
  const summary: WeatherSummary | null = useMemo(() => summarise(snapshot, now, timeZone), [snapshot, now, timeZone]);

  return { summary, loading, reload };
}
