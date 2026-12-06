/**
 * Row types mirroring the database (see supabase/migrations).
 * Hand-written to keep V1 dependency-free; regenerate with
 * `supabase gen types typescript` once the schema settles.
 */

export type ListType = "shopping" | "todo";
export type EntryStatus = "open" | "done" | "dismissed" | "cleared";
export type EntrySource = "manual" | "suggested";

export type Role = "owner" | "adult" | "child";

/** The day's mode, from day_mode() / day_info() in the database. */
export type DayMode = "school" | "holiday" | "weekend";

/**
 * The household row as the browser may read it. The invite code is not a
 * readable column (children must not see it); adults fetch it with the
 * household_invite_code() RPC.
 */
export interface Household {
  id: string;
  name: string;
  timezone: string;
  /** School holiday region: noord, midden or zuid (Breda = zuid). */
  school_region: "noord" | "midden" | "zuid";
  /** Monday the fortnightly zone rotation started; null until set. */
  zone_rotation_start: string | null;
  created_at: string;
  /** Weather location, rounded to ~1 km (null: no weather). */
  weather_lat: number | null;
  weather_lon: number | null;
  /** Shown name of the weather location, e.g. "Breda, Noord-Brabant". */
  weather_place: string | null;
}

/** Columns the browser selects from households (never "*"). */
export const HOUSEHOLD_COLUMNS =
  "id, name, timezone, school_region, zone_rotation_start, created_at, weather_lat, weather_lon, weather_place";

export interface Member {
  id: string;
  household_id: string;
  user_id: string;
  display_name: string;
  email: string | null;
  avatar_url: string | null;
  /**
   * owner: everything, incl. the calendar connection.
   * adult: everything else.
   * child: reads the household, ticks off only what is assigned to them.
   */
  role: Role;
  /** Accent colour id (src/lib/themes.ts) and Light / Dark / Automatic. */
  theme_accent: string;
  theme_mode: "system" | "light" | "dark";
  /** Sees the grocery budget (owner-granted; never children). */
  can_see_finances: boolean;
  /** Sees Trips (set by the owner; children read-only). */
  can_see_trips: boolean;
  /** Sets up reward plans and gives rewards (owner-controlled; adults only). */
  is_parent?: boolean;
  /**
   * Children: how their column opens on the board. "list", or "week_grid":
   * a reward's tasks by day for board_days (ISO weekdays, 1 = Monday), rows
   * from board_plan_id (null: their first active reward). Parents set it.
   */
  board_style?: "list" | "week_grid";
  board_days?: number[];
  board_plan_id?: string | null;
  /** Sees and controls SmartThings devices (owner-controlled; adults only). */
  can_manage_home?: boolean;
  created_at: string;
}

export interface List {
  id: string;
  household_id: string;
  name: string;
  type: ListType;
  is_default: boolean;
  sort_order: number;
  created_at: string;
  /** Private list: the only member who can see it (null: shared). */
  owner_member: string | null;
  /** Who made it; only they can make a shared list private (null: older list, the household owner). */
  created_by: string | null;
}

export interface Item {
  id: string;
  household_id: string;
  canonical_name: string;
  display_name: string;
  category: string;
}

export interface ItemPattern {
  item_id: string;
  household_id: string;
  purchase_count: number;
  median_interval_days: number | null;
  interval_stddev: number | null;
  last_purchased_at: string | null;
  next_expected_at: string | null;
  confidence: number | null;
  threshold_factor: number;
  updated_at: string;
}

export interface ListEntry {
  id: string;
  list_id: string;
  household_id: string;
  item_id: string | null;
  text: string;
  quantity: string | null;
  note: string | null;
  status: EntryStatus;
  source: EntrySource;
  added_by: string | null;
  added_at: string;
  completed_by: string | null;
  completed_at: string | null;
  updated_at: string;
  /** To-dos only: optional due date (YYYY-MM-DD). */
  due_date: string | null;
  /** To-dos only: optional member id; null = anyone. */
  assigned_to: string | null;
  /** Family board: ticked there for a child, waiting for an adult. */
  pending?: boolean;
  /** Family board: ticked on the board (the board may undo it until confirmed). */
  via_board?: boolean;
  /** Who it counts for when not the assignee (set on the board). */
  done_for?: string | null;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
}

/** A list entry joined with its item and that item's learned pattern. */
export interface ListEntryWithItem extends ListEntry {
  item: (Item & { pattern: ItemPattern | null }) | null;
}

/** An item joined with its pattern, as shown on the Rhythms screen. */
export interface ItemWithPattern extends Item {
  pattern: ItemPattern | null;
}

// -----------------------------------------------------------------------------
// Phase 3: holidays, routines, zones, chores, completions
// -----------------------------------------------------------------------------

export type OverrideKind = "holiday" | "public_holiday" | "day_off" | "school_day";

export interface DayOverride {
  id: string;
  household_id: string;
  start_date: string;
  end_date: string;
  kind: OverrideKind;
  name: string;
  source: "rijksoverheid" | "computed" | "manual";
  external_key: string | null;
  created_at: string;
}

/** One row of day_info(): what the Today header shows. */
export interface DayInfo {
  mode: DayMode;
  label: string | null;
  period_start: string | null;
  period_end: string | null;
}

export type TimeOfDay = "morning" | "afternoon" | "evening";

export interface Routine {
  id: string;
  household_id: string;
  name: string;
  time_of_day: TimeOfDay;
  /** null = a household routine; set = this member's own routine. */
  owner_member: string | null;
  sort_order: number;
  active: boolean;
  created_at: string;
}

export interface RoutineStep {
  id: string;
  routine_id: string;
  household_id: string;
  title: string;
  /** ISO weekdays 1 (Mon) .. 7 (Sun); null = every day. */
  weekdays: number[] | null;
  modes: DayMode[];
  assigned_to: string | null;
  sort_order: number;
  created_at: string;
}

export interface Zone {
  id: string;
  household_id: string;
  name: string;
  sort_order: number;
  created_at: string;
}

export interface ZoneTask {
  id: string;
  zone_id: string;
  household_id: string;
  title: string;
  assigned_to: string | null;
  sort_order: number;
  created_at: string;
}

export type ChoreUnit = "day" | "week" | "month";

export interface Chore {
  id: string;
  household_id: string;
  title: string;
  every_n: number;
  unit: ChoreUnit;
  modes: DayMode[];
  assigned_to: string | null;
  next_due: string;
  active: boolean;
  created_at: string;
}

export type CompletionKind = "step" | "zone_task" | "chore";

export interface Completion {
  id: string;
  household_id: string;
  kind: CompletionKind;
  item_id: string;
  for_date: string;
  done_by: string | null;
  /** Who it counts for: the task's assignee, else whoever ticked it. */
  done_for: string | null;
  done_at: string;
  /** Family board: ticked there for a child, waiting for an adult. */
  pending?: boolean;
  /** Family board: ticked on the board (the board may undo it until confirmed). */
  via_board?: boolean;
  confirmed_by?: string | null;
  confirmed_at?: string | null;
}

/** A product that runs down with use (washing liquid: 40 uses a bottle). */
export interface Supply {
  id: string;
  household_id: string;
  item_id: string;
  uses_per_pack: number;
  uses_left: number;
  /** Suggested on the shopping list at this many uses left. */
  warn_at: number;
  suggested_at_uses: number | null;
  /** tasks: linked ticks use it; automations: only Home automations do. */
  counted_by?: "tasks" | "automations";
  created_at: string;
}

/** A task that uses up a supply each time it's ticked. */
export interface SupplyUse {
  supply_id: string;
  household_id: string;
  kind: CompletionKind;
  task_id: string;
  created_at: string;
}

// -----------------------------------------------------------------------------
// Trips
// -----------------------------------------------------------------------------

export interface TripEmergency {
  embassy?: string;
  insurance_policy?: string;
  insurance_phone?: string;
  contacts?: string;
  notes?: string;
}

export interface Trip {
  id: string;
  household_id: string;
  name: string;
  destination: string;
  start_date: string;
  end_date: string;
  notes: string;
  home_currency: string;
  planned_budget_cents: number | null;
  emergency: TripEmergency;
  created_by: string | null;
  created_at: string;
  /**
   * A secret trip (a surprise): only these members can see it; null for a
   * normal trip. Everyone else's screens, calendar and notifications never
   * see it (the database hides it). "Reveal trip" sets it back to null.
   */
  visible_to?: string[] | null;
}

export interface TripParticipant {
  trip_id: string;
  household_id: string;
  member_id: string;
  /** Null = from the start of the trip. */
  join_date: string | null;
  /** Null = until the end of the trip. */
  leave_date: string | null;
}

export interface TripStay {
  id: string;
  trip_id: string;
  household_id: string;
  name: string;
  location: string;
  check_in: string;
  /** The morning you leave: the last night is the day before. */
  check_out: string;
  booking_ref: string;
  notes: string;
  created_at: string;
}

export interface TripPlan {
  id: string;
  trip_id: string;
  household_id: string;
  day: string;
  /** "07:30:00" or null for no particular time. */
  time: string | null;
  title: string;
  details: string;
  created_at: string;
}

export interface TripChecklistItem {
  id: string;
  trip_id: string;
  household_id: string;
  /** The group it's in (one level); null = top level. */
  parent_id: string | null;
  text: string;
  done: boolean;
  /** Who it's for; null = shared. */
  member_id: string | null;
  sort_order: number;
  created_at: string;
}

/** A saved packing list: top-level items, each optionally a group. */
export interface ChecklistTemplate {
  id: string;
  household_id: string;
  name: string;
  items: Array<{ text: string; children?: string[] }>;
  created_at: string;
}

export const BUDGET_CATEGORIES = ["Transport", "Accommodation", "Food & drink", "Activities", "Shopping", "Visas & fees", "Other"] as const;
export type BudgetCategory = (typeof BUDGET_CATEGORIES)[number];

export interface TripBudgetItem {
  id: string;
  trip_id: string;
  household_id: string;
  title: string;
  category: BudgetCategory;
  amount_cents: number;
  currency: string;
  paid: boolean;
  date: string | null;
  created_at: string;
}

/** 1 unit of `currency` = `rate` units of the trip's home currency. */
export interface TripRate {
  trip_id: string;
  household_id: string;
  currency: string;
  /** Numeric from Postgres arrives as a string. */
  rate: number | string;
}

export const DOCUMENT_CATEGORIES = ["Flight", "Hotel", "Booking", "Ticket", "Visa", "Insurance", "Other"] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export interface TripDocument {
  id: string;
  trip_id: string;
  household_id: string;
  name: string;
  category: DocumentCategory;
  /** Path in the private trip-documents bucket. */
  storage_path: string;
  content_type: string;
  size_bytes: number;
  expiry_date: string | null;
  created_by: string | null;
  created_at: string;
}

/** Passport, ID card or driving licence: expiry and the 1Password link, never the number (or BSN). */
export interface MemberId {
  id: string;
  household_id: string;
  member_id: string;
  kind: "passport" | "id_card" | "drivers_license";
  country: string;
  expiry_date: string;
  onepassword_url: string | null;
  /** Full name exactly as printed on the document. */
  holder_name: string;
  issue_date: string | null;
  place_of_issue: string;
  created_at: string;
}

// -----------------------------------------------------------------------------
// Home (SmartThings)
// -----------------------------------------------------------------------------

export interface HomeConnection {
  household_id: string;
  location_name: string | null;
  status: "active" | "error";
  last_error: string | null;
  last_synced_at: string | null;
  last_event_at: string | null;
  events_enabled: boolean;
  created_at: string;
}

export interface HomeDevice {
  id: string;
  household_id: string;
  external_id: string;
  name: string;
  room: string | null;
  kind: import("./smartthings/devices").HomeDeviceKind;
  capabilities: string[];
  state: import("./smartthings/devices").DeviceState;
  present: boolean;
  updated_at: string;
}
