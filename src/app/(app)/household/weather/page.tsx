/**
 * Household → Weather: where the board's weather is for.
 *
 *   * Search a town or neighbourhood (Open-Meteo's free place search, through
 *     /api/weather/places) and pick it. Saved rounded to ~1 km, so no exact
 *     address is stored; the weather is fetched straight away.
 *   * Shows the weather as the board will (a quick check it's the right place).
 *   * Turn weather off: clears the location (and the saved weather with it).
 *   * The data credits, with links (the board shows them as plain text).
 *
 * Adults change it; everyone else sees where it's set to.
 */
"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useHousehold } from "@/components/household-context";
import { ChevronLeftIcon, PinIcon } from "@/components/icons";
import { Navbar } from "@/components/navbar";
import { useToast } from "@/components/toast";
import { friendlyError } from "@/lib/errors";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { useWeather } from "@/lib/use-weather";

interface Place {
  name: string;
  detail: string;
  lat: number;
  lon: number;
}

export default function WeatherSettingsPage() {
  const supabase = getSupabaseBrowserClient();
  const toast = useToast();
  const { household, setHousehold, meIsAdult } = useHousehold();
  const hasPlace = household.weather_lat !== null;
  const { summary, loading, reload } = useWeather(household.id, household.timezone, hasPlace);

  // Step 1: search as you type (after a short pause).
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(searchTimer.current);
    if (query.trim().length < 2) {
      setPlaces([]);
      return;
    }
    searchTimer.current = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/weather/places?q=${encodeURIComponent(query.trim())}`);
        const body = (await res.json()) as { places?: Place[]; message?: string };
        if (!res.ok) throw new Error(body.message ?? "Search failed");
        setPlaces(body.places ?? []);
      } catch (err) {
        toast.show(err instanceof Error ? err.message : "Search failed");
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(searchTimer.current);
  }, [query, toast]);

  // Step 2: pick a place: save it, then fetch the weather now.
  const [saving, setSaving] = useState(false);
  async function choose(place: Place) {
    setSaving(true);
    const label = place.detail ? `${place.name}, ${place.detail.split(",")[0]}` : place.name;
    const { error } = await supabase
      .from("households")
      .update({ weather_lat: place.lat, weather_lon: place.lon, weather_place: label })
      .eq("id", household.id);
    if (error) {
      setSaving(false);
      return void toast.show(friendlyError(error));
    }
    setHousehold({ ...household, weather_lat: place.lat, weather_lon: place.lon, weather_place: label });
    setQuery("");
    setPlaces([]);
    const res = await fetch("/api/weather/refresh", { method: "POST" });
    setSaving(false);
    if (!res.ok) toast.show("Saved. The weather will appear within a few minutes.");
    else await reload();
  }

  // Step 3: turn weather off (two taps).
  const [confirmOff, setConfirmOff] = useState(false);
  async function turnOff() {
    if (!confirmOff) return setConfirmOff(true);
    setConfirmOff(false);
    const { error } = await supabase
      .from("households")
      .update({ weather_lat: null, weather_lon: null, weather_place: null })
      .eq("id", household.id);
    if (error) return void toast.show(friendlyError(error));
    setHousehold({ ...household, weather_lat: null, weather_lon: null, weather_place: null });
  }

  return (
    <main className="screen">
      <Navbar
        title="Weather"
        leading={
          <Link href="/household" className="nav-button" aria-label="Back to Household">
            <ChevronLeftIcon size={22} />
            Household
          </Link>
        }
      />

      {/* Where it's for, and how it looks right now */}
      <section className="section">
        <div className="group">
          <div className="row">
            <span className="row__icon" style={{ background: "#0a84ff" }}>
              <PinIcon size={17} />
            </span>
            <span className="row__body">
              <span className="row__title">{household.weather_place ?? "No location yet"}</span>
              <span className="row__subtitle">
                {!hasPlace
                  ? "Set one to show the weather on the board."
                  : saving || (loading && !summary)
                    ? "Fetching the weather…"
                    : summary
                      ? `${summary.condition.icon} ${summary.temp}° ${summary.condition.label} · ${summary.outlook}`
                      : "The weather will appear within a few minutes."}
              </span>
            </span>
          </div>
          {hasPlace && meIsAdult && (
            <button type="button" className="row row--pressable" onClick={() => void turnOff()}>
              <span className="row__body row__title" style={{ color: "var(--danger)" }}>
                {confirmOff ? "Tap again to turn weather off" : "Turn weather off"}
              </span>
            </button>
          )}
        </div>
        <p className="section__footer">
          Saved to about 1 km (the forecast isn&rsquo;t more precise than that), so no exact address is stored.
        </p>
      </section>

      {/* Search (adults) */}
      {meIsAdult && (
        <section className="section">
          <label className="field">
            <span className="field__label">{hasPlace ? "Change location" : "Town or neighbourhood"}</span>
            <input
              className="input"
              placeholder="e.g. Breda"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
              enterKeyHint="search"
              maxLength={80}
            />
          </label>
          {(places.length > 0 || searching) && (
            <div className="group" style={{ marginTop: 10 }}>
              {searching && places.length === 0 && <div className="skeleton" />}
              {places.map((p) => (
                <button
                  key={`${p.lat},${p.lon},${p.name}`}
                  type="button"
                  className="row row--pressable"
                  onClick={() => void choose(p)}
                  disabled={saving}
                >
                  <span className="row__body">
                    <span className="row__title">{p.name}</span>
                    <span className="row__subtitle">{p.detail}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
          {!searching && query.trim().length >= 2 && places.length === 0 && (
            <p className="section__footer">No places found. Try the town name.</p>
          )}
        </section>
      )}

      {/* Credits (the board shows these as plain text) */}
      <section className="section">
        <p className="section__footer">
          Weather data by{" "}
          <a href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
            Open-Meteo.com
          </a>{" "}
          (KNMI HARMONIE model, CC BY 4.0). Rain for the next 2 hours by{" "}
          <a href="https://www.buienradar.nl/" target="_blank" rel="noopener noreferrer">
            Buienradar.nl
          </a>
          . Updated every 10 minutes.
        </p>
      </section>
    </main>
  );
}
