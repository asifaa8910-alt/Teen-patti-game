// Pure betting helpers (unit-tested, no imports).
export function chaalAmount(currentChaal: number, seen: boolean): number {
  // Blind players pay half of the seen chaal.
  return seen ? currentChaal : Math.ceil(currentChaal / 2);
}
export function raisedChaal(currentChaal: number, maxChaal: number): number {
  return Math.min(currentChaal * 2, maxChaal);
}
/** Split a pot among winners; remainder goes deterministically to the first winners in seat order. */
export function splitPot(pot: number, winnerCount: number): number[] {
  if (winnerCount <= 0) return [];
  const base = Math.floor(pot / winnerCount);
  const remainder = pot - base * winnerCount;
  return Array.from({ length: winnerCount }, (_, i) => base + (i < remainder ? 1 : 0));
}
