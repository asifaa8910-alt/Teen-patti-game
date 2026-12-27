import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newRoom, joinRoom, applyAction, applyAdminAction, tickBots, publicView,
} from "../lib/engine.ts";
import { decideBotAction, handStrength } from "../lib/bots.ts";

const C = (rank, suit) => ({ rank, suit });

function twoPlayerRoom() {
  const state = newRoom("TEST01", 2, false, "admin1", "Admin");
  joinRoom(state, "guest1", "Guest");
  const balances = new Map([["admin1", 10000], ["guest1", 10000]]);
  return { state, balances, txs: [] };
}

test("admin grants coins to all players: balances + ledger correct", () => {
  const { state, balances, txs } = twoPlayerRoom();
  applyAdminAction(state, balances, txs, "admin1", "admin_grant_all", { amount: 1000 });
  assert.equal(balances.get("admin1"), 11000);
  assert.equal(balances.get("guest1"), 11000);
  assert.equal(txs.length, 2);
  assert.ok(txs.every((t) => t.amount === 1000 && t.reason === "admin_grant_all"));
  assert.match(state.message, /every player/);
});

test("admin grants coins to one player only", () => {
  const { state, balances, txs } = twoPlayerRoom();
  applyAdminAction(state, balances, txs, "admin1", "admin_grant_player", { amount: 500, targetId: "guest1" });
  assert.equal(balances.get("admin1"), 10000);
  assert.equal(balances.get("guest1"), 10500);
  assert.deepEqual(txs, [{ playerId: "guest1", amount: 500, reason: "admin_grant" }]);
});

test("non-admin cannot grant coins or use admin controls", () => {
  const { state, balances, txs } = twoPlayerRoom();
  assert.throws(
    () => applyAdminAction(state, balances, txs, "guest1", "admin_grant_all", { amount: 1000 }),
    /Only the table admin/);
  assert.throws(
    () => applyAdminAction(state, balances, txs, "guest1", "admin_kick", { targetId: "admin1" }),
    /Only the table admin/);
  assert.equal(balances.get("guest1"), 10000);
  assert.equal(txs.length, 0);
});

test("grant cap and validation are enforced", () => {
  const { state, balances, txs } = twoPlayerRoom();
  assert.throws(() => applyAdminAction(state, balances, txs, "admin1", "admin_grant_all", { amount: 50001 }), /between 10 and/);
  assert.throws(() => applyAdminAction(state, balances, txs, "admin1", "admin_grant_all", { amount: 5 }), /between 10 and/);
  assert.throws(() => applyAdminAction(state, balances, txs, "admin1", "admin_grant_player", { amount: 100, targetId: "nobody" }), /not at this table/);
});

test("admin table options: boot, lock, public toggle, transfer, kick", () => {
  const { state, balances, txs } = twoPlayerRoom();
  applyAdminAction(state, balances, txs, "admin1", "admin_set_boot", { amount: 200 });
  assert.equal(state.boot, 200);
  assert.throws(() => applyAdminAction(state, balances, txs, "admin1", "admin_set_boot", { amount: 123 }), /Boot must be one of/);
  applyAdminAction(state, balances, txs, "admin1", "admin_set_locked", { locked: true });
  assert.throws(() => joinRoom(state, "late1", "Late"), /locked/);
  applyAdminAction(state, balances, txs, "admin1", "admin_set_public", { isPublic: true });
  assert.equal(state.isPublic, true);
  applyAdminAction(state, balances, txs, "admin1", "admin_transfer", { targetId: "guest1" });
  assert.equal(state.hostId, "guest1");
  // Old admin has lost admin rights; new admin can kick.
  assert.throws(() => applyAdminAction(state, balances, txs, "admin1", "admin_grant_all", { amount: 100 }), /Only the table admin/);
  applyAdminAction(state, balances, txs, "guest1", "admin_kick", { targetId: "admin1" });
  assert.equal(state.seats.find((s) => s.playerId === "admin1").left, true);
});

test("admin reset mid-round refunds every contribution", () => {
  const { state, balances, txs } = twoPlayerRoom();
  applyAction(state, balances, txs, "admin1", "start");
  assert.equal(state.pot, 200);
  assert.equal(balances.get("admin1"), 9900);
  applyAdminAction(state, balances, txs, "admin1", "admin_reset_round", {});
  assert.equal(state.status, "waiting");
  assert.equal(state.pot, 0);
  assert.equal(balances.get("admin1"), 10000);
  assert.equal(balances.get("guest1"), 10000);
  assert.ok(txs.some((t) => t.reason === "round_reset_refund"));
});

test("only the admin can start a round", () => {
  const { state, balances, txs } = twoPlayerRoom();
  assert.throws(() => applyAction(state, balances, txs, "guest1", "start"), /Only the table admin/);
});

test("bot decisions: weak seen hand packs, strong hand raises/shows, blind play exists", () => {
  const base = { seen: true, contribution: 300, boot: 100, currentChaal: 400, pot: 600, activeCount: 3, balance: 5000 };
  const weak = decideBotAction({ ...base, cards: [C(2, "S"), C(5, "H"), C(9, "D")], rand: () => 0.9 });
  assert.equal(weak, "pack");
  const trail = decideBotAction({ ...base, cards: [C(14, "S"), C(14, "H"), C(14, "D")], rand: () => 0.1 });
  assert.equal(trail, "raise");
  const headsUp = decideBotAction({ ...base, activeCount: 2, cards: [C(13, "S"), C(12, "S"), C(11, "S")], rand: () => 0.1 });
  assert.equal(headsUp, "show");
  const blind = decideBotAction({ ...base, seen: false, contribution: 100, cards: [C(2, "S"), C(5, "H"), C(9, "D")], rand: () => 0.99 });
  assert.equal(blind, "chaal"); // stays blind sometimes
  assert.ok(handStrength([C(14, "S"), C(14, "H"), C(14, "D")]) > handStrength([C(14, "S"), C(10, "H"), C(6, "D")]));
  assert.ok(handStrength([C(14, "S"), C(10, "H"), C(6, "D")]) > handStrength([C(9, "S"), C(5, "H"), C(2, "D")]));
});

test("bot table: admin adds bots, round plays out, bot cards stay hidden, coins conserve", () => {
  const state = newRoom("BOT001", 3, false, "human1", "Human", { mode: "bots", boot: 100 });
  const balances = new Map([["human1", 10000]]);
  const txs = [];
  applyAdminAction(state, balances, txs, "human1", "admin_add_bot", {});
  applyAdminAction(state, balances, txs, "human1", "admin_add_bot", {});
  const bots = state.seats.filter((s) => s.isBot);
  assert.equal(bots.length, 2);
  assert.ok(bots.every((b) => balances.get(b.playerId) === 5000));

  applyAction(state, balances, txs, "human1", "start");
  assert.equal(state.status, "playing");
  assert.equal(state.pot, 300);

  // Human's view must not contain bot cards.
  const view = publicView(state, "human1", balances);
  for (const seat of view.seats.filter((s) => s.isBot))
    assert.ok(seat.cards.every((c) => c === null), "bot cards hidden before showdown");

  // Drive the hand: human plays chaal/show when asked; bots act via tickBots.
  let now = Date.now() + 10000;
  for (let step = 0; step < 200 && state.status === "playing"; step++) {
    now += 1000;
    if (tickBots(state, balances, txs, now, () => 0.5)) continue;
    const turn = state.seats[state.turnIndex];
    if (turn.playerId === "human1") {
      const active = state.seats.filter((s) => !s.packed && !s.left).length;
      applyAction(state, balances, txs, "human1", active === 2 ? "show" : "chaal");
    } else break; // should not happen: bot turn is handled by tickBots
  }
  assert.equal(state.status, "finished");
  const total = [...balances.values()].reduce((a, b) => a + b, 0);
  assert.equal(total, 20000); // 10000 human + 2 x 5000 bots, nothing created/lost
  assert.ok([...balances.values()].every((b) => b >= 0));
});

test("admin can remove a bot and grant coins to a bot seat", () => {
  const state = newRoom("BOT002", 4, false, "human1", "Human", { mode: "bots" });
  const balances = new Map([["human1", 10000]]);
  const txs = [];
  applyAdminAction(state, balances, txs, "human1", "admin_add_bot", {});
  const bot = state.seats.find((s) => s.isBot);
  applyAdminAction(state, balances, txs, "human1", "admin_grant_player", { amount: 1000, targetId: bot.playerId });
  assert.equal(balances.get(bot.playerId), 6000);
  applyAdminAction(state, balances, txs, "human1", "admin_remove_bot", { targetId: bot.playerId });
  assert.equal(state.seats.find((s) => s.playerId === bot.playerId).left, true);
});
