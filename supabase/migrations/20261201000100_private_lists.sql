-- =============================================================================
-- HomeHub: private lists (to-do and shopping)
-- -----------------------------------------------------------------------------
-- lists.owner_member: null for a normal shared list; for a private list, the
-- one adult who can see it.
--
-- For everyone else the list doesn't exist: the list and its lines are hidden
-- by the access rules below, so no screen, Today card, board, voice helper or
-- realtime update can show it. The jobs that bypass those rules are adjusted:
--   * the morning digest only puts a private to-do in its owner's digest,
--   * "X added Y to Groceries" never announces a private list,
--   * the weekly review doesn't count private lines.
--
-- Rules (enforced here, not just in the app):
--   * adults only, and only for yourself (never private for someone else);
--   * only the owner makes it shared again, and only the person who made a
--     shared list can make it private (lists.created_by);
--   * the default Groceries list (where suggestions go) is never private;
--   * a private list's lines can't be given to anyone else (stars, board);
--   * a private shopping line is plain text: it doesn't join the household's
--     item catalogue, purchase history or suggestions, so the item can't show
--     up in autocomplete, Rhythms or a suggestion on the shared list.
-- =============================================================================


-- -----------------------------------------------------------------------------
-- STEP 1: who owns a private list
-- -----------------------------------------------------------------------------
alter table public.lists
  add column owner_member uuid references public.members (id) on delete cascade;

comment on column public.lists.owner_member is 'Private list: the only member who can see it (null: shared with the household).';

-- 1a. The default list is where the engine adds suggestions: always shared.
alter table public.lists
  add constraint lists_default_is_shared check (owner_member is null or not is_default);

create index lists_owner_idx on public.lists (owner_member) where owner_member is not null;

-- 1b. Who made the list. Only they can later make a shared list private, so
--     nobody can hide a list the rest of the household uses. Lists made
--     before this migration have no maker: the household owner decides.
alter table public.lists
  add column created_by uuid default public.current_member_id()
    references public.members (id) on delete set null;


-- -----------------------------------------------------------------------------
-- STEP 2: can I see this list?
-- -----------------------------------------------------------------------------
-- SECURITY DEFINER so the list_entries policies can look at the list without
-- recursing into the lists policies.
create or replace function public.can_see_list(p_list_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.lists l
    where l.id = p_list_id
      and l.household_id = public.current_household_id()
      and (l.owner_member is null or l.owner_member = public.current_member_id())
  );
$$;

revoke all on function public.can_see_list(uuid) from public;
grant execute on function public.can_see_list(uuid) to authenticated, service_role;


-- -----------------------------------------------------------------------------
-- STEP 3: making a list private, or shared again
-- -----------------------------------------------------------------------------
create or replace function public.lists_check_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me uuid := public.current_member_id();
begin
  -- Step 3a: who made it is stamped once and never changes (so nobody can
  --          claim a list by rewriting it).
  if tg_op = 'UPDATE' then
    new.created_by := old.created_by;
  elsif v_me is not null then
    new.created_by := v_me;
  end if;

  -- Step 3b: nothing else to check when privacy doesn't change.
  if tg_op = 'UPDATE' and new.owner_member is not distinct from old.owner_member then
    return new;
  end if;

  -- Step 3c: the server (cron, SQL editor) isn't a member: trust it.
  if v_me is null and current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  -- Step 3d: only the owner can change a private list's privacy.
  if tg_op = 'UPDATE' and old.owner_member is not null and old.owner_member is distinct from v_me then
    raise exception 'not_your_list';
  end if;

  -- Step 3e: making it private: for yourself, and only as an adult.
  if new.owner_member is not null then
    if new.owner_member is distinct from v_me then
      raise exception 'private_only_for_yourself';
    end if;
    if not public.is_household_adult() then
      raise exception 'adults_only';
    end if;
  end if;

  -- Step 3f: a shared list going private: only the person who made it (or,
  --          for older lists with no maker, the household owner).
  if tg_op = 'UPDATE' and old.owner_member is null and new.owner_member is not null then
    if not (old.created_by = v_me
            or (old.created_by is null and public.current_member_role() = 'owner')) then
      raise exception 'not_your_list';
    end if;
  end if;

  return new;
end;
$$;

create trigger lists_check_owner
  before insert or update on public.lists
  for each row execute function public.lists_check_owner();

-- 3g. Just made private: open lines given to someone else become the owner's
--     own (unassigned). Ticked lines keep their history (stars already earned).
create or replace function public.lists_after_private()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.owner_member is not null and old.owner_member is null then
    update public.list_entries e
       set assigned_to = null, done_for = null
     where e.list_id = new.id
       and e.status = 'open'
       and (e.assigned_to is distinct from new.owner_member and e.assigned_to is not null
            or e.done_for is distinct from new.owner_member and e.done_for is not null);
  end if;
  return null;
end;
$$;

create trigger lists_after_private
  after update of owner_member on public.lists
  for each row execute function public.lists_after_private();


-- -----------------------------------------------------------------------------
-- STEP 4: a private list's lines are only for its owner
-- -----------------------------------------------------------------------------
create or replace function public.list_entries_private_check()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
begin
  select l.owner_member into v_owner from public.lists l where l.id = new.list_id;
  if v_owner is null then
    return new;
  end if;
  if (new.assigned_to is not null and new.assigned_to <> v_owner)
     or (new.done_for is not null and new.done_for <> v_owner) then
    raise exception 'private_list_only_you';
  end if;
  return new;
end;
$$;

create trigger list_entries_private_check
  before insert or update of assigned_to, done_for on public.list_entries
  for each row execute function public.list_entries_private_check();


-- -----------------------------------------------------------------------------
-- STEP 5: access rules (same shape as before, plus "can I see the list")
-- -----------------------------------------------------------------------------

-- 5a. Lists: everyone reads shared lists, the owner reads a private one;
--     adults write the ones they can see.
drop policy "lists: household read" on public.lists;
create policy "lists: household read"
  on public.lists for select to authenticated
  using (
    household_id = public.current_household_id()
    and (owner_member is null or owner_member = public.current_member_id())
  );

drop policy "lists: adults write" on public.lists;
create policy "lists: adults write"
  on public.lists for all to authenticated
  using (
    household_id = public.current_household_id() and public.is_household_adult()
    and (owner_member is null or owner_member = public.current_member_id())
  )
  with check (
    household_id = public.current_household_id() and public.is_household_adult()
    and (owner_member is null or owner_member = public.current_member_id())
  );

-- 5b. List lines: as before, only on lists you can see.
drop policy "list_entries: household read" on public.list_entries;
create policy "list_entries: household read"
  on public.list_entries for select to authenticated
  using (household_id = public.current_household_id() and public.can_see_list(list_id));

drop policy "list_entries: adults insert" on public.list_entries;
create policy "list_entries: adults insert"
  on public.list_entries for insert to authenticated
  with check (
    household_id = public.current_household_id() and public.is_household_adult()
    and public.can_see_list(list_id)
  );

drop policy "list_entries: adults delete" on public.list_entries;
create policy "list_entries: adults delete"
  on public.list_entries for delete to authenticated
  using (
    household_id = public.current_household_id() and public.is_household_adult()
    and public.can_see_list(list_id)
  );

drop policy "list_entries: adults or assignee update" on public.list_entries;
create policy "list_entries: adults or assignee update"
  on public.list_entries for update to authenticated
  using (
    household_id = public.current_household_id()
    and (public.is_household_adult() or assigned_to = public.current_member_id())
    and public.can_see_list(list_id)
  )
  with check (
    household_id = public.current_household_id()
    and (public.is_household_adult() or assigned_to = public.current_member_id())
    and public.can_see_list(list_id)
  );


-- -----------------------------------------------------------------------------
-- STEP 6: add_entry (SECURITY DEFINER, so it checks visibility itself)
-- -----------------------------------------------------------------------------
-- Same as 20261113000700 step 4d, plus:
--   * the list must be one you can see (a private list is the owner's only);
--   * a private shopping list stores plain text, without an item (see top).
create or replace function public.add_entry(
  p_list_id     uuid,
  p_text        text,
  p_quantity    text default null,
  p_category    text default null,
  p_due_date    date default null,
  p_assigned_to uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_household_id uuid := public.current_household_id();
  v_list_type    public.list_type;
  v_private      boolean;
  v_text         text := btrim(coalesce(p_text, ''));
  v_item_id      uuid;
  v_entry_id     uuid;
begin
  -- Step 6a: validate the caller, the list and the text.
  if v_household_id is null then
    raise exception 'not_in_household';
  end if;
  if not public.is_household_adult() then
    raise exception 'adults_only';
  end if;

  select l.type, l.owner_member is not null into v_list_type, v_private
  from public.lists l
  where l.id = p_list_id and l.household_id = v_household_id
    and public.can_see_list(l.id);

  if v_list_type is null then
    raise exception 'list_not_found';
  end if;
  if v_text = '' then
    raise exception 'empty_text';
  end if;

  -- Step 6b: to-do lists are plain text, with optional date and person
  --          (the assignee triggers check the person; private: only you).
  if v_list_type = 'todo' then
    insert into public.list_entries (list_id, household_id, text, quantity, added_by, due_date, assigned_to)
    values (p_list_id, v_household_id, v_text, p_quantity, auth.uid(), p_due_date, p_assigned_to)
    returning id into v_entry_id;
    return v_entry_id;
  end if;

  -- Step 6c: a private shopping list: plain text, no item. An open line with
  --          the same text gets the new quantity instead of a duplicate.
  if v_private then
    select e.id into v_entry_id
    from public.list_entries e
    where e.list_id = p_list_id and e.status = 'open'
      and public.normalize_item_name(e.text) = public.normalize_item_name(v_text)
    limit 1;
    if v_entry_id is not null then
      update public.list_entries
         set quantity = coalesce(nullif(btrim(coalesce(p_quantity, '')), ''), quantity)
       where id = v_entry_id;
      return v_entry_id;
    end if;
    insert into public.list_entries (list_id, household_id, text, quantity, added_by)
    values (p_list_id, v_household_id, v_text, p_quantity, auth.uid())
    returning id into v_entry_id;
    return v_entry_id;
  end if;

  -- Step 6d: shared shopping lists resolve to an item. A known item keeps its
  --          category unless it was still "Other" and we now know better.
  insert into public.items (household_id, canonical_name, display_name, category)
  values (v_household_id, public.normalize_item_name(v_text), v_text,
          coalesce(nullif(btrim(p_category), ''), 'Other'))
  on conflict (household_id, canonical_name) do update
    set category = case
                     when public.items.category = 'Other' and excluded.category <> 'Other'
                       then excluded.category
                     else public.items.category
                   end
  returning id into v_item_id;

  -- Step 6e: reuse an open line for the same item (e.g. a suggestion).
  select e.id into v_entry_id
  from public.list_entries e
  where e.list_id = p_list_id and e.item_id = v_item_id and e.status = 'open'
  limit 1;

  if v_entry_id is not null then
    update public.list_entries
       set quantity = coalesce(nullif(btrim(coalesce(p_quantity, '')), ''), quantity)
     where id = v_entry_id;
    return v_entry_id;
  end if;

  -- Step 6f: otherwise add a new line.
  insert into public.list_entries (list_id, household_id, item_id, text, quantity, added_by)
  values (p_list_id, v_household_id, v_item_id, v_text, p_quantity, auth.uid())
  returning id into v_entry_id;

  return v_entry_id;
end;
$$;


-- -----------------------------------------------------------------------------
-- STEP 7: the weekly review doesn't count private lines
-- -----------------------------------------------------------------------------
-- Same as 20261114000500 step 8c, with "and l.owner_member is null" on both
-- list joins.
create or replace function public.week_counts(p_household_id uuid, p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with bounds as (
    select (p_from::timestamp at time zone h.timezone) as t_from,
           ((p_to + 1)::timestamp at time zone h.timezone) as t_to
    from public.households h where h.id = p_household_id
  ),
  people as (
    select m.id, m.user_id from public.members m where m.household_id = p_household_id
  ),
  ticks as (
    select c.done_for as member_id, c.kind, count(*) as n
    from public.completions c, bounds b
    where c.household_id = p_household_id
      and c.done_at >= b.t_from and c.done_at < b.t_to
      and c.done_for is not null
      and not c.pending
    group by c.done_for, c.kind
  ),
  todos as (
    select coalesce(e.done_for, e.assigned_to, p.id) as member_id, count(*) as n
    from public.list_entries e
    join public.lists l on l.id = e.list_id and l.type = 'todo' and l.owner_member is null
    left join people p on p.user_id = e.completed_by
    cross join bounds b
    where e.household_id = p_household_id
      and e.status in ('done', 'cleared')
      and not e.pending
      and e.completed_at >= b.t_from and e.completed_at < b.t_to
    group by 1
  )
  select jsonb_build_object(
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
        'member_id', p.id,
        'steps',      coalesce((select n from ticks t where t.member_id = p.id and t.kind = 'step'), 0),
        'chores',     coalesce((select n from ticks t where t.member_id = p.id and t.kind = 'chore'), 0),
        'zone_tasks', coalesce((select n from ticks t where t.member_id = p.id and t.kind = 'zone_task'), 0),
        'todos',      coalesce((select n from todos t where t.member_id = p.id), 0)
      ))
      from people p
    ), '[]'::jsonb),
    'shopping_bought', (
      select count(*)
      from public.list_entries e
      join public.lists l on l.id = e.list_id and l.type = 'shopping' and l.owner_member is null
      cross join bounds b
      where e.household_id = p_household_id
        and e.status in ('done', 'cleared')
        and e.completed_at >= b.t_from and e.completed_at < b.t_to
    )
  );
$$;
