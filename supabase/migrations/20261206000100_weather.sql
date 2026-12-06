-- =============================================================================
-- HomeHub: weather (clock, Today tile, rain / snow / fog warnings)
-- -----------------------------------------------------------------------------
-- Where the household is (for the forecast), and the latest weather the server
-- fetched for it.
--
--   * households.weather_lat / weather_lon / weather_place: set by an adult in
--     Household → Weather. Rounded to 2 decimals (about 1 km): as precise as
--     the forecast and rain models get, so no exact address is stored.
--   * weather_snapshots: one row per household. The cron job (every 5 min)
--     refreshes it when it's older than 10 minutes, from Open-Meteo (forecast,
--     KNMI HARMONIE model) and Buienradar (2-hour rain). The app turns it into
--     "14°, rain in 15 minutes" itself (src/lib/weather/summary.ts), so the
--     minutes stay right between refreshes.
--
-- Members and the board read it; only the server writes it.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- STEP 1: the household's weather location
-- -----------------------------------------------------------------------------
alter table public.households
  add column weather_lat   numeric(5, 2) check (weather_lat between -90 and 90),
  add column weather_lon   numeric(5, 2) check (weather_lon between -180 and 180),
  add column weather_place text check (char_length(weather_place) <= 120);

comment on column public.households.weather_lat is 'Weather location latitude, rounded to ~1 km (null: weather off).';
comment on column public.households.weather_lon is 'Weather location longitude, rounded to ~1 km.';
comment on column public.households.weather_place is 'Shown name of the weather location, e.g. "Breda, Noord-Brabant".';

-- 1a. Both or neither.
alter table public.households
  add constraint households_weather_pair check ((weather_lat is null) = (weather_lon is null));

-- 1b. households uses column grants (the invite code stays hidden, see
--     20261113000700 step 4a): everyone in the household reads the weather
--     location; adults change it (the "adults update" policy still applies).
grant select (weather_lat, weather_lon, weather_place) on public.households to authenticated;
grant update (weather_lat, weather_lon, weather_place) on public.households to authenticated;


-- -----------------------------------------------------------------------------
-- STEP 2: the latest weather per household
-- -----------------------------------------------------------------------------
create table public.weather_snapshots (
  household_id uuid primary key references public.households (id) on delete cascade,
  -- Where it was fetched for (a location change makes it stale at once).
  lat          numeric(5, 2) not null,
  lon          numeric(5, 2) not null,
  fetched_at   timestamptz not null default now(),
  -- Open-Meteo: current, hourly (next 48 h) and daily (3 days), trimmed.
  forecast     jsonb,
  -- Buienradar: 5-minute rain intensity for the next 2 hours ([{ at, mmh }]).
  rain         jsonb,
  -- Why a part is missing (shown nowhere; for debugging).
  last_error   text
);

comment on table public.weather_snapshots is 'Latest weather per household (server-written, every ~10 min).';

alter table public.weather_snapshots enable row level security;

create policy "weather_snapshots: household reads"
  on public.weather_snapshots for select to authenticated
  using (household_id = public.current_household_id());

-- No insert/update/delete policies: only the service role writes.

-- 2a. Live updates for the board and the Today tile.
alter publication supabase_realtime add table public.weather_snapshots;


-- -----------------------------------------------------------------------------
-- STEP 3: a new location forgets the old weather at once
-- -----------------------------------------------------------------------------
create or replace function public.households_weather_moved()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.weather_lat is distinct from old.weather_lat or new.weather_lon is distinct from old.weather_lon then
    delete from public.weather_snapshots where household_id = new.id;
  end if;
  return null;
end;
$$;

create trigger households_weather_moved
  after update of weather_lat, weather_lon on public.households
  for each row execute function public.households_weather_moved();
