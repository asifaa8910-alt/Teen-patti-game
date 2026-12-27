import { randomInt } from "node:crypto";
import { store, type Player } from "./store.ts";
import {
  newRoom, joinRoom, applyAction, applyAdminAction, tick, tickBots, tickAutoNextRound, makeBotSeat,
  publicView, GameError, type ActionType, type AdminActionType, type AdminPayload, type RoomState,
} from "./engine.ts";
import { CONFIG } from "./config.ts";

export { GameError };

function makeCode(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

async function balancesFor(state: RoomState): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const seat of state.seats) {
    if (seat.isBot) { map.set(seat.playerId, seat.botCoins ?? CONFIG.botStack); continue; }
    const p = await store.getPlayerById(seat.playerId);
    map.set(seat.playerId, p?.coins ?? 0);
  }
  return map;
}

export async function createRoom(player: Player, maxPlayers: number, isPublic: boolean, boot?: number) {
  if (![2, 3, 4].includes(maxPlayers)) throw new GameError("Choose 2, 3 or 4 players.");
  for (let attempt = 0; attempt < 10; attempt++) {
    const state = newRoom(makeCode(), maxPlayers, isPublic, player.id, player.username, { boot });
    if (await store.createRoom(state)) return publicView(state, player.id, await balancesFor(state));
  }
  throw new GameError("Could not create a room, please try again.");
}

/** Practice table vs 1-3 bots, through the same engine and coin system. Auto-starts. */
export async function createBotRoom(player: Player, botCount: number, boot?: number) {
  if (![1, 2, 3].includes(botCount)) throw new GameError("Choose 1, 2 or 3 bots.");
  for (let attempt = 0; attempt < 10; attempt++) {
    const state = newRoom(makeCode(), botCount + 1, false, player.id, player.username,
      { mode: "bots", boot });
    for (let i = 0; i < botCount; i++) state.seats.push(makeBotSeat(state));
    if (await store.createRoom(state)) {
      try {
        return await roomAction(player, state.code, `autostart-${Date.now()}`, "start");
      } catch {
        return getRoomView(player, state.code); // e.g. not enough coins: show waiting table + admin panel
      }
    }
  }
  throw new GameError("Could not create a bot table, please try again.");
}

export async function joinRoomByCode(player: Player, code: string) {
  const clean = code.trim().toUpperCase();
  const out = await store.withRoom(clean, null, (state) => {
    joinRoom(state, player.id, player.username);
    return state;
  });
  if (!out) throw new GameError("Room not found. Check the code and try again.");
  return publicView(out.result, player.id, await balancesFor(out.result));
}

/** Fetch room view; enforces the turn timer and lets a bot act (paced). */
export async function getRoomView(player: Player, code: string) {
  const clean = code.trim().toUpperCase();
  const out = await store.withRoom(clean, null, (state, balances, txs) => {
    tick(state, balances, txs);
    tickBots(state, balances, txs);
    tickAutoNextRound(state, balances, txs);
    return { state, balances };
  });
  if (!out) throw new GameError("Room not found.");
  const balances = await balancesFor(out.result.state);
  return publicView(out.result.state, player.id, balances);
}

const ACTIONS: ActionType[] = ["start", "see", "chaal", "raise", "pack", "show", "sideshow", "leave"];
const ADMIN_ACTIONS: AdminActionType[] = [
  "admin_grant_all", "admin_grant_player", "admin_set_boot", "admin_add_bot",
  "admin_remove_bot", "admin_kick", "admin_reset_round", "admin_set_public",
  "admin_set_locked", "admin_transfer",
];

export async function roomAction(player: Player, code: string, actionId: string, type: string,
  payload: AdminPayload = {}) {
  const isAdminAction = ADMIN_ACTIONS.includes(type as AdminActionType);
  if (!isAdminAction && !ACTIONS.includes(type as ActionType)) throw new GameError("Unknown action.");
  if (!actionId || actionId.length > 100) throw new GameError("Missing action id.");
  const clean = code.trim().toUpperCase();
  const out = await store.withRoom(clean, `${player.id}:${actionId}`, (state, balances, txs) => {
    tick(state, balances, txs);
    if (isAdminAction) applyAdminAction(state, balances, txs, player.id, type as AdminActionType, payload);
    else applyAction(state, balances, txs, player.id, type as ActionType);
    // e.g. an admin grant to a broke player can unblock the auto next round;
    // a leave is applied first so the leaver is not dealt in.
    tickAutoNextRound(state, balances, txs);
    return state;
  });
  if (!out) throw new GameError("Room not found.");
  if (out.duplicate) return getRoomView(player, clean); // idempotent: return current state
  return publicView(out.result, player.id, await balancesFor(out.result));
}

export async function lobbyData(player: Player) {
  const [rooms, leaderboard, history] = await Promise.all([
    store.listPublicRooms(), store.leaderboard(), store.history(player.id),
  ]);
  return {
    me: { id: player.id, username: player.username, coins: player.coins },
    publicRooms: rooms
      .filter((r) => !r.locked && r.mode !== "bots")
      .map((r) => ({
        code: r.code, maxPlayers: r.maxPlayers,
        seated: r.seats.filter((s) => !s.left).length,
        host: r.seats.find((s) => s.playerId === r.hostId)?.username ?? "",
        boot: r.boot,
      })),
    leaderboard,
    history,
  };
}
