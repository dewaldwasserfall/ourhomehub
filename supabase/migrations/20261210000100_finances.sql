-- =============================================================================
-- HomeHub: Finances, a private view of the owner's own main bank account
-- -----------------------------------------------------------------------------
-- What this migration creates:
--   1. finance_settings: one row per member who uses Finances (in practice
--      only Dewald): the bunq account to read, payday, the last balance and
--      sync state. Only the owner may create one, and only for themselves.
--   2. finance_payments: that account's payments, copied by the server and
--      kept for about three months. Deliberately minimal: date, amount and a
--      cleaned-up merchant name. No descriptions, no IBANs.
--   3. recurring_payments: fixed payments (rent, insurance, subscriptions),
--      found by the server or added by hand; the member confirms or dismisses
--      each suggestion.
--   4. bunq_remove_connection(): disconnecting bunq now also forgets the
--      copied finance payments and balance (the confirmed list is kept).
--   5. RLS: every row belongs to one member and only that member can see it.
--      Not "can see finances", not adults, not the board. The browser never
--      writes payments or balances; the server does.
--
-- The bunq credentials are the household connection's (Vault). The server
-- only uses them for Finances when the connection was made by the same
-- member, so Finances can only ever show the bunq of the person viewing it.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- STEP 1: Settings (one row per member using Finances)
-- -----------------------------------------------------------------------------
create table if not exists public.finance_settings (
  member_id         uuid primary key references public.members (id) on delete cascade,
  household_id      uuid not null references public.households (id) on delete cascade,
  -- The bunq account to read (chosen by the member; set by the server).
  account_id        bigint,
  account_label     text,
  balance_cents     bigint,
  -- Payday: the day the money month starts ("around the 26th").
  payday            int not null default 26 check (payday between 1 and 28),
  status            text not null default 'active' check (status in ('active', 'error')),
  last_error        text,
  last_synced_at    timestamptz,
  -- When the 13-month scan for fixed payments last ran (null: never).
  scanned_at        timestamptz,
  created_at        timestamptz not null default now()
);

comment on table public.finance_settings is
  'Finances: one member''s own bank account view. Only that member can read it.';


-- -----------------------------------------------------------------------------
-- STEP 2: Payments on the member's main account (server-written)
-- -----------------------------------------------------------------------------
-- id is bunq's payment id. merchant is the counterparty's display name;
-- merchant_key is the normalised name used to match fixed payments.
create table if not exists public.finance_payments (
  id             bigint not null,
  member_id      uuid not null references public.finance_settings (member_id) on delete cascade,
  created_at     timestamptz not null,
  amount_cents   bigint not null,
  merchant       text,
  merchant_key   text not null default '',
  primary key (member_id, id)
);
create index if not exists finance_payments_member_date_idx on public.finance_payments (member_id, created_at desc);


-- -----------------------------------------------------------------------------
-- STEP 3: Fixed payments (found by the scan, or added by hand)
-- -----------------------------------------------------------------------------
--   match_key     merchant_key plus the typical amount in whole euros, so two
--                 policies from the same insurer stay separate
--   amount_cents  the typical amount going out, as a positive number
--   expected_day  day of the month it usually leaves (monthly)
--   last_paid_on  the latest matching payment (quarterly and yearly count on
--                 from here); the server keeps it up to date
create table if not exists public.recurring_payments (
  id             uuid primary key default gen_random_uuid(),
  member_id      uuid not null references public.finance_settings (member_id) on delete cascade,
  match_key      text not null,
  merchant_key   text not null,
  name           text not null check (char_length(name) between 1 and 80),
  amount_cents   bigint not null check (amount_cents > 0 and amount_cents < 100000000),
  rhythm         text not null check (rhythm in ('monthly', 'quarterly', 'yearly')),
  expected_day   int not null check (expected_day between 1 and 31),
  last_paid_on   date,
  status         text not null default 'suggested' check (status in ('suggested', 'confirmed', 'dismissed')),
  source         text not null default 'detected' check (source in ('detected', 'manual')),
  created_at     timestamptz not null default now(),
  unique (member_id, match_key)
);


-- -----------------------------------------------------------------------------
-- STEP 4: Disconnecting bunq forgets the copied finance data too
-- -----------------------------------------------------------------------------
-- Same as before (credentials, grocery payments, connection row), plus: the
-- Finances payments and balance go. The member's confirmed list of fixed
-- payments stays (it's their own list, and has no transactions in it).
create or replace function public.bunq_remove_connection(p_household_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret_id uuid;
begin
  select c.vault_secret_id into v_secret_id from public.bunq_connections c where c.household_id = p_household_id;
  delete from public.bunq_payments where household_id = p_household_id;
  delete from public.finance_payments p
    using public.finance_settings s
    where s.member_id = p.member_id and s.household_id = p_household_id;
  update public.finance_settings
     set account_id = null, account_label = null, balance_cents = null, last_synced_at = null
   where household_id = p_household_id;
  delete from public.bunq_connections where household_id = p_household_id;
  if v_secret_id is not null then
    delete from vault.secrets where id = v_secret_id;
  end if;
end;
$$;


-- -----------------------------------------------------------------------------
-- STEP 5: RLS and permissions
-- -----------------------------------------------------------------------------
alter table public.finance_settings   enable row level security;
alter table public.finance_payments   enable row level security;
alter table public.recurring_payments enable row level security;

-- 5a. Settings: the member reads their own row and may change payday.
--     Creating a row (and choosing the account) is the server's job, after it
--     has checked the caller is the owner and the bunq connection is theirs.
drop policy if exists "finance_settings: own read" on public.finance_settings;
create policy "finance_settings: own read" on public.finance_settings for select to authenticated
  using (member_id = public.current_member_id());
drop policy if exists "finance_settings: own payday" on public.finance_settings;
create policy "finance_settings: own payday" on public.finance_settings for update to authenticated
  using (member_id = public.current_member_id())
  with check (member_id = public.current_member_id());

-- Only payday may change from the browser.
revoke insert, update, delete on public.finance_settings from anon, authenticated;
grant update (payday) on public.finance_settings to authenticated;

-- 5b. Payments: read-only, own rows.
drop policy if exists "finance_payments: own read" on public.finance_payments;
create policy "finance_payments: own read" on public.finance_payments for select to authenticated
  using (member_id = public.current_member_id());
revoke insert, update, delete on public.finance_payments from anon, authenticated;

-- 5c. Fixed payments: the member confirms, dismisses, edits and adds their own.
drop policy if exists "recurring_payments: own" on public.recurring_payments;
create policy "recurring_payments: own" on public.recurring_payments for all to authenticated
  using (member_id = public.current_member_id())
  with check (member_id = public.current_member_id());

-- 5d. No anonymous access at all.
revoke all on public.finance_settings, public.finance_payments, public.recurring_payments from anon;

revoke execute on function public.bunq_remove_connection(uuid) from public, anon, authenticated;
grant execute on function public.bunq_remove_connection(uuid) to service_role;
