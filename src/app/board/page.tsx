/**
 * The Family board's resting screen (and the tablet's start address): a giant
 * clock with today's date, plus a timer and a stopwatch. Today and Calendar
 * are the other tabs; the board comes back here after 2 minutes without a
 * touch. See board-clock.tsx and board-shell.tsx.
 */
"use client";

import { BoardClock } from "@/components/board/board-clock";

export default function BoardClockPage() {
  return <BoardClock />;
}
