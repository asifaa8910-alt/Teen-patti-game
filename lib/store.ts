import { Pool, type PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import type { RoomState, Tx, Balances } from "./engine.ts";
import { CONFIG } from "./config.ts";

export interface Player { id: string; username: string; passwordHash: string; coins: number }

export interface Store {
  createPlayer(username: string, passwordHash: string): Promise<Player | null>; // null if username taken
  getPlayerByUsername(username: string): Promise<Player | null>;
  getPlayerById(id: string): Promise<Player | null>;
  leaderboard(): Promise<{ username: string; coins: number }[]>;
  history(playerId: string): Promise<{ amount: number; reason: string; room: string | null; at: string }[]>;
  createRoom(state: RoomState): Promise<boolean>; // false if code taken
  listPublicRooms(): Promise<RoomState[]>;
  getRoom(code: string): Promise<RoomState | null>;
  /** Batch balance lookup in ONE query (poll path must stay lean). */
  getBalances(ids: string[]): Promise<Map<string, number>>;
  /** Run fn against a locked room; persist state, changed balances and transactions atomically. */
  withRoom<T>(code: string, actionId: string | null,
    fn: (state: RoomState, balances: Balances, txs: Tx[]) => T): Promise<{ result: T; duplicate: boolean } | null>;
}

/* DATABASE_URL (Neon Postgres) in production; in-memory dev fallback
   when unset. Tables are created by ensureSchema() below — the single
   source of the schema (no separate migration files). */
const usePg = Boolean(process.env.DATABASE_URL);

/* ---------------- Postgres implementation ---------------- */
let poolPromise: Promise<Pool> | null = null;
let schemaReady: Promise<void> | null = null;
function getPool(): Promise<Pool> {
  if (!poolPromise) {
    poolPromise = Promise.resolve(new Pool({
      connectionString: process.env.DATABASE_URL, max: 5,
      connectionTimeoutMillis: 5000, // fail fast instead of hanging a request
      query_timeout: 10000, statement_timeout: 10000, idleTimeoutMillis: 30000,
    }));
    poolPromise.catch(() => { poolPromise = null; });
  }
  return poolPromise;
}
async function ensureSchema(client?: PoolClient): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const q = client ?? (await getPool());
      await q.query(`
        CREATE TABLE IF NOT EXISTS players (
          id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL,
          password_hash TEXT NOT NULL, coins BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
        CREATE TABLE IF NOT EXISTS rooms (
          id TEXT PRIMARY KEY, code TEXT UNIQUE NOT NULL, max_players INT NOT NULL,
          is_public BOOLEAN NOT NULL, status TEXT NOT NULL, state JSONB NOT NULL,
          version INT NOT NULL DEFAULT 1, created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now());
        CREATE TABLE IF NOT EXISTS coin_transactions (
          id BIGSERIAL PRIMARY KEY, player_id TEXT NOT NULL, room_id TEXT,
          amount BIGINT NOT NULL, reason TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now());
        CREATE TABLE IF NOT EXISTS processed_actions (
          action_id TEXT PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT now());
      `);
    })();
  }
  return schemaReady;
}
const rowToPlayer = (r: any): Player => ({ id: r.id, username: r.username, passwordHash: r.password_hash, coins: Number(r.coins) });

/** One-time repair for the join-room bug that wiped new users to 0 coins:
 *  balance 0 + only the welcome_bonus transaction (never played) -> restore.
 *  Atomic UPDATE, so concurrent logins cannot double-restore. */
async function restoreWipedWelcome(row: any): Promise<any> {
  if (!row || Number(row.coins) !== 0) return row;
  const res = await (await getPool()).query(
    `UPDATE players SET coins=$2 WHERE id=$1 AND coins=0
       AND (SELECT count(*) FROM coin_transactions WHERE player_id=$1) = 1
       AND EXISTS (SELECT 1 FROM coin_transactions WHERE player_id=$1 AND reason='welcome_bonus')
     RETURNING *`, [row.id, CONFIG.initialCoins]);
  if (!res.rows[0]) return row;
  await (await getPool()).query(
    `INSERT INTO coin_transactions (player_id, room_id, amount, reason) VALUES ($1,NULL,$2,'welcome_restore')`,
    [row.id, CONFIG.initialCoins]);
  return res.rows[0];
}

const pgStore: Store = {
  async createPlayer(username, passwordHash) {
    await ensureSchema();
    const id = randomUUID();
    const res = await (await getPool()).query(
      `INSERT INTO players (id, username, password_hash, coins) VALUES ($1,$2,$3,$4)
       ON CONFLICT (username) DO NOTHING RETURNING *`,
      [id, username, passwordHash, CONFIG.initialCoins]);
    if (!res.rows[0]) return null;
    await (await getPool()).query(
      `INSERT INTO coin_transactions (player_id, room_id, amount, reason) VALUES ($1,NULL,$2,'welcome_bonus')`,
      [id, CONFIG.initialCoins]);
    return rowToPlayer(res.rows[0]);
  },
  async getPlayerByUsername(username) {
    await ensureSchema();
    const res = await (await getPool()).query(`SELECT * FROM players WHERE username=$1`, [username]);
    return res.rows[0] ? rowToPlayer(await restoreWipedWelcome(res.rows[0])) : null;
  },
  async getPlayerById(id) {
    await ensureSchema();
    const res = await (await getPool()).query(`SELECT * FROM players WHERE id=$1`, [id]);
    return res.rows[0] ? rowToPlayer(await restoreWipedWelcome(res.rows[0])) : null;
  },
  async leaderboard() {
    await ensureSchema();
    const res = await (await getPool()).query(`SELECT username, coins FROM players ORDER BY coins DESC LIMIT 10`);
    return res.rows.map((r: any) => ({ username: r.username, coins: Number(r.coins) }));
  },
  async history(playerId) {
    await ensureSchema();
    const res = await (await getPool()).query(
      `SELECT amount, reason, room_id, created_at FROM coin_transactions
       WHERE player_id=$1 ORDER BY id DESC LIMIT 12`, [playerId]);
    return res.rows.map((r: any) => ({
      amount: Number(r.amount), reason: r.reason, room: r.room_id,
      at: new Date(r.created_at).toISOString(),
    }));
  },
  async createRoom(state) {
    await ensureSchema();
    const res = await (await getPool()).query(
      `INSERT INTO rooms (id, code, max_players, is_public, status, state, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (code) DO NOTHING RETURNING id`,
      [randomUUID(), state.code, state.maxPlayers, state.isPublic, state.status, JSON.stringify(state), state.version]);
    return res.rows.length > 0;
  },
  async listPublicRooms() {
    await ensureSchema();
    const res = await (await getPool()).query(
      `SELECT state FROM rooms WHERE is_public=true AND status='waiting' ORDER BY created_at DESC LIMIT 20`);
    return res.rows.map((r: any) => r.state as RoomState);
  },
  async getRoom(code) {
    await ensureSchema();
    const res = await (await getPool()).query(`SELECT state FROM rooms WHERE code=$1`, [code]);
    return res.rows[0] ? (res.rows[0].state as RoomState) : null;
  },
  async getBalances(ids) {
    await ensureSchema();
    const map = new Map<string, number>();
    const human = ids.filter((id) => !id.startsWith("bot:"));
    if (human.length) {
      const res = await (await getPool()).query(
        `SELECT id, coins FROM players WHERE id = ANY($1)`, [human]);
      for (const r of res.rows) map.set(r.id, Number(r.coins));
    }
    return map;
  },
  async withRoom(code, actionId, fn) {
    await ensureSchema();
    const client = await (await getPool()).connect();
    try {
      await client.query("BEGIN");
      if (actionId) {
        const dup = await client.query(
          `INSERT INTO processed_actions (action_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING action_id`, [actionId]);
        if (dup.rows.length === 0) { await client.query("ROLLBACK"); return { result: undefined as never, duplicate: true }; }
      }
      const roomRes = await client.query(`SELECT state FROM rooms WHERE code=$1 FOR UPDATE`, [code]);
      if (!roomRes.rows[0]) { await client.query("ROLLBACK"); return null; }
      const state = roomRes.rows[0].state as RoomState;
      const ids = state.seats.filter((s) => !s.isBot).map((s) => s.playerId);
      const balances: Balances = new Map();
      if (ids.length) {
        const pRes = await client.query(`SELECT id, coins FROM players WHERE id = ANY($1) FOR UPDATE`, [ids]);
        for (const r of pRes.rows) balances.set(r.id, Number(r.coins));
      }
      // Bots have no account row; their stack lives in the room state.
      for (const s of state.seats) if (s.isBot) balances.set(s.playerId, s.botCoins ?? CONFIG.botStack);
      const beforeState = JSON.stringify(state);
      const beforeBalances = new Map(balances);
      const txs: Tx[] = [];
      const result = fn(state, balances, txs); // may throw GameError -> rollback
      for (const s of state.seats) if (s.isBot && balances.has(s.playerId)) s.botCoins = balances.get(s.playerId);
      // Only bump the version when something actually changed, so client
      // polling never replays animations or flickers on a no-op fetch.
      const stateChanged = JSON.stringify(state) !== beforeState;
      // Only balances loaded from the DB at transaction start may be written
      // back. A balance added mid-transaction (e.g. a room joiner) has no
      // known DB value and must never overwrite the stored one.
      const changedBalances = [...balances].filter(([id, c]) => beforeBalances.has(id) && beforeBalances.get(id) !== c);
      if (stateChanged || changedBalances.length) state.version += 1;
      // Lean writes: only rows that actually changed (a no-op poll that
      // reached here writes nothing at all).
      for (const [id, coins] of changedBalances) {
        if (coins < 0) throw new Error("Negative balance prevented");
        if (!id.startsWith("bot:"))
          await client.query(`UPDATE players SET coins=$1 WHERE id=$2`, [coins, id]);
      }
      for (const tx of txs)
        await client.query(`INSERT INTO coin_transactions (player_id, room_id, amount, reason) VALUES ($1,$2,$3,$4)`,
          [tx.playerId, code, tx.amount, tx.reason]);
      if (stateChanged || changedBalances.length || txs.length)
        await client.query(`UPDATE rooms SET state=$1, status=$2, version=$3, updated_at=now() WHERE code=$4`,
          [JSON.stringify(state), state.status, state.version, code]);
      await client.query("COMMIT");
      return { result, duplicate: false };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  },
};

/* ---------------- In-memory dev fallback (no DATABASE_URL) ----------------
   DEV ONLY: state lives in this process and is lost on restart / not shared
   between serverless instances. Set DATABASE_URL for real multiplayer. */
interface MemDb { players: Map<string, Player>; rooms: Map<string, RoomState>; actions: Set<string>; txs: any[] }
const g = globalThis as any;
const mem: MemDb = g.__teenPattiMem ?? (g.__teenPattiMem = { players: new Map(), rooms: new Map(), actions: new Set(), txs: [] });
let memQueue: Promise<unknown> = Promise.resolve();
function memLock<T>(fn: () => T): Promise<T> {
  const run = memQueue.then(fn, fn);
  memQueue = run.catch(() => {});
  return run;
}
function restoreWipedWelcomeMem(p: Player) {
  const txs = mem.txs.filter((x: any) => x.playerId === p.id);
  if (p.coins === 0 && txs.length === 1 && txs[0].reason === "welcome_bonus") {
    p.coins = CONFIG.initialCoins;
    mem.txs.push({ playerId: p.id, amount: CONFIG.initialCoins, reason: "welcome_restore", room: null, at: new Date().toISOString() });
  }
}
const memStore: Store = {
  async createPlayer(username, passwordHash) {
    return memLock(() => {
      if ([...mem.players.values()].some((p) => p.username === username)) return null;
      const p: Player = { id: randomUUID(), username, passwordHash, coins: CONFIG.initialCoins };
      mem.players.set(p.id, p);
      mem.txs.push({ playerId: p.id, amount: CONFIG.initialCoins, reason: "welcome_bonus", room: null, at: new Date().toISOString() });
      return { ...p };
    });
  },
  async getPlayerByUsername(username) {
    const p = [...mem.players.values()].find((x) => x.username === username);
    if (p) restoreWipedWelcomeMem(p);
    return p ? { ...p } : null;
  },
  async getPlayerById(id) {
    const p = mem.players.get(id);
    if (p) restoreWipedWelcomeMem(p);
    return p ? { ...p } : null;
  },
  async leaderboard() {
    return [...mem.players.values()].sort((a, b) => b.coins - a.coins).slice(0, 10)
      .map((p) => ({ username: p.username, coins: p.coins }));
  },
  async history(playerId) {
    return mem.txs.filter((x: any) => x.playerId === playerId).slice(-12).reverse()
      .map((x: any) => ({ amount: x.amount, reason: x.reason, room: x.room ?? null, at: x.at ?? "" }));
  },
  async createRoom(state) {
    return memLock(() => {
      if (mem.rooms.has(state.code)) return false;
      mem.rooms.set(state.code, structuredClone(state));
      return true;
    });
  },
  async listPublicRooms() {
    return [...mem.rooms.values()].filter((r) => r.isPublic && r.status === "waiting" && !r.locked && r.mode !== "bots")
      .map((r) => structuredClone(r));
  },
  async getRoom(code) { const r = mem.rooms.get(code); return r ? structuredClone(r) : null; },
  async getBalances(ids) {
    const map = new Map<string, number>();
    for (const id of ids) { const p = mem.players.get(id); if (p) map.set(id, p.coins); }
    return map;
  },
  async withRoom(code, actionId, fn) {
    return memLock(() => {
      if (actionId) {
        if (mem.actions.has(actionId)) return { result: undefined as never, duplicate: true };
        mem.actions.add(actionId);
      }
      const stored = mem.rooms.get(code);
      if (!stored) return null;
      const state = structuredClone(stored);
      const balances: Balances = new Map(state.seats.map((s) => [
        s.playerId, s.isBot ? (s.botCoins ?? CONFIG.botStack) : (mem.players.get(s.playerId)?.coins ?? 0),
      ]));
      const before = JSON.stringify(state) + JSON.stringify([...balances]);
      const txs: Tx[] = [];
      try {
        const result = fn(state, balances, txs);
        for (const s of state.seats) if (s.isBot && balances.has(s.playerId)) s.botCoins = balances.get(s.playerId);
        if (JSON.stringify(state) + JSON.stringify([...balances]) !== before) state.version += 1;
        for (const [id, coins] of balances) {
          if (coins < 0) throw new Error("Negative balance prevented");
          // Only seats present at transaction start have a known balance;
          // a joiner added mid-transaction must not overwrite stored coins.
          const p = stored.seats.some((s) => s.playerId === id) ? mem.players.get(id) : undefined;
          if (p) p.coins = coins;
        }
        mem.txs.push(...txs.map((x) => ({ ...x, room: code, at: new Date().toISOString() })));
        mem.rooms.set(code, state);
        return { result, duplicate: false };
      } catch (err) {
        if (actionId) mem.actions.delete(actionId);
        throw err;
      }
    });
  },
};

export const store: Store = usePg ? pgStore : memStore;
