// Bot decision logic. Pure module: a bot only ever sees its OWN cards plus
// public table information (pot, chaal, how many players remain). It never
// peeks at another player's cards.
import { evaluateHand, type Card } from "./cards.ts";

export type BotAction = "see" | "chaal" | "raise" | "pack" | "show" | "sideshow";

export interface BotContext {
  cards: Card[];
  seen: boolean;
  contribution: number;
  boot: number;
  currentChaal: number;
  pot: number;
  activeCount: number;
  balance: number;
  /** Random source in [0,1); injected so tests are deterministic. */
  rand: () => number;
}

/** Rough hand strength 0..1 from the bot's own cards only. */
export function handStrength(cards: Card[]): number {
  if (cards.length !== 3) return 0;
  const v = evaluateHand(cards);
  const top = Math.max(...cards.map((c) => c.rank)); // 2..14
  switch (v.category) {
    case 6: return 0.97; // Trail
    case 5: return 0.9; // Pure Sequence
    case 4: return 0.8; // Sequence
    case 3: return 0.62 + (top - 2) / 12 * 0.1; // Colour
    case 2: return 0.42 + (v.tiebreak[0] - 2) / 12 * 0.18; // Pair
    default: return 0.08 + (top - 2) / 12 * 0.3; // High Card: 2-high ~0.08, A-high ~0.38
  }
}

export function decideBotAction(ctx: BotContext): BotAction {
  const r = ctx.rand();
  const callCost = ctx.seen ? ctx.currentChaal : Math.ceil(ctx.currentChaal / 2);

  if (!ctx.seen) {
    // Play a few blind rounds for flavour, then look. The longer the hand
    // goes (or the bigger the chaal), the more likely the bot peeks.
    const blindRounds = ctx.contribution / Math.max(1, ctx.boot);
    const peekChance = Math.min(0.85, 0.25 + blindRounds * 0.18 + (ctx.currentChaal > ctx.boot * 4 ? 0.25 : 0));
    if (r < peekChance) return "see";
    return "chaal"; // blind
  }

  const s = handStrength(ctx.cards);
  const potOdds = callCost / Math.max(1, ctx.pot + callCost); // cheap call -> stay in

  if (ctx.activeCount === 2) {
    if (s >= 0.55) return r < 0.75 ? "show" : "raise";
    if (s >= 0.38) return r < 0.5 ? "chaal" : "show";
    if (s < 0.22 && potOdds > 0.25) return "pack";
    return r < 0.65 ? "chaal" : "pack";
  }

  // 3+ players still in.
  if (s >= 0.8) return r < 0.7 ? "raise" : "chaal"; // Sequence or better: build the pot
  if (s >= 0.6) return r < 0.3 ? "raise" : "chaal";
  if (s >= 0.42) return r < 0.85 ? "chaal" : "pack"; // decent pair
  if (s >= 0.3) return potOdds < 0.2 || r < 0.45 ? "chaal" : "pack"; // ace/king high
  // Weak hand: mostly pack, occasionally float a cheap chaal.
  return potOdds < 0.12 && r < 0.35 ? "chaal" : "pack";
}
