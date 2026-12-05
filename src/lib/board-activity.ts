/**
 * "Someone is using the board right now" signals that aren't taps.
 *
 * The board goes back to the clock after 2 minutes without a touch. Talking
 * to the voice helper isn't touching, so while it's listening or thinking it
 * marks the board busy and the idle countdown waits (board-shell.tsx).
 */

const busy = new Set<string>();

/** Step 1: mark (or clear) one reason the board is busy. */
export function setBoardBusy(reason: string, isBusy: boolean): void {
  if (isBusy) busy.add(reason);
  else busy.delete(reason);
}

/** Step 2: is anything keeping the board busy? */
export function isBoardBusy(): boolean {
  return busy.size > 0;
}
