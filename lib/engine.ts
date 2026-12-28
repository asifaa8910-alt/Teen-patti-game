import { randomInt } from "node:crypto";
import { buildDeck, shuffleDeck, compareHands, evaluateHand, type Card } from "./cards.ts";
import { chaalAmount, raisedChaal, splitPot } from "./betting.ts";
import { decideBotAction, handStrength } from "./bots.ts";
import { CONFIG } from "./config.ts";

export interface Seat {
  playerId: string; username: string; cards: Card[];
  seen: boolean; packed: boolean; allIn: boolean; left: boolean;
  contribution: number;
  /** Sat out of the current round (e.g. balance below boot on auto-start). */
  sittingOut?: boolean;
  isBot?: boolean;
  /** A bot's table stack, persisted inside the room state (bots have no account). */
  botCoins?: number;
}
export interface FeedItem { id: number; text: string; at: number }
export interface RoomState {
  code: string; maxPlayers: number; isPublic: boolean; hostId: string;
  status: "waiting" | "playing" | "finished";
  seats: Seat[]; dealerIndex: number; turnIndex: number;
  pot: number; lastPot: number; boot: number; currentChaal: number;
  round: number; turnDeadline: number | null;
  winnerIds: string[]; revealedIds: string[]; message: string;
  version: number;
  // Added in the bot/admin upgrade; optional so older stored rooms still load.
  mode?: "multiplayer" | "bots";
  nextBoot?: number | null;
  locked?: boolean;
  feed?: FeedItem[];
  feedSeq?: number;
  lastActionAt?: number;
  /** When the last round settled; drives the auto-next-round timer. */
  roundEndedAt?: number | null;
  /** Winning hand name at showdown (null when everyone else packed). */
  winnerHand?: string | null;
  /** Side-show request waiting for the beside player to accept/decline. */
  pendingSideShow?: { fromId: string; toId: string; requestedAt: number; expiresAt: number } | null;
  /** Accepted side show: beside player's cards, visible ONLY to requester. */
  sideShowReveal?: {
    viewerId: string; targetId: string; targetCards: Card[];
    winnerId: string; loserId: string; at: number;
  } | null;
}
export interface Tx { playerId: string; amount: number; reason: string }
export type Balances = Map<string, number>;

export class GameError extends Error {}

/** Fill in fields added after a room was stored, so old rooms keep working. */
export function normalizeRoom(state: RoomState): RoomState {
  state.mode ??= "multiplayer";
  state.nextBoot ??= null;
  state.locked ??= false;
  state.feed ??= [];
  state.feedSeq ??= state.feed.length;
  state.lastActionAt ??= 0;
  state.roundEndedAt ??= null;
  state.winnerHand ??= null;
  state.pendingSideShow ??= null;
  state.sideShowReveal ??= null;
  for (const s of state.seats) {
    s.sittingOut ??= false;
    s.isBot ??= s.playerId.startsWith("bot:");
    if (s.isBot) s.botCoins ??= CONFIG.botStack;
  }
  return state;
}

export function pushFeed(state: RoomState, text: string): void {
  normalizeRoom(state);
  state.feedSeq = (state.feedSeq ?? 0) + 1;
  state.feed!.push({ id: state.feedSeq, text, at: Date.now() });
  if (state.feed!.length > 14) state.feed = state.feed!.slice(-14);
  state.message = text;
  state.lastActionAt = Date.now();
}

export function newRoom(code: string, maxPlayers: number, isPublic: boolean, hostId: string, username: string,
  opts: { mode?: "multiplayer" | "bots"; boot?: number } = {}): RoomState {
  const boot = opts.boot && CONFIG.bootOptions.includes(opts.boot) ? opts.boot : CONFIG.boot;
  return {
    code, maxPlayers, isPublic, hostId, status: "waiting",
    seats: [emptySeat(hostId, username)], dealerIndex: 0, turnIndex: 0,
    pot: 0, lastPot: 0, boot, currentChaal: boot * 2,
    round: 0, turnDeadline: null, winnerIds: [], revealedIds: [],
    message: "Waiting for players to join.", version: 1,
    mode: opts.mode ?? "multiplayer", nextBoot: null, locked: false,
    feed: [], feedSeq: 0, lastActionAt: Date.now(), roundEndedAt: null, winnerHand: null,
    pendingSideShow: null, sideShowReveal: null,
  };
}
function emptySeat(playerId: string, username: string): Seat {
  return { playerId, username, cards: [], seen: false, packed: false, allIn: false, left: false, contribution: 0, sittingOut: false, isBot: false };
}
export function makeBotSeat(state: RoomState): Seat {
  const used = new Set(state.seats.filter((s) => !s.left).map((s) => s.username));
  const name = CONFIG.botNames.find((n) => !used.has(n)) ?? `Bot ${state.seats.length}`;
  return {
    ...emptySeat(`bot:${state.code}:${name.toLowerCase()}:${randomInt(1_000_000)}`, name),
    isBot: true, botCoins: CONFIG.botStack,
  };
}
export function joinRoom(state: RoomState, playerId: string, username: string): void {
  normalizeRoom(state);
  if (state.seats.some((s) => s.playerId === playerId && !s.left)) return;
  if (state.locked) throw new GameError("This room is locked by the admin.");
  if (state.status === "playing") throw new GameError("This game has already started.");
  if (state.seats.filter((s) => !s.left).length >= state.maxPlayers) throw new GameError("This room is full.");
  const existing = state.seats.find((s) => s.playerId === playerId);
  if (existing) { existing.left = false; existing.sittingOut = false; existing.username = username; }
  else state.seats.push(emptySeat(playerId, username));
  pushFeed(state, `${username} joined the table.`);
}

function activeSeats(state: RoomState): Seat[] {
  return state.seats.filter((s) => !s.packed && !s.left);
}
function deduct(state: RoomState, balances: Balances, txs: Tx[], seat: Seat, amount: number, reason: string): number {
  const balance = balances.get(seat.playerId) ?? 0;
  const paid = Math.min(amount, balance);
  if (paid <= 0) throw new GameError("Not enough coins.");
  balances.set(seat.playerId, balance - paid);
  seat.contribution += paid;
  state.pot += paid;
  if (paid < amount || balances.get(seat.playerId) === 0) seat.allIn = true;
  txs.push({ playerId: seat.playerId, amount: -paid, reason });
  return paid;
}
function setDeadline(state: RoomState): void {
  state.turnDeadline = Date.now() + CONFIG.turnSeconds * 1000;
}

/** Bots always come back with a fresh stack so a bot table never stalls. */
function refillBots(seated: Seat[], balances: Balances, txs: Tx[]): void {
  for (const s of seated) {
    if (s.isBot && (balances.get(s.playerId) ?? 0) < CONFIG.botStack) {
      const topUp = CONFIG.botStack - (balances.get(s.playerId) ?? 0);
      balances.set(s.playerId, CONFIG.botStack);
      txs.push({ playerId: s.playerId, amount: topUp, reason: "bot_refill" });
    }
  }
}

/** Deal a fresh round to `participants`; other seated players sit out. */
function dealRound(state: RoomState, balances: Balances, txs: Tx[], participants: Seat[]): void {
  if (state.nextBoot) { state.boot = state.nextBoot; state.nextBoot = null; }
  refillBots(state.seats.filter((s) => !s.left), balances, txs);
  // Rotate the dealer to the next participant (dealerIndex indexes state.seats).
  const participantIds = new Set(participants.map((s) => s.playerId));
  if (state.round > 0) {
    for (let step = 1; step <= state.seats.length; step++) {
      const idx = (state.dealerIndex + step) % state.seats.length;
      if (participantIds.has(state.seats[idx].playerId)) { state.dealerIndex = idx; break; }
    }
  } else if (!participantIds.has(state.seats[state.dealerIndex]?.playerId)) {
    state.dealerIndex = state.seats.findIndex((s) => participantIds.has(s.playerId));
  }
  state.round += 1;
  state.pot = 0; state.lastPot = 0; state.currentChaal = state.boot * 2;
  state.winnerIds = []; state.revealedIds = [];
  state.roundEndedAt = null; state.winnerHand = null;
  state.pendingSideShow = null; state.sideShowReveal = null;
  const deck = shuffleDeck(buildDeck(), (max) => randomInt(max));
  let dealt = 0;
  for (const seat of state.seats) {
    seat.seen = false; seat.allIn = false; seat.contribution = 0;
    if (participantIds.has(seat.playerId)) {
      seat.cards = deck.slice(dealt * 3, dealt * 3 + 3); dealt += 1;
      seat.packed = false; seat.sittingOut = false;
    } else {
      seat.cards = []; seat.packed = true; seat.sittingOut = !seat.left;
    }
  }
  for (const seat of participants) deduct(state, balances, txs, seat, state.boot, "boot");
  state.status = "playing";
  state.turnIndex = (state.dealerIndex + 1) % state.seats.length;
  skipToActionable(state, balances, txs);
  if (state.status === "playing") setDeadline(state);
  pushFeed(state, `Round ${state.round} started. Boot ${state.boot} collected from everyone.`);
}

export function startRound(state: RoomState, balances: Balances, txs: Tx[], byPlayerId: string): void {
  normalizeRoom(state);
  if (state.status === "playing") throw new GameError("A round is already in progress.");
  if (byPlayerId !== state.hostId)
    throw new GameError("Only the table admin can start the round.");
  const seated = state.seats.filter((s) => !s.left);
  if (seated.length < state.maxPlayers)
    throw new GameError(`Waiting for players: ${seated.length}/${state.maxPlayers} seated. The game starts only when the table is full.`);
  const boot = state.nextBoot ?? state.boot;
  refillBots(seated, balances, txs);
  for (const s of seated)
    if ((balances.get(s.playerId) ?? 0) < boot)
      throw new GameError(`${s.username} does not have enough coins for the ${boot} boot. The admin can assign coins from the admin panel.`);
  dealRound(state, balances, txs, seated);
}

/**
 * Auto-start the next round a few seconds after the previous one settled,
 * repeating until players leave. Called on every room poll/action; the
 * caller holds the room row lock, and the status flip to "playing" makes
 * concurrent polls idempotent (no double deal / double boot).
 * Players below the boot sit out; with fewer than 2 eligible players the
 * room stays "finished" (winner banner + admin panel still available) and
 * retries on the next poll, e.g. after an admin coin grant.
 */
export function tickAutoNextRound(state: RoomState, balances: Balances, txs: Tx[],
  now: number = Date.now()): boolean {
  normalizeRoom(state);
  if (state.status !== "finished" || !state.roundEndedAt) return false;
  if (now < state.roundEndedAt + CONFIG.autoNextRoundDelayMs) return false;
  const boot = state.nextBoot ?? state.boot;
  const seated = state.seats.filter((s) => !s.left);
  refillBots(seated, balances, txs);
  const eligible = seated.filter((s) => (balances.get(s.playerId) ?? 0) >= boot);
  if (eligible.length < 2) {
    const msg = eligible.length === 0
      ? "Not enough coins to start the next round. The admin can assign coins from the admin panel."
      : `Waiting for another player with at least ${boot} coins to start the next round. The admin can assign coins.`;
    if (state.message !== msg) { state.message = msg; state.lastActionAt = now; }
    return false;
  }
  dealRound(state, balances, txs, eligible);
  return true;
}

function settleShowdown(state: RoomState, balances: Balances, txs: Tx[], contenders: Seat[]): void {
  let best = contenders[0];
  for (const s of contenders) if (compareHands(s.cards, best.cards) > 0) best = s;
  const winners = contenders.filter((s) => compareHands(s.cards, best.cards) === 0);
  const shares = splitPot(state.pot, winners.length);
  winners.forEach((w, i) => {
    balances.set(w.playerId, (balances.get(w.playerId) ?? 0) + shares[i]);
    txs.push({ playerId: w.playerId, amount: shares[i], reason: "pot_win" });
  });
  state.pendingSideShow = null; state.sideShowReveal = null;
  state.winnerIds = winners.map((w) => w.playerId);
  state.winnerHand = evaluateHand(best.cards).name;
  state.roundEndedAt = Date.now();
  state.revealedIds = contenders.map((s) => s.playerId);
  state.lastPot = state.pot; state.pot = 0;
  state.status = "finished"; state.turnDeadline = null;
  const names = winners.map((w) => `${w.username} (${evaluateHand(w.cards).name})`).join(", ");
  pushFeed(state, winners.length > 1 ? `Tie! Pot split between ${names}.` : `${names} wins ${state.lastPot} coins!`);
}
function settleLastStanding(state: RoomState, balances: Balances, txs: Tx[]): boolean {
  const active = activeSeats(state);
  if (active.length !== 1) return false;
  const w = active[0];
  balances.set(w.playerId, (balances.get(w.playerId) ?? 0) + state.pot);
  txs.push({ playerId: w.playerId, amount: state.pot, reason: "pot_win" });
  state.pendingSideShow = null; state.sideShowReveal = null;
  state.winnerIds = [w.playerId]; state.revealedIds = [];
  state.winnerHand = null; state.roundEndedAt = Date.now();
  state.lastPot = state.pot; state.pot = 0;
  state.status = "finished"; state.turnDeadline = null;
  pushFeed(state, `${w.username} wins ${state.lastPot} coins — everyone else packed.`);
  return true;
}
/** Move turn to the next player who can act; settle if nobody can. */
function skipToActionable(state: RoomState, balances: Balances, txs: Tx[]): void {
  if (settleLastStanding(state, balances, txs)) return;
  const active = activeSeats(state);
  if (active.every((s) => s.allIn) || state.pot >= CONFIG.potLimit) {
    settleShowdown(state, balances, txs, active); return;
  }
  for (let step = 0; step < state.seats.length; step++) {
    const seat = state.seats[state.turnIndex % state.seats.length];
    if (!seat.packed && !seat.left && !seat.allIn) return;
    state.turnIndex = (state.turnIndex + 1) % state.seats.length;
  }
}
function advanceTurn(state: RoomState, balances: Balances, txs: Tx[]): void {
  state.turnIndex = (state.turnIndex + 1) % state.seats.length;
  skipToActionable(state, balances, txs);
  if (state.status === "playing") setDeadline(state);
}

export const SIDE_SHOW_TIMEOUT_MS = 15_000;
export const SIDE_SHOW_REVEAL_MS = 20_000;

/** Time-based housekeeping: expire a pending side show (auto-decline), drop
 *  a stale side-show reveal, auto-pack on turn timeout. While a side show
 *  is pending the turn timer is paused (deadline reset when it resolves). */
export function tick(state: RoomState, balances: Balances, txs: Tx[], now: number = Date.now()): boolean {
  normalizeRoom(state);
  let acted = false;
  if (state.sideShowReveal && now >= state.sideShowReveal.at + SIDE_SHOW_REVEAL_MS) {
    state.sideShowReveal = null; acted = true;
  }
  if (state.pendingSideShow && now >= state.pendingSideShow.expiresAt) {
    const from = state.seats.find((s) => s.playerId === state.pendingSideShow!.fromId);
    state.pendingSideShow = null;
    pushFeed(state, `Side show request${from ? ` from ${from.username}` : ""} expired.`);
    if (state.status === "playing") setDeadline(state);
    acted = true;
  }
  if (state.pendingSideShow) return acted; // turn timer paused while waiting
  if (state.status !== "playing" || !state.turnDeadline || now < state.turnDeadline) return acted;
  const seat = state.seats[state.turnIndex];
  if (!seat || seat.packed || seat.isBot) return false; // bots act via tickBots, never time out
  seat.packed = true;
  pushFeed(state, `${seat.username} ran out of time and packed.`);
  advanceTurn(state, balances, txs);
  return true;
}

export const BOT_PACE_MS = 350;

/** Is a server tick (turn timeout, bot move, auto next round) due right now?
 *  Lets the poll path stay read-only when nothing needs to change. */
export function tickDue(state: RoomState, now: number = Date.now()): boolean {
  normalizeRoom(state);
  if (state.status === "finished")
    return Boolean(state.roundEndedAt && now >= state.roundEndedAt + CONFIG.autoNextRoundDelayMs);
  if (state.status !== "playing") return false;
  if (state.pendingSideShow) {
    if (now >= state.pendingSideShow.expiresAt) return true;
    const target = state.seats.find((s) => s.playerId === state.pendingSideShow!.toId);
    return Boolean(target?.isBot); // bot target must answer promptly
  }
  if (state.sideShowReveal && now >= state.sideShowReveal.at + SIDE_SHOW_REVEAL_MS) return true;
  const seat = state.seats[state.turnIndex];
  if (!seat || seat.packed || seat.left) return false;
  if (seat.isBot) return now - (state.lastActionAt ?? 0) >= BOT_PACE_MS;
  return Boolean(state.turnDeadline && now >= state.turnDeadline);
}

function botActOnce(state: RoomState, balances: Balances, txs: Tx[], rand: () => number): boolean {
  const seat = state.seats[state.turnIndex];
  if (state.status !== "playing" || !seat?.isBot || seat.packed || seat.left) return false;
  const action = decideBotAction({
    cards: seat.cards, seen: seat.seen, contribution: seat.contribution,
    boot: state.boot, currentChaal: state.currentChaal, pot: state.pot,
    activeCount: activeSeats(state).length,
    balance: balances.get(seat.playerId) ?? 0, rand,
  });
  try {
    applyAction(state, balances, txs, seat.playerId, action);
  } catch {
    // A bot must never stall the table (e.g. side show vs a blind player).
    applyAction(state, balances, txs, seat.playerId, "pack");
  }
  return true;
}

/**
 * Let bots act in a short chain (up to `maxActions`) so a human is not stuck
 * waiting one poll per bot. A bot "see" does not advance the turn, so it is
 * followed immediately by that bot's real action in the same chain.
 * Pacing: the first bot action waits BOT_PACE_MS after the previous action
 * unless `immediate` (called from the request that just advanced the turn
 * to a bot, so the response already includes the bot reply).
 * Returns how many bot actions were taken.
 */
export function tickBots(state: RoomState, balances: Balances, txs: Tx[],
  now: number = Date.now(), rand: () => number = Math.random,
  opts: { maxActions?: number; immediate?: boolean } = {}): number {
  normalizeRoom(state);
  const max = opts.maxActions ?? 7; // 3 bots x (see + act) + 1
  let taken = 0;
  while (taken < max && state.status === "playing") {
    if (state.pendingSideShow) {
      const target = state.seats.find((s) => s.playerId === state.pendingSideShow!.toId);
      if (!target?.isBot) break; // human target answers via the prompt
      // Bot accepts with a decent hand (pair or better), else declines.
      const accept = handStrength(target.cards) >= 0.42;
      applyAction(state, balances, txs, target.playerId, accept ? "sideshow_accept" : "sideshow_decline");
      taken += 1;
      continue;
    }
    const seat = state.seats[state.turnIndex];
    if (!seat?.isBot || seat.packed || seat.left) break;
    if (taken === 0 && !opts.immediate && now - (state.lastActionAt ?? 0) < BOT_PACE_MS) break;
    if (!botActOnce(state, balances, txs, rand)) break;
    taken += 1;
  }
  return taken;
}

export type ActionType = "start" | "see" | "chaal" | "raise" | "pack" | "show" | "sideshow" | "sideshow_accept" | "sideshow_decline" | "leave";
export function applyAction(state: RoomState, balances: Balances, txs: Tx[], playerId: string, type: ActionType): void {
  normalizeRoom(state);
  const seat = state.seats.find((s) => s.playerId === playerId && !s.left);
  if (!seat) throw new GameError("You are not seated at this table.");
  tick(state, balances, txs);

  if (type === "start") { startRound(state, balances, txs, playerId); return; }
  if (type === "leave") {
    if (state.pendingSideShow && [state.pendingSideShow.fromId, state.pendingSideShow.toId].includes(playerId)) {
      state.pendingSideShow = null;
      if (state.status === "playing") setDeadline(state);
    }
    if (state.sideShowReveal && [state.sideShowReveal.viewerId, state.sideShowReveal.targetId].includes(playerId))
      state.sideShowReveal = null;
    const wasTurn = state.seats[state.turnIndex]?.playerId === playerId;
    if (state.status === "playing" && !seat.packed) seat.packed = true;
    seat.left = true;
    pushFeed(state, `${seat.username} left the table.`);
    if (state.hostId === playerId) {
      const next = state.seats.find((s) => !s.left && !s.isBot) ?? state.seats.find((s) => !s.left);
      if (next) {
        state.hostId = next.playerId;
        pushFeed(state, `${next.username} is now the table admin.`);
      }
    }
    if (state.status === "playing") {
      if (wasTurn) advanceTurn(state, balances, txs);
      else settleLastStanding(state, balances, txs);
    }
    return;
  }
  if (state.status !== "playing") throw new GameError("No round is in progress.");
  if (type === "sideshow_accept" || type === "sideshow_decline") {
    const pending = state.pendingSideShow;
    if (!pending) throw new GameError("There is no side show request waiting.");
    if (pending.toId !== playerId) throw new GameError("Only the player beside the asker can accept or decline this side show.");
    const asker = state.seats.find((s) => s.playerId === pending.fromId);
    state.pendingSideShow = null;
    if (!asker || asker.packed || asker.left) {
      pushFeed(state, "Side show cancelled.");
      setDeadline(state);
      return;
    }
    if (type === "sideshow_decline") {
      pushFeed(state, `${seat.username} declined the side show.`);
      setDeadline(state); // asker is still on turn, fresh timer
      return;
    }
    // Accepted: asker pays the chaal, hands compared privately. Loser packs
    // (tie: asker packs). Beside player's cards go ONLY to the asker.
    deduct(state, balances, txs, asker, chaalAmount(state.currentChaal, true), "sideshow");
    const cmp = compareHands(asker.cards, seat.cards);
    const loser = cmp > 0 ? seat : asker;
    const winner = loser === seat ? asker : seat;
    loser.packed = true;
    state.sideShowReveal = {
      viewerId: asker.playerId, targetId: seat.playerId,
      targetCards: seat.cards.map((c) => ({ ...c })),
      winnerId: winner.playerId, loserId: loser.playerId, at: Date.now(),
    };
    pushFeed(state, `Side show accepted: ${loser.username} packed.`);
    if (loser === asker) advanceTurn(state, balances, txs);
    else if (!settleLastStanding(state, balances, txs)) setDeadline(state);
    return;
  }
  if (state.pendingSideShow)
    throw new GameError("A side show request is waiting — the beside player must accept or decline first.");
  // Asker's next real action clears their private side-show reveal.
  if (state.sideShowReveal?.viewerId === playerId && type !== "see") state.sideShowReveal = null;
  if (type === "see") {
    if (seat.packed) throw new GameError("You have packed this round.");
    if (!seat.seen) {
      seat.seen = true;
      pushFeed(state, `${seat.username} saw their cards.`);
    }
    return;
  }
  const current = state.seats[state.turnIndex];
  if (current?.playerId !== playerId) throw new GameError("It is not your turn.");
  if (seat.packed) throw new GameError("You have packed this round.");

  switch (type) {
    case "pack":
      seat.packed = true;
      pushFeed(state, `${seat.username} packed.`);
      advanceTurn(state, balances, txs);
      break;
    case "chaal": {
      const amount = chaalAmount(state.currentChaal, seat.seen);
      deduct(state, balances, txs, seat, amount, seat.seen ? "chaal" : "blind");
      pushFeed(state, `${seat.username} played ${seat.seen ? "chaal" : "blind"} (${amount}).`);
      advanceTurn(state, balances, txs);
      break;
    }
    case "raise": {
      if (state.currentChaal >= CONFIG.maxChaal) throw new GameError("Maximum chaal reached — you cannot raise further.");
      state.currentChaal = raisedChaal(state.currentChaal, CONFIG.maxChaal);
      const amount = chaalAmount(state.currentChaal, seat.seen);
      deduct(state, balances, txs, seat, amount, "raise");
      pushFeed(state, `${seat.username} raised! Chaal is now ${state.currentChaal}.`);
      advanceTurn(state, balances, txs);
      break;
    }
    case "show": {
      const active = activeSeats(state);
      if (active.length !== 2) throw new GameError("Show is allowed only when two players remain. Use side show otherwise.");
      const amount = chaalAmount(state.currentChaal, seat.seen);
      deduct(state, balances, txs, seat, amount, "show");
      pushFeed(state, `${seat.username} asked for a show!`);
      settleShowdown(state, balances, txs, active);
      break;
    }
    case "sideshow": {
      if (!seat.seen) throw new GameError("Side show is only for seen players. See your cards first.");
      if (activeSeats(state).length <= 2)
        throw new GameError("Side show needs more than two players. Use Show instead.");
      const idx = state.seats.indexOf(seat);
      let target: Seat | undefined;
      for (let step = 1; step < state.seats.length; step++) {
        const cand = state.seats[(idx - step + state.seats.length) % state.seats.length];
        if (!cand.packed && !cand.left) { target = cand; break; }
      }
      if (!target || target.playerId === playerId) throw new GameError("No player available for a side show.");
      if (!target.seen) throw new GameError(`${target.username} is playing blind — side show needs a seen player.`);
      // Request only: beside player accepts/declines (15s). No coins move
      // until accepted; turn stays with the asker meanwhile.
      const now = Date.now();
      state.pendingSideShow = { fromId: playerId, toId: target.playerId, requestedAt: now, expiresAt: now + SIDE_SHOW_TIMEOUT_MS };
      pushFeed(state, `${seat.username} requested a side show from ${target.username}.`);
      break;
    }
    default:
      throw new GameError("Unknown action.");
  }
}

/* ---------------- Admin (room creator / host) table controls ---------------- */

export type AdminActionType =
  | "admin_grant_all" | "admin_grant_player" | "admin_set_boot"
  | "admin_add_bot" | "admin_remove_bot" | "admin_kick"
  | "admin_reset_round" | "admin_set_public" | "admin_set_locked"
  | "admin_transfer";

export interface AdminPayload {
  amount?: number;
  targetId?: string;
  isPublic?: boolean;
  locked?: boolean;
}

function validGrant(amount: unknown): number {
  const n = Math.floor(Number(amount));
  if (!Number.isFinite(n) || n < 10 || n > CONFIG.adminGrantCap)
    throw new GameError(`Grant amount must be between 10 and ${CONFIG.adminGrantCap.toLocaleString("en-IN")} coins.`);
  return n;
}

export function applyAdminAction(state: RoomState, balances: Balances, txs: Tx[],
  playerId: string, type: AdminActionType, payload: AdminPayload = {}): void {
  normalizeRoom(state);
  if (playerId !== state.hostId)
    throw new GameError("Only the table admin can do that.");
  const admin = state.seats.find((s) => s.playerId === playerId);
  const seated = () => state.seats.filter((s) => !s.left);
  const target = () => {
    const t = state.seats.find((s) => s.playerId === payload.targetId && !s.left);
    if (!t) throw new GameError("That player is not at this table.");
    return t;
  };

  switch (type) {
    case "admin_grant_all": {
      const amount = validGrant(payload.amount);
      for (const s of seated()) {
        balances.set(s.playerId, (balances.get(s.playerId) ?? 0) + amount);
        txs.push({ playerId: s.playerId, amount, reason: "admin_grant_all" });
      }
      pushFeed(state, `Admin gave ${amount.toLocaleString("en-IN")} coins to every player.`);
      break;
    }
    case "admin_grant_player": {
      const amount = validGrant(payload.amount);
      const t = target();
      balances.set(t.playerId, (balances.get(t.playerId) ?? 0) + amount);
      txs.push({ playerId: t.playerId, amount, reason: "admin_grant" });
      pushFeed(state, `Admin gave ${amount.toLocaleString("en-IN")} coins to ${t.username}.`);
      break;
    }
    case "admin_set_boot": {
      const boot = Math.floor(Number(payload.amount));
      if (!CONFIG.bootOptions.includes(boot))
        throw new GameError(`Boot must be one of: ${CONFIG.bootOptions.join(", ")}.`);
      if (state.status === "playing") {
        state.nextBoot = boot;
        pushFeed(state, `Admin set the boot to ${boot} from the next round.`);
      } else {
        state.boot = boot; state.nextBoot = null; state.currentChaal = boot * 2;
        pushFeed(state, `Admin set the boot to ${boot}.`);
      }
      break;
    }
    case "admin_add_bot": {
      if (state.status === "playing")
        throw new GameError("Bots can only join between rounds.");
      if (seated().length >= state.maxPlayers)
        throw new GameError("The table is full — no empty seat for a bot.");
      const bot = makeBotSeat(state);
      const leftBot = state.seats.find((s) => s.left && s.isBot);
      if (leftBot) Object.assign(leftBot, bot); else state.seats.push(bot);
      balances.set(bot.playerId, bot.botCoins ?? CONFIG.botStack);
      pushFeed(state, `${bot.username} (bot) joined the table.`);
      break;
    }
    case "admin_remove_bot": {
      const t = payload.targetId ? target()
        : [...seated()].reverse().find((s) => s.isBot);
      if (!t?.isBot) throw new GameError("There is no bot at this table.");
      removeSeat(state, balances, txs, t, `${t.username} (bot) was removed by the admin.`);
      break;
    }
    case "admin_kick": {
      const t = target();
      if (t.playerId === playerId) throw new GameError("The admin cannot kick themselves.");
      removeSeat(state, balances, txs, t, `${t.username} was removed by the admin.`);
      break;
    }
    case "admin_reset_round": {
      if (state.status === "playing") {
        for (const s of state.seats) {
          if (s.contribution > 0) {
            balances.set(s.playerId, (balances.get(s.playerId) ?? 0) + s.contribution);
            txs.push({ playerId: s.playerId, amount: s.contribution, reason: "round_reset_refund" });
          }
        }
        pushFeed(state, "Admin reset the round. All bets were refunded.");
      } else {
        pushFeed(state, "Admin reset the table.");
      }
      state.pot = 0; state.lastPot = 0; state.status = "waiting";
      state.winnerIds = []; state.revealedIds = []; state.turnDeadline = null;
      state.roundEndedAt = null; state.winnerHand = null;
      state.pendingSideShow = null; state.sideShowReveal = null;
      state.currentChaal = (state.nextBoot ?? state.boot) * 2;
      for (const s of state.seats) {
        s.cards = []; s.seen = false; s.packed = false; s.allIn = false; s.contribution = 0; s.sittingOut = false;
      }
      break;
    }
    case "admin_set_public": {
      state.isPublic = Boolean(payload.isPublic);
      pushFeed(state, state.isPublic ? "Admin made this room public." : "Admin made this room private.");
      break;
    }
    case "admin_set_locked": {
      state.locked = Boolean(payload.locked);
      pushFeed(state, state.locked ? "Admin locked the room — no new players can join." : "Admin unlocked the room.");
      break;
    }
    case "admin_transfer": {
      const t = target();
      if (t.isBot) throw new GameError("Admin can only be transferred to a human player.");
      state.hostId = t.playerId;
      pushFeed(state, `${admin?.username ?? "Admin"} made ${t.username} the table admin.`);
      break;
    }
    default:
      throw new GameError("Unknown admin action.");
  }
  state.lastActionAt = Date.now();
}

/** Safely remove a seat: mid-round they pack (their bets stay in the pot). */
function removeSeat(state: RoomState, balances: Balances, txs: Tx[], seat: Seat, feedText: string): void {
  if (state.pendingSideShow && [state.pendingSideShow.fromId, state.pendingSideShow.toId].includes(seat.playerId))
    state.pendingSideShow = null;
  if (state.sideShowReveal && [state.sideShowReveal.viewerId, state.sideShowReveal.targetId].includes(seat.playerId))
    state.sideShowReveal = null;
  const wasTurn = state.seats[state.turnIndex]?.playerId === seat.playerId;
  if (state.status === "playing" && !seat.packed) seat.packed = true;
  seat.left = true;
  pushFeed(state, feedText);
  if (state.status === "playing") {
    if (wasTurn) advanceTurn(state, balances, txs);
    else settleLastStanding(state, balances, txs);
  }
}

/** Strip private information for a given viewer. Opponents' cards are never included before showdown. */
export function publicView(state: RoomState, viewerId: string, balances: Balances) {
  normalizeRoom(state);
  return {
    code: state.code, maxPlayers: state.maxPlayers, isPublic: state.isPublic, hostId: state.hostId,
    status: state.status, pot: state.pot, lastPot: state.lastPot, boot: state.boot,
    nextBoot: state.nextBoot, locked: state.locked, mode: state.mode,
    isAdmin: viewerId === state.hostId,
    currentChaal: state.currentChaal, round: state.round, turnDeadline: state.turnDeadline,
    dealerIndex: state.dealerIndex, turnIndex: state.turnIndex,
    winnerIds: state.winnerIds, winnerHand: state.winnerHand ?? null,
    roundEndedAt: state.roundEndedAt ?? null,
    nextRoundAt: state.status === "finished" && state.roundEndedAt
      ? state.roundEndedAt + CONFIG.autoNextRoundDelayMs : null,
    message: state.message, version: state.version,
    pendingSideShow: state.pendingSideShow ? {
      fromId: state.pendingSideShow.fromId, toId: state.pendingSideShow.toId,
      fromUsername: state.seats.find((s) => s.playerId === state.pendingSideShow!.fromId)?.username ?? "",
      toUsername: state.seats.find((s) => s.playerId === state.pendingSideShow!.toId)?.username ?? "",
      expiresAt: state.pendingSideShow.expiresAt,
    } : null,
    // Private: beside player's cards are sent ONLY to the side-show asker.
    sideShowReveal: state.sideShowReveal && state.sideShowReveal.viewerId === viewerId ? {
      targetId: state.sideShowReveal.targetId,
      targetUsername: state.seats.find((s) => s.playerId === state.sideShowReveal!.targetId)?.username ?? "",
      targetCards: state.sideShowReveal.targetCards,
      targetHandName: evaluateHand(state.sideShowReveal.targetCards).name,
      winnerId: state.sideShowReveal.winnerId, loserId: state.sideShowReveal.loserId,
      at: state.sideShowReveal.at,
    } : null,
    feed: (state.feed ?? []).slice(-8),
    serverNow: Date.now(),
    seats: state.seats.filter((s) => !s.left || state.status === "playing").map((s) => {
      const isViewer = s.playerId === viewerId;
      const revealed = state.revealedIds.includes(s.playerId);
      return {
        playerId: s.playerId, username: s.username,
        coins: balances.get(s.playerId) ?? (s.isBot ? (s.botCoins ?? CONFIG.botStack) : 0),
        seen: s.seen, packed: s.packed, allIn: s.allIn, left: s.left,
        sittingOut: Boolean(s.sittingOut), contribution: s.contribution,
        isBot: Boolean(s.isBot), isAdmin: s.playerId === state.hostId,
        isDealer: state.seats[state.dealerIndex]?.playerId === s.playerId,
        isTurn: state.status === "playing" && state.seats[state.turnIndex]?.playerId === s.playerId,
        handName: (isViewer && s.seen && s.cards.length === 3) || revealed
          ? (s.cards.length === 3 ? evaluateHand(s.cards).name : null) : null,
        // Own card faces are withheld by the server until the player has
        // seen them, so a blind player's client never receives the faces.
        cards: revealed || (isViewer && s.seen) ? s.cards : s.cards.map(() => null),
      };
    }),
  };
}
