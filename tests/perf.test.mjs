import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newRoom, makeBotSeat, applyAction, tickBots, tickDue, BOT_PACE_MS,
} from "../lib/engine.ts";

function botRoom(botCount = 3, boot = 10) {
  const state = newRoom("PERF01", botCount + 1, false, "human1", "Human", { mode: "bots", boot });
  const balances = new Map([["human1", 10000]]);
  for (let i = 0; i < botCount; i++) {
    const bot = makeBotSeat(state);
    state.seats.push(bot);
    balances.set(bot.playerId, bot.botCoins);
  }
  return { state, balances, txs: [] };
}

test("bot chain: consecutive bots act in one tick, turn returns to human", () => {
  const { state, balances, txs } = botRoom(3, 10);
  applyAction(state, balances, txs, "human1", "start");
  // Drive until it is a bot's turn (human packs/chaals as needed), then one
  // immediate chain should resolve bot turns without extra polls.
  for (let guard = 0; guard < 20 && state.status === "playing"; guard++) {
    const seat = state.seats[state.turnIndex];
    if (!seat.isBot) {
      applyAction(state, balances, txs, "human1", "chaal");
      const taken = tickBots(state, balances, txs, Date.now(), () => 0.5, { immediate: true });
      if (state.status === "playing") {
        assert.ok(taken >= 1, "bot replied in same request");
        const next = state.seats[state.turnIndex];
        assert.equal(next.isBot, false, "chain returns turn to human");
      }
      break;
    }
    tickBots(state, balances, txs, Date.now(), () => 0.5, { immediate: true });
  }
});

test("bot pacing: poll tick waits BOT_PACE_MS, immediate tick does not", () => {
  const { state, balances, txs } = botRoom(1, 10);
  applyAction(state, balances, txs, "human1", "start");
  // Force bot turn.
  state.turnIndex = state.seats.findIndex((s) => s.isBot);
  state.lastActionAt = 100000;
  assert.equal(tickDue(state, 100000 + BOT_PACE_MS - 1), false);
  assert.equal(tickBots(state, balances, txs, 100000 + BOT_PACE_MS - 1, () => 0.5), 0);
  assert.equal(tickDue(state, 100000 + BOT_PACE_MS), true);
  assert.ok(tickBots(state, balances, txs, 100000, () => 0.5, { immediate: true }) >= 1);
});

test("tickDue: read-only poll when nothing is due", () => {
  const { state, balances, txs } = botRoom(1, 10);
  assert.equal(tickDue(state), false); // waiting
  applyAction(state, balances, txs, "human1", "start");
  state.turnIndex = 0; // human turn, deadline in future
  state.turnDeadline = Date.now() + 30000;
  assert.equal(tickDue(state), false);
  state.turnDeadline = Date.now() - 1; // timeout due
  assert.equal(tickDue(state), true);
  state.status = "finished";
  state.roundEndedAt = Date.now();
  assert.equal(tickDue(state), false); // winner pause not over
  assert.equal(tickDue(state, state.roundEndedAt + 99999), true);
});
