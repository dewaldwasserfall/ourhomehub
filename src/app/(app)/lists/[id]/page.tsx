/**
 * A single list (Groceries, To-do, ...).
 *
 * Layout, top to bottom:
 *   1. Suggested for you: lines the engine added, with the iridescent edge
 *   2. Open lines, grouped by aisle on shopping lists
 *   3. Completed: collapsible, with Clear
 *   4. Privacy: "Make private" / "Make shared" (adults, see below)
 *   5. The composer, floating above the tab bar
 *
 * Private lists: only the adult who owns one sees it. Only the person who
 * made a shared list can make it private (older lists: the household owner),
 * and only the owner can share it again. The database enforces all of this;
 * the page just shows the switch to the people who may use it.
 */
"use client";

import { AnimatePresence } from "framer-motion";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Composer } from "@/components/composer";
import { EditEntrySheet, type EntryEdits } from "@/components/edit-entry-sheet";
import { EntryRow } from "@/components/entry-row";
import { useHousehold } from "@/components/household-context";
import { ChevronDownIcon, ChevronLeftIcon, GlowSparkle, LockIcon } from "@/components/icons";
import { Navbar } from "@/components/navbar";
import { useToast } from "@/components/toast";
import { categoryRank, guessCategory } from "@/lib/categories";
import { friendlyError } from "@/lib/errors";
import { dateKey } from "@/lib/calendar/time";
import { describeDay } from "@/lib/plan";
import { canTick } from "@/lib/roles";
import { enqueue, isNetworkError } from "@/lib/offline";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import type { ItemWithPattern, ListEntryWithItem } from "@/lib/types";
import { useListData } from "@/lib/use-list-data";

/** How long a ticked line stays in place (showing its check) before moving. */
const TICK_SETTLE_MS = 650;

export default function ListPage() {
  const { id } = useParams<{ id: string }>();
  const supabase = getSupabaseBrowserClient();
  const { me, members, household, meIsAdult, memberByUserId, memberById } = useHousehold();
  const { list, entries, catalogue, loading, notFound, reload, reloadCatalogue, setStatus, removeEntry, clearCompleted, addPendingLine } =
    useListData(id);
  const toast = useToast();

  const [editing, setEditing] = useState<ListEntryWithItem | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  // Lines that show a tick but haven't moved to Completed yet.
  const [settling, setSettling] = useState<Set<string>>(new Set());
  const settleTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const isShopping = list?.type === "shopping";
  const isPrivate = !!list?.owner_member;
  // Who may make this shared list private: its maker (older lists with no
  // maker recorded: the household owner). Never the default Groceries list.
  const canMakePrivate =
    !!list && meIsAdult && !isPrivate && !list.is_default &&
    (list.created_by === me.id || (list.created_by === null && me.role === "owner"));
  // A second tap confirms; the first one arms it for a few seconds.
  const [confirmPrivacy, setConfirmPrivacy] = useState(false);
  useEffect(() => {
    if (!confirmPrivacy) return;
    const t = setTimeout(() => setConfirmPrivacy(false), 4000);
    return () => clearTimeout(t);
  }, [confirmPrivacy]);

  // ---------------------------------------------------------------------------
  // Step 1: split lines into sections.
  // ---------------------------------------------------------------------------
  const { suggested, groups, completed, openItemIds, openCount } = useMemo(() => {
    const open = entries.filter((e) => e.status === "open");
    const suggestedLines = open.filter((e) => e.source === "suggested");
    const manualLines = open.filter((e) => e.source !== "suggested");

    // Shopping: group by aisle in store order. To-do: one group, dated lines
    // first (soonest first), then undated ones in the order they were added.
    if (!isShopping) {
      manualLines.sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
    }
    const byCategory = new Map<string, ListEntryWithItem[]>();
    for (const line of manualLines) {
      // Private shopping lines have no catalogue item: guess the aisle from the text.
      const key = isShopping ? (line.item?.category ?? guessCategory(line.text)) : "To do";
      byCategory.set(key, [...(byCategory.get(key) ?? []), line]);
    }
    const grouped = [...byCategory.entries()].sort(([a], [b]) => categoryRank(a) - categoryRank(b));

    return {
      suggested: suggestedLines,
      groups: grouped,
      completed: entries.filter((e) => e.status === "done"),
      openItemIds: new Set(open.map((e) => e.item_id).filter(Boolean) as string[]),
      openCount: open.length,
    };
  }, [entries, isShopping]);

  // ---------------------------------------------------------------------------
  // Step 2: actions.
  // ---------------------------------------------------------------------------

  /** Tick or untick. Ticking shows the check first, then moves the line. */
  const toggle = useCallback(
    (entry: ListEntryWithItem) => {
      // Second tap while settling: cancel the tick.
      const pending = settleTimers.current.get(entry.id);
      if (pending) {
        clearTimeout(pending);
        settleTimers.current.delete(entry.id);
        setSettling((s) => new Set([...s].filter((x) => x !== entry.id)));
        return;
      }

      if (entry.status === "done") {
        setStatus(entry.id, "open").then((err) => err && toast.show(friendlyError(err)));
        return;
      }

      setSettling((s) => new Set(s).add(entry.id));
      const timer = setTimeout(async () => {
        settleTimers.current.delete(entry.id);
        const err = await setStatus(entry.id, "done");
        setSettling((s) => new Set([...s].filter((x) => x !== entry.id)));
        if (err) toast.show(friendlyError(err));
      }, TICK_SETTLE_MS);
      settleTimers.current.set(entry.id, timer);
    },
    [setStatus, toast],
  );

  /** Add from the composer. Returns true when saved so the input clears. */
  const add = useCallback(
    async (name: string, quantity: string | null, known?: ItemWithPattern) => {
      if (!list) return false;
      const category = isShopping ? (known?.category ?? guessCategory(name)) : null;
      const { error } = await supabase.rpc("add_entry", {
        p_list_id: list.id,
        p_text: name,
        p_quantity: quantity,
        p_category: category,
      });
      // No connection: queue it, and show it straight away as a pending line.
      if (error && isNetworkError(error)) {
        enqueue({ type: "add_entry", listId: list.id, text: name, quantity, category });
        addPendingLine(name, quantity);
        return true;
      }
      if (error) {
        toast.show(friendlyError(error));
        return false;
      }
      await reload();
      if (isShopping) reloadCatalogue();
      return true;
    },
    [supabase, list, isShopping, reload, reloadCatalogue, toast, addPendingLine],
  );

  /** "Not now" on a suggestion: the engine learns to wait longer. */
  const dismiss = useCallback(
    async (entry: ListEntryWithItem) => {
      const err = await setStatus(entry.id, "dismissed");
      toast.show(err ? friendlyError(err) : `Got it. ${entry.text} will come back a little later next time.`);
      await reload();
    },
    [setStatus, reload, toast],
  );

  /** Delete a manual line, with Undo. */
  const remove = useCallback(
    async (entry: ListEntryWithItem) => {
      const err = await removeEntry(entry.id);
      if (err) {
        toast.show(friendlyError(err));
        return;
      }
      toast.show(`Deleted ${entry.text}`, {
        label: "Undo",
        onAction: () => add(entry.text, entry.quantity, entry.item ?? undefined),
      });
    },
    [removeEntry, add, toast],
  );

  /** Save edits from the sheet. Renaming a shopping line re-links its item. */
  const saveEdits = useCallback(
    async (entry: ListEntryWithItem, edits: EntryEdits) => {
      if (!list) return;
      const renamed = edits.text !== entry.text;

      // Step 2a: shopping rename -> add under the new name, remove the old line,
      // so purchase history follows the right item.
      if (isShopping && renamed && entry.status === "open") {
        const { data: newId, error } = await supabase.rpc("add_entry", {
          p_list_id: list.id,
          p_text: edits.text,
          p_quantity: edits.quantity,
          p_category: edits.category ?? guessCategory(edits.text),
        });
        if (error) return void toast.show(friendlyError(error));
        if (newId !== entry.id) await supabase.from("list_entries").delete().eq("id", entry.id);
        if (edits.note) await supabase.from("list_entries").update({ note: edits.note }).eq("id", newId);
      } else {
        // Step 2b: plain field update.
        const { error } = await supabase
          .from("list_entries")
          .update({
            text: edits.text,
            quantity: edits.quantity,
            note: edits.note,
            // Due date and person only apply to to-dos.
            ...(isShopping ? {} : { due_date: edits.dueDate, assigned_to: edits.assignedTo }),
          })
          .eq("id", entry.id);
        if (error) return void toast.show(friendlyError(error));
      }

      // Step 2c: aisle lives on the item, so it sticks for next time.
      if (entry.item && edits.category && edits.category !== entry.item.category && !renamed) {
        await supabase.from("items").update({ category: edits.category }).eq("id", entry.item.id);
      }
      await reload();
      if (isShopping) reloadCatalogue();
    },
    [supabase, list, isShopping, reload, reloadCatalogue, toast],
  );

  const swipeAction = (entry: ListEntryWithItem) =>
    entry.source === "suggested" && entry.status === "open" ? dismiss(entry) : remove(entry);

  /**
   * To-dos: "Today", "Tomorrow", "2 days ago" (overdue in red). A child's
   * open to-do whose day has passed reads "Missed …": it has left their
   * board and Today, so a parent can delete it or give it a new date.
   */
  const today = dateKey(new Date(), household.timezone);
  const dueOf = (entry: ListEntryWithItem) => {
    if (isShopping || !entry.due_date) return undefined;
    const past = entry.due_date < today;
    const missed = past && entry.status === "open" && memberById(entry.assigned_to)?.role === "child";
    const day = describeDay(entry.due_date, today);
    return { label: missed ? `Missed ${day.toLowerCase()}` : day, overdue: past };
  };

  /** Shared per-row props: due date, assignee, and what a child may do. */
  const rowProps = (entry: ListEntryWithItem) => ({
    due: dueOf(entry),
    assignee: memberById(entry.assigned_to),
    readOnly: !meIsAdult,
    canToggle: canTick(me, isShopping ? null : entry.assigned_to),
  });

  /** Show who added a line, but only when it was someone else. */
  const addedByOther = (entry: ListEntryWithItem) =>
    entry.added_by && entry.added_by !== me.user_id ? memberByUserId(entry.added_by) : undefined;

  // ---------------------------------------------------------------------------
  // Step 2d: make the list private (only me) or shared again. Two taps.
  //          Going private unassigns open lines given to someone else
  //          (done in the database).
  // ---------------------------------------------------------------------------
  async function setPrivacy(makePrivate: boolean) {
    if (!list) return;
    if (!confirmPrivacy) {
      setConfirmPrivacy(true);
      return;
    }
    setConfirmPrivacy(false);
    const { error } = await supabase.from("lists").update({ owner_member: makePrivate ? me.id : null }).eq("id", list.id);
    if (error) {
      toast.show(friendlyError(error));
      return;
    }
    toast.show(makePrivate ? `${list.name} is now private` : `${list.name} is shared with everyone again`);
    reload();
  }

  // ---------------------------------------------------------------------------
  // Step 3: render.
  // ---------------------------------------------------------------------------
  const back = (
    <Link href="/lists" className="nav-button desktop-hide" aria-label="Back to Lists">
      <ChevronLeftIcon size={22} />
      Lists
    </Link>
  );

  if (notFound) {
    return (
      <main className="screen">
        <Navbar title="List not found" leading={back} />
        <div className="group empty">
          <span className="empty__title">This list was deleted</span>
          Go back to Lists to pick another one.
        </div>
      </main>
    );
  }

  const summary = !list
    ? undefined
    : openCount === 0
      ? "All done"
      : `${openCount} ${isShopping ? "to buy" : "to do"}${suggested.length ? `, ${suggested.length} suggested` : ""}`;

  return (
    <main className={meIsAdult ? "screen screen--with-composer" : "screen"}>
      <Navbar
        title={list?.name ?? " "}
        leading={back}
        subtitle={summary && isPrivate ? `🔒 Private · ${summary}` : summary}
      />

      {/* Loading skeleton */}
      {loading && (
        <section className="section">
          <div className="group" aria-busy="true" aria-label="Loading list">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton" />
            ))}
          </div>
        </section>
      )}

      {!loading && list && (
        <>
          {/* 1. Suggested for you */}
          {suggested.length > 0 && (
            <section className="section" aria-labelledby="suggested-heading">
              <div className="section__header">
                <span id="suggested-heading" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <GlowSparkle size={15} />
                  <span className="glow-text">Suggested for you</span>
                </span>
              </div>
              <div className="group group--suggested">
                <AnimatePresence initial={false}>
                  {suggested.map((entry) => (
                    <EntryRow
                      key={entry.id}
                      entry={entry}
                      {...rowProps(entry)}
                      checked={settling.has(entry.id)}
                      onToggle={() => toggle(entry)}
                      onEdit={() => setEditing(entry)}
                      onSwipeAction={() => swipeAction(entry)}
                      trailing={
                        meIsAdult && (
                          <button type="button" className="chip-button" onClick={() => dismiss(entry)}>
                            Not now
                          </button>
                        )
                      }
                    />
                  ))}
                </AnimatePresence>
              </div>
              <p className="section__footer">
                Added because you usually run out around now. Tick them off as you shop.
              </p>
            </section>
          )}

          {/* 2. Open lines */}
          {groups.map(([category, lines]) => (
            <section key={category} className="section">
              <div className="section__header">
                <span className="section__header-title">{category}</span>
                <span className="row__count">{lines.length}</span>
              </div>
              <div className="group">
                <AnimatePresence initial={false}>
                  {lines.map((entry) => (
                    <EntryRow
                      key={entry.id}
                      entry={entry}
                      {...rowProps(entry)}
                      checked={settling.has(entry.id)}
                      addedBy={addedByOther(entry)}
                      onToggle={() => toggle(entry)}
                      onEdit={() => setEditing(entry)}
                      onSwipeAction={() => swipeAction(entry)}
                    />
                  ))}
                </AnimatePresence>
              </div>
            </section>
          ))}

          {/* Empty state */}
          {openCount === 0 && (
            <section className="section">
              <div className="group empty">
                <span className="empty__title">{completed.length ? "Everything's ticked off" : "Nothing here yet"}</span>
                {!meIsAdult
                  ? "Nothing for you to do here."
                  : isShopping
                    ? "Add what you need below. Try “2 milk” or “500g mince”."
                    : "Add the first thing below."}
              </div>
            </section>
          )}

          {/* 3. Completed */}
          {completed.length > 0 && (
            <section className="section">
              <div className="section__header">
                <button
                  type="button"
                  className="section__header-title"
                  style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--ink-2)" }}
                  aria-expanded={showCompleted}
                  onClick={() => setShowCompleted((v) => !v)}
                >
                  Completed ({completed.length})
                  <ChevronDownIcon
                    size={14}
                    style={{ transform: showCompleted ? "none" : "rotate(-90deg)", transition: "transform .2s" }}
                  />
                </button>
                {meIsAdult && (
                <button
                  type="button"
                  className="section__header-action"
                  onClick={async () => {
                    const err = await clearCompleted();
                    if (err) toast.show(friendlyError(err));
                  }}
                >
                  Clear
                </button>
                )}
              </div>
              {showCompleted && (
                <div className="group">
                  <AnimatePresence initial={false}>
                    {completed.map((entry) => (
                      <EntryRow
                        key={entry.id}
                        entry={entry}
                        {...rowProps(entry)}
                        checked
                        onToggle={() => toggle(entry)}
                        onEdit={() => setEditing(entry)}
                        onSwipeAction={() => remove(entry)}
                      />
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </section>
          )}

          {/* 4. Privacy: only for the owner, or whoever may make it private */}
          {(isPrivate || canMakePrivate) && (
            <section className="section">
              <div className="group">
                {isPrivate && (
                  <div className="row">
                    <span className="row__icon" style={{ background: "#8e8e93" }}>
                      <LockIcon size={17} strokeWidth={2} />
                    </span>
                    <span className="row__body">
                      <span className="row__title">Private list</span>
                      <span className="row__subtitle">
                        Only you can see it. It isn&rsquo;t on anyone else&rsquo;s Lists or Today, the board or notifications.
                      </span>
                    </span>
                  </div>
                )}
                <button type="button" className="row row--pressable" onClick={() => void setPrivacy(!isPrivate)}>
                  <span className="row__body row__title" style={{ color: "var(--accent)" }}>
                    {isPrivate
                      ? confirmPrivacy
                        ? "Tap again to share it with everyone"
                        : "Make shared"
                      : confirmPrivacy
                        ? "Tap again to hide it from everyone else"
                        : "Make private"}
                  </span>
                </button>
              </div>
              {!isPrivate && confirmPrivacy && (
                <p className="section__footer">
                  Only you will see it. Open to-dos given to someone else become yours.
                </p>
              )}
            </section>
          )}

          {/* Children read lists; only adults add to them. */}
          {meIsAdult && (
            <Composer
              placeholder={`Add to ${list.name}`}
              catalogue={isShopping ? catalogue : undefined}
              openItemIds={openItemIds}
              onAdd={add}
            />
          )}
        </>
      )}

      <EditEntrySheet
        entry={editing}
        listType={list?.type ?? "shopping"}
        onClose={() => setEditing(null)}
        onSave={saveEdits}
        onDelete={(entry) => swipeAction(entry)}
        // A private list's lines are only for its owner.
        members={isPrivate ? members.filter((m) => m.id === me.id) : members}
      />
      {toast.node}
    </main>
  );
}
