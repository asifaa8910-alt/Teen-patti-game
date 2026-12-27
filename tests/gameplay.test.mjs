import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newRoom, joinRoom, applyAction, applyAdminAction, tickAutoNextRound, publicView,
} from "../lib/engine.ts";
import { CONFIG } from "../lib/config.ts";

function twoPlayerRoom(boot = 100) {
  const state = newRoom("PLAY01", 2, false, "admin1", "Admin", { boot });
  joinRoom(state, "guest1", "Guest");
  const balances = new Map([["admin1", 10000], ["guest1", 10000]]);
  return { state, balances, txs: [] };
}
const turnId = (state) => state.seats[state.turnIndex].playerId;
const other = (id) => (id === "admin1" ? "guest1" : "admin1");

test("blind play: blind chaal deducts half, stays blind, turn advances", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  assert.equal(state.currentChaal, 200); // seen chaal; blind pays 100
  const first = turnId(state);
  const before = balances.get(first);
  applyAction(state, balances, txs, first, "chaal"); // Play Blind
  assert.equal(balances.get(first), before - 100);
  assert.equal(state.seats.find((s) => s.playerId === first).seen, false);
  assert.equal(state.pot, 300); // 2x boot + 100 blind
  assert.equal(turnId(state), other(first));
  assert.ok(txs.some((t) => t.playerId === first && t.amount === -100 && t.reason === "blind"));
});

test("blind raise: doubles chaal, pays blind half of the new chaal, stays blind", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  const first = turnId(state);
  const before = balances.get(first);
  applyAction(state, balances, txs, first, "raise");
  assert.equal(state.currentChaal, 400);
  assert.equal(balances.get(first), before - 200);
  assert.equal(state.seats.find((s) => s.playerId === first).seen, false);
});

test("own cards are withheld from the client until seen; opponents always hidden", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  let view = publicView(state, "admin1", balances);
  const meBlind = view.seats.find((s) => s.playerId === "admin1");
  assert.equal(meBlind.cards.length, 3);
  assert.ok(meBlind.cards.every((c) => c === null), "blind self must not receive card faces");
  assert.equal(meBlind.handName, null);
  assert.ok(view.seats.find((s) => s.playerId === "guest1").cards.every((c) => c === null));

  applyAction(state, balances, txs, "admin1", "see");
  view = publicView(state, "admin1", balances);
  const meSeen = view.seats.find((s) => s.playerId === "admin1");
  assert.ok(meSeen.cards.every((c) => c && typeof c.rank === "number"), "seen self receives faces");
  assert.ok(meSeen.handName);
  // Guest still cannot see admin's cards.
  const guestView = publicView(state, "guest1", balances);
  assert.ok(guestView.seats.find((s) => s.playerId === "admin1").cards.every((c) => c === null));
  assert.ok(guestView.seats.find((s) => s.playerId === "guest1").cards.every((c) => c === null));
});

test("auto next round: starts after the winner pause, boot deducted exactly once", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  // First player packs -> other wins immediately.
  applyAction(state, balances, txs, turnId(state), "pack");
  assert.equal(state.status, "finished");
  assert.equal(state.winnerIds.length, 1);
  assert.ok(state.roundEndedAt > 0);
  const view = publicView(state, "admin1", balances);
  assert.equal(view.nextRoundAt, state.roundEndedAt + CONFIG.autoNextRoundDelayMs);
  const balancesAfterWin = new Map(balances);

  // Too early: no start, no boot.
  assert.equal(tickAutoNextRound(state, balances, txs, state.roundEndedAt + 1000), false);
  assert.equal(state.status, "finished");
  assert.deepEqual([...balances], [...balancesAfterWin]);

  // After the pause: round 2 deals automatically, boot once each.
  const later = state.roundEndedAt + CONFIG.autoNextRoundDelayMs + 1;
  assert.equal(tickAutoNextRound(state, balances, txs, later), true);
  assert.equal(state.status, "playing");
  assert.equal(state.round, 2);
  assert.equal(state.pot, 200);
  for (const id of ["admin1", "guest1"])
    assert.equal(balances.get(id), balancesAfterWin.get(id) - 100);
  assert.ok(state.seats.every((s) => s.cards.length === 3 && !s.seen && !s.packed));

  // Concurrent/duplicate polls cannot double-deal or double-boot.
  assert.equal(tickAutoNextRound(state, balances, txs, later + 60000), false);
  assert.equal(state.round, 2);
  assert.equal(state.pot, 200);
});

test("auto next round: broke player sits out, admin grant unblocks a stuck table", () => {
  const state = newRoom("PLAY02", 3, false, "admin1", "Admin", { boot: 100 });
  joinRoom(state, "guest1", "Guest");
  joinRoom(state, "guest2", "Guest2");
  const balances = new Map([["admin1", 10000], ["guest1", 10000], ["guest2", 150]]);
  const txs = [];
  applyAction(state, balances, txs, "admin1", "start");
  // Everyone packs until one winner remains.
  for (let i = 0; i < 5 && state.status === "playing"; i++)
    applyAction(state, balances, txs, turnId(state), "pack");
  assert.equal(state.status, "finished");
  balances.set("guest2", 50); // below boot
  const later = state.roundEndedAt + CONFIG.autoNextRoundDelayMs + 1;
  assert.equal(tickAutoNextRound(state, balances, txs, later), true);
  assert.equal(state.status, "playing");
  const broke = state.seats.find((s) => s.playerId === "guest2");
  assert.equal(broke.sittingOut, true);
  assert.equal(broke.cards.length, 0);
  assert.equal(balances.get("guest2"), 50); // no boot taken
  assert.equal(state.pot, 200); // only the two eligible players paid boot
});

test("auto next round: fewer than 2 eligible stays finished until admin grants", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  applyAction(state, balances, txs, turnId(state), "pack");
  assert.equal(state.status, "finished");
  balances.set("guest1", 10); // below boot
  const later = state.roundEndedAt + CONFIG.autoNextRoundDelayMs + 1;
  assert.equal(tickAutoNextRound(state, balances, txs, later), false);
  assert.equal(state.status, "finished");
  assert.match(state.message, /admin can assign coins/);
  applyAdminAction(state, balances, txs, "admin1", "admin_grant_player", { amount: 1000, targetId: "guest1" });
  assert.equal(tickAutoNextRound(state, balances, txs, later + 1000), true);
  assert.equal(state.status, "playing");
  assert.equal(state.round, 2);
});

test("showdown sets winnerHand and reveals contenders for the centre banner", () => {
  const { state, balances, txs } = twoPlayerRoom(100);
  applyAction(state, balances, txs, "admin1", "start");
  const first = turnId(state);
  applyAction(state, balances, txs, first, "show");
  assert.equal(state.status, "finished");
  assert.ok(state.winnerHand, "winner hand name recorded");
  const view = publicView(state, "admin1", balances);
  assert.equal(view.winnerHand, state.winnerHand);
  assert.ok(view.seats.every((s) => s.cards.every((c) => c && typeof c.rank === "number")),
    "showdown cards revealed to everyone");
});
