import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newRoom, joinRoom, applyAction, tick, tickBots, tickDue, publicView, makeBotSeat,
} from "../lib/engine.ts";

// 3-player room, round started, everyone seen, cards forced, turn = asker.
// Seat order: host, guest, third. Asker = guest, beside target = host.
function setup({ askerCards, targetCards, thirdCards } = {}) {
  const state = newRoom("SS0001", 3, false, "host", "Host", { boot: 100 });
  joinRoom(state, "guest", "Guest");
  joinRoom(state, "third", "Third");
  const balances = new Map([["host", 10000], ["guest", 10000], ["third", 10000]]);
  const txs = [];
  applyAction(state, balances, txs, "host", "start");
  const cards = {
    host: targetCards ?? [{ rank: 14, suit: "S" }, { rank: 14, suit: "H" }, { rank: 14, suit: "D" }], // trail A
    guest: askerCards ?? [{ rank: 2, suit: "S" }, { rank: 5, suit: "H" }, { rank: 9, suit: "D" }], // high card
    third: thirdCards ?? [{ rank: 3, suit: "S" }, { rank: 6, suit: "H" }, { rank: 10, suit: "D" }],
  };
  for (const s of state.seats) { s.cards = cards[s.playerId]; s.seen = true; }
  state.turnIndex = state.seats.findIndex((s) => s.playerId === "guest");
  state.turnDeadline = Date.now() + 30000;
  return { state, balances, txs };
}
const seat = (state, id) => state.seats.find((s) => s.playerId === id);

test("sideshow creates pending request, no coins move, other actions blocked", () => {
  const { state, balances, txs } = setup();
  const potBefore = state.pot;
  applyAction(state, balances, txs, "guest", "sideshow");
  assert.equal(state.pendingSideShow.fromId, "guest");
  assert.equal(state.pendingSideShow.toId, "host");
  assert.ok(state.pendingSideShow.expiresAt > Date.now());
  assert.equal(state.pot, potBefore);
  assert.equal(seat(state, "guest").packed, false);
  assert.equal(state.seats[state.turnIndex].playerId, "guest"); // turn stays
  assert.throws(() => applyAction(state, balances, txs, "guest", "chaal"), /side show request is waiting/);
  assert.throws(() => applyAction(state, balances, txs, "guest", "sideshow"), /side show request is waiting/);
  assert.throws(() => applyAction(state, balances, txs, "third", "pack"), /side show request is waiting/);
  const view = publicView(state, "third", balances);
  assert.equal(view.pendingSideShow.fromUsername, "Guest");
  assert.equal(view.pendingSideShow.toUsername, "Host");
});

test("only target can accept/decline", () => {
  const { state, balances, txs } = setup();
  applyAction(state, balances, txs, "guest", "sideshow");
  assert.throws(() => applyAction(state, balances, txs, "guest", "sideshow_accept"), /Only the player beside/);
  assert.throws(() => applyAction(state, balances, txs, "third", "sideshow_decline"), /Only the player beside/);
  assert.ok(state.pendingSideShow);
});

test("decline: no pack, no cost, asker still on turn and can play", () => {
  const { state, balances, txs } = setup();
  const guestBefore = balances.get("guest");
  applyAction(state, balances, txs, "guest", "sideshow");
  applyAction(state, balances, txs, "host", "sideshow_decline");
  assert.equal(state.pendingSideShow, null);
  assert.equal(seat(state, "guest").packed, false);
  assert.equal(seat(state, "host").packed, false);
  assert.equal(balances.get("guest"), guestBefore);
  assert.equal(state.seats[state.turnIndex].playerId, "guest");
  applyAction(state, balances, txs, "guest", "chaal"); // works again
  assert.equal(state.seats[state.turnIndex].playerId, "third");
});

test("accept, asker weaker: asker packs, target cards revealed ONLY to asker", () => {
  const { state, balances, txs } = setup();
  applyAction(state, balances, txs, "guest", "sideshow");
  applyAction(state, balances, txs, "host", "sideshow_accept");
  assert.equal(state.pendingSideShow, null);
  assert.equal(seat(state, "guest").packed, true);
  assert.equal(seat(state, "host").packed, false);
  assert.equal(state.seats[state.turnIndex].playerId, "third"); // turn advanced
  const askerView = publicView(state, "guest", balances);
  assert.deepEqual(askerView.sideShowReveal.targetCards, seat(state, "host").cards);
  assert.equal(askerView.sideShowReveal.targetHandName, "Trail");
  assert.equal(askerView.sideShowReveal.winnerId, "host");
  for (const viewer of ["host", "third"]) {
    const view = publicView(state, viewer, balances);
    assert.equal(view.sideShowReveal, null, `${viewer} must not get reveal`);
    const hostSeat = view.seats.find((s) => s.playerId === "host");
    if (viewer !== "host") assert.deepEqual(hostSeat.cards, [null, null, null]);
  }
});

test("accept, asker stronger: target packs, asker stays on turn, next action clears reveal", () => {
  const { state, balances, txs } = setup({
    askerCards: [{ rank: 13, suit: "S" }, { rank: 13, suit: "H" }, { rank: 13, suit: "D" }],
    targetCards: [{ rank: 2, suit: "S" }, { rank: 5, suit: "H" }, { rank: 9, suit: "D" }],
  });
  applyAction(state, balances, txs, "guest", "sideshow");
  applyAction(state, balances, txs, "host", "sideshow_accept");
  assert.equal(seat(state, "host").packed, true);
  assert.equal(seat(state, "guest").packed, false);
  assert.equal(state.seats[state.turnIndex].playerId, "guest");
  assert.ok(publicView(state, "guest", balances).sideShowReveal);
  applyAction(state, balances, txs, "guest", "chaal");
  assert.equal(state.sideShowReveal, null);
});

test("accept tie: asker packs", () => {
  const same = [{ rank: 14, suit: "S" }, { rank: 13, suit: "H" }, { rank: 12, suit: "D" }];
  const { state, balances, txs } = setup({ askerCards: same, targetCards: same.map((c) => ({ ...c, suit: "C" })) });
  // A-K-Q mixed suits both = sequence, equal tiebreak
  seat(state, "guest").cards = [{ rank: 14, suit: "S" }, { rank: 13, suit: "H" }, { rank: 12, suit: "D" }];
  seat(state, "host").cards = [{ rank: 14, suit: "C" }, { rank: 13, suit: "D" }, { rank: 12, suit: "H" }];
  applyAction(state, balances, txs, "guest", "sideshow");
  applyAction(state, balances, txs, "host", "sideshow_accept");
  assert.equal(seat(state, "guest").packed, true);
  assert.equal(seat(state, "host").packed, false);
});

test("expiry auto-declines via tick; turn timer paused while pending", () => {
  const { state, balances, txs } = setup();
  applyAction(state, balances, txs, "guest", "sideshow");
  state.turnDeadline = Date.now() - 1000; // turn timer would have expired
  tick(state, balances, txs, Date.now());
  assert.ok(state.pendingSideShow, "still pending, asker not auto-packed");
  assert.equal(seat(state, "guest").packed, false);
  assert.equal(tickDue(state, state.pendingSideShow.expiresAt + 1), true);
  tick(state, balances, txs, state.pendingSideShow.expiresAt + 1);
  assert.equal(state.pendingSideShow, null);
  assert.equal(seat(state, "guest").packed, false);
  assert.equal(state.seats[state.turnIndex].playerId, "guest");
  assert.ok(state.turnDeadline > Date.now()); // fresh timer
});

test("bot target answers promptly via tickBots (accept strong, decline weak)", () => {
  for (const [botCards, expectPacked] of [
    [[{ rank: 14, suit: "S" }, { rank: 14, suit: "H" }, { rank: 14, suit: "D" }], "guest"], // trail: accept, asker packs
    [[{ rank: 2, suit: "S" }, { rank: 5, suit: "H" }, { rank: 9, suit: "D" }], null], // weak: decline
  ]) {
    const state = newRoom("SSBOT1", 3, false, "host", "Host", { boot: 100 });
    const bot = makeBotSeat(state);
    state.seats.push(bot);
    joinRoom(state, "guest", "Guest");
    const balances = new Map([["host", 10000], [bot.playerId, 5000], ["guest", 10000]]);
    const txs = [];
    applyAction(state, balances, txs, "host", "start");
    for (const s of state.seats) s.seen = true;
    seat(state, bot.playerId).cards = botCards;
    seat(state, "guest").cards = [{ rank: 3, suit: "S" }, { rank: 6, suit: "H" }, { rank: 10, suit: "D" }];
    // Seat order host, bot, guest: guest's beside player is the bot.
    state.turnIndex = state.seats.findIndex((s) => s.playerId === "guest");
    state.turnDeadline = Date.now() + 30000;
    applyAction(state, balances, txs, "guest", "sideshow");
    assert.equal(state.pendingSideShow.toId, bot.playerId);
    assert.equal(tickDue(state), true);
    tickBots(state, balances, txs, Date.now(), Math.random, { immediate: true });
    assert.equal(state.pendingSideShow, null, "bot resolved the request");
    if (expectPacked) assert.equal(seat(state, expectPacked).packed, true);
    else assert.equal(seat(state, "guest").packed, false);
  }
});

test("leave while pending clears the request", () => {
  const { state, balances, txs } = setup();
  applyAction(state, balances, txs, "guest", "sideshow");
  applyAction(state, balances, txs, "host", "leave");
  assert.equal(state.pendingSideShow, null);
});
