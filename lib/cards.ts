// Teen Patti cards + hand evaluator. Pure module (crypto injected by caller for shuffle seed source in engine).
export type Suit = "S" | "H" | "D" | "C";
export interface Card { rank: number; suit: Suit } // rank 2..14 (14 = Ace)

export const RANK_LABEL: Record<number, string> = { 11: "J", 12: "Q", 13: "K", 14: "A" };
export function rankLabel(r: number): string { return RANK_LABEL[r] ?? String(r); }

export function buildDeck(): Card[] {
  const suits: Suit[] = ["S", "H", "D", "C"];
  const deck: Card[] = [];
  for (const suit of suits) for (let rank = 2; rank <= 14; rank++) deck.push({ rank, suit });
  return deck;
}

/** Fisher-Yates shuffle using a cryptographically secure random source. */
export function shuffleDeck(deck: Card[], randomInt: (maxExclusive: number) => number): Card[] {
  const d = [...deck];
  for (let i = d.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

export interface HandValue {
  category: number; // 6 Trail .. 1 High Card
  name: string;
  tiebreak: number[]; // compared lexicographically within a category
}

// Sequence strength: A-K-Q highest, then A-2-3, then K-Q-J down to 4-3-2.
function sequenceStrength(ranksDesc: number[]): number | null {
  const [a, b, c] = ranksDesc;
  if (a === 14 && b === 13 && c === 12) return 13; // A-K-Q
  if (a === 14 && b === 3 && c === 2) return 12; // A-2-3
  if (a - b === 1 && b - c === 1) return a - 3; // K-Q-J => 10 ... 4-3-2 => 1
  return null;
}

export function evaluateHand(cards: Card[]): HandValue {
  if (cards.length !== 3) throw new Error("A Teen Patti hand has exactly 3 cards");
  const ranks = cards.map((c) => c.rank).sort((x, y) => y - x);
  const flush = cards.every((c) => c.suit === cards[0].suit);
  const seq = sequenceStrength(ranks);

  if (ranks[0] === ranks[1] && ranks[1] === ranks[2])
    return { category: 6, name: "Trail", tiebreak: [ranks[0]] };
  if (seq !== null && flush)
    return { category: 5, name: "Pure Sequence", tiebreak: [seq] };
  if (seq !== null)
    return { category: 4, name: "Sequence", tiebreak: [seq] };
  if (flush)
    return { category: 3, name: "Colour", tiebreak: ranks };
  if (ranks[0] === ranks[1] || ranks[1] === ranks[2]) {
    const pairRank = ranks[0] === ranks[1] ? ranks[0] : ranks[1];
    const kicker = ranks.find((r) => r !== pairRank) ?? 0;
    return { category: 2, name: "Pair", tiebreak: [pairRank, kicker] };
  }
  return { category: 1, name: "High Card", tiebreak: ranks };
}

/** >0 if a beats b, <0 if b beats a, 0 on an exact tie. */
export function compareHands(a: Card[], b: Card[]): number {
  const va = evaluateHand(a), vb = evaluateHand(b);
  if (va.category !== vb.category) return va.category - vb.category;
  for (let i = 0; i < Math.max(va.tiebreak.length, vb.tiebreak.length); i++) {
    const d = (va.tiebreak[i] ?? 0) - (vb.tiebreak[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
