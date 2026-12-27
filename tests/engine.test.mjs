import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDeck, shuffleDeck, evaluateHand, compareHands } from "../lib/cards.ts";
import { chaalAmount, raisedChaal, splitPot } from "../lib/betting.ts";

const C = (rank, suit) => ({ rank, suit });

test("deck has 52 unique cards, dealing 3 each to 4 players has no duplicates", () => {
  const deck = buildDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((c) => `${c.rank}${c.suit}`)).size, 52);
  const dealt = deck.slice(0, 12);
  assert.equal(new Set(dealt.map((c) => `${c.rank}${c.suit}`)).size, 12);
});

test("shuffle keeps all cards", () => {
  let seed = 42;
  const rand = (max) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % max; };
  const shuffled = shuffleDeck(buildDeck(), rand);
  assert.equal(new Set(shuffled.map((c) => `${c.rank}${c.suit}`)).size, 52);
});

test("hand categories rank Trail > Pure Sequence > Sequence > Colour > Pair > High Card", () => {
  const trail = [C(14, "S"), C(14, "H"), C(14, "D")];
  const pureSeq = [C(13, "S"), C(12, "S"), C(11, "S")];
  const seq = [C(13, "S"), C(12, "H"), C(11, "D")];
  const colour = [C(14, "S"), C(10, "S"), C(6, "S")];
  const pair = [C(14, "S"), C(14, "H"), C(6, "D")];
  const high = [C(14, "S"), C(10, "H"), C(6, "D")];
  assert.equal(evaluateHand(trail).name, "Trail");
  assert.equal(evaluateHand(pureSeq).name, "Pure Sequence");
  assert.equal(evaluateHand(seq).name, "Sequence");
  assert.equal(evaluateHand(colour).name, "Colour");
  assert.equal(evaluateHand(pair).name, "Pair");
  assert.equal(evaluateHand(high).name, "High Card");
  const ordered = [trail, pureSeq, seq, colour, pair, high];
  for (let i = 0; i < ordered.length - 1; i++)
    assert.ok(compareHands(ordered[i], ordered[i + 1]) > 0, `rank ${i} beats ${i + 1}`);
});

test("sequence ordering: A-K-Q highest, then A-2-3, then K-Q-J", () => {
  const akq = [C(14, "S"), C(13, "H"), C(12, "D")];
  const a23 = [C(14, "S"), C(2, "H"), C(3, "D")];
  const kqj = [C(13, "S"), C(12, "H"), C(11, "D")];
  const low = [C(4, "S"), C(3, "H"), C(2, "D")];
  assert.ok(compareHands(akq, a23) > 0);
  assert.ok(compareHands(a23, kqj) > 0);
  assert.ok(compareHands(kqj, low) > 0);
});

test("tie-breaks: pair kicker, colour/high-card ranks, exact tie", () => {
  assert.ok(compareHands([C(9, "S"), C(9, "H"), C(14, "D")], [C(9, "C"), C(9, "D"), C(13, "S")]) > 0);
  assert.ok(compareHands([C(14, "S"), C(10, "S"), C(6, "S")], [C(14, "H"), C(10, "H"), C(5, "H")]) > 0);
  assert.equal(compareHands([C(14, "S"), C(10, "H"), C(6, "D")], [C(14, "C"), C(10, "D"), C(6, "S")]), 0);
  assert.ok(compareHands([C(2, "S"), C(2, "H"), C(2, "D")], [C(14, "S"), C(13, "S"), C(12, "S")]) > 0, "lowest trail beats highest pure sequence");
});

test("blind pays half of chaal, raise doubles up to the cap", () => {
  assert.equal(chaalAmount(200, true), 200);
  assert.equal(chaalAmount(200, false), 100);
  assert.equal(raisedChaal(200, 1600), 400);
  assert.equal(raisedChaal(1600, 1600), 1600);
});

test("pot split: 4 players boot 100 + 200 each = 1200 to one winner; ties split with deterministic remainder", () => {
  assert.deepEqual(splitPot(1200, 1), [1200]);
  assert.deepEqual(splitPot(1200, 2), [600, 600]);
  assert.deepEqual(splitPot(1000, 3), [334, 333, 333]);
  assert.equal(splitPot(1000, 3).reduce((a, b) => a + b, 0), 1000);
});
