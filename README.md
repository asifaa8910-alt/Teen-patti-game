# Teen Patti — Multiplayer (Next.js + Postgres on Vercel)

A real multiplayer Teen Patti web game with a realistic casino table. It opens
with an **animated logo landing page**, asks for your **username** (then your
password — new players are registered and get **10,000 free virtual coins
once**), and lands on a **home page** with two big choices:

- **🤖 Play vs Bots** — instant practice table against 1–3 bots (choose the
  boot). Bots play blind/seen/chaal/raise/pack/show by hand strength through
  the same server engine; coins you win or lose are saved to your account.
- **👥 Multiplayer** — create private/public rooms for **2, 3 or 4 players**,
  join by room code or invite link, and play full Teen Patti together: boot,
  blind, chaal, raise, pack, side show, show, all-in, dealer rotation,
  30-second turn timer with auto-pack, and split pots on ties.

The **room creator is the table admin** (★ badge) and gets an admin panel in
the waiting room and during the game: **assign coins to all players at once
or to one player** (quick amounts, max 50,000 per grant, recorded in coin
history and announced at the table), change the boot (applies next round
mid-game), add/remove bots to fill empty seats, kick players, lock/unlock the
room, make it public/private, reset a round with full refunds, transfer
admin, and start rounds. Non-admins never see the panel and the server
rejects admin actions from anyone else.

English UI only, responsive and mobile-first. The home screen has a top
navbar (logo, coin balance, profile dropdown menu), **Multiplayer / Play vs
Bots tabs**, and collapsible sections for public rooms, leaderboard, coin
history, profile and rules — collapsed by default so the play area stays
clean, with skeleton loaders while lobby data loads. The table is a deep-red
casino arena: large red oval felt with dark padded rim and a TEEN PATTI
watermark, players seated around the oval with
circular avatars, Blind/Seen pills, dealer badge, dark name plates showing
coins and bets (green **B** badge for a blind bet), fanned red-back cards
for opponents, your cards large at the bottom centre, gold pot pill, an
invite button on empty seats,
and a bottom info bar (Boot Value · Pot Limit · Max Bet · Chaal/Blind).
Realistic cards (corner ranks, pips, face cards, patterned backs),
dealing/flip animations, turn highlight + timer, winner celebration, table
feed and toasts. Animations respect `prefers-reduced-motion` and never
replay on a background poll.

Virtual coins only — no real money, no payments.

## How it works (architecture)

- **Next.js (App Router, TypeScript)** — one app: React frontend + API routes.
- **Server-authoritative engine** (`lib/engine.ts`, `lib/cards.ts`): cards are
  dealt on the server with a cryptographically secure shuffle
  (`node:crypto`), opponents' cards are never sent to your browser before
  showdown, every bet is validated against turn order and balance, duplicate
  action ids are rejected (idempotency), and every coin movement is recorded
  in `coin_transactions`.
- **Postgres** (`lib/store.ts`) via `pg` and `DATABASE_URL` (Neon in
  production), with an in-memory dev fallback when unset. Tables are
  created by `ensureSchema()` in `lib/store.ts` — the single source of
  the schema, no migration files. Room actions run in a transaction with
  `SELECT ... FOR UPDATE` row locks, so balances can't go negative or be
  double-spent. Polls are read-only unless a tick (bot move, timeout,
  auto next round) is due.
- **Auth**: username + password (bcrypt hashing), signed JWT in an httpOnly
  cookie (`AUTH_SECRET`).
- **Rate limiting** (`lib/ratelimit.ts`): auth endpoints 10/min per
  IP+username, room creation 10/min per player, join-by-code 30/min, room
  actions 60/min per player; over-limit requests get HTTP 429 with a
  `Retry-After` header. Room/lobby **polling GETs are not limited**.
  Buckets are in-memory per server instance — on Vercel hobby each function
  instance counts separately, so limits are approximate across instances
  (fine for stopping casual spam/brute-force at this scale; move to
  Redis/Upstash for strict global limits).
- **Timeouts**: the client `api()` helper aborts after 10s with a friendly
  error; the Postgres pool uses 5s connection timeout and 10s
  query/statement timeouts so a stuck database can't hang requests.
- **Security headers** (`next.config.mjs`): `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy`, and a restrictive
  `Permissions-Policy`. A strict CSP is deliberately not set yet — Next.js
  injects inline scripts/styles, so a naive CSP would break the app; a
  nonce-based CSP is the safe follow-up.
- **Optimistic UI (safe parts only)**: See Cards flips and Pack dims
  immediately, then reconciles with the server response and rolls back on
  error. Coins and pot are never shown optimistically.
- **Deliberately not added at current scale**: Redis caching, background
  queues and circuit breakers — the app is one Next.js service + Postgres
  with no heavy background work, so they would add cost/complexity without
  benefit yet. Revisit if traffic grows. **Backups**: Neon keeps automatic
  point-in-time backups/branching on its plans (check your Neon plan's
  retention). **Rollback**: Vercel keeps previous deployments — use
  Deployments → ⋯ → Promote/Rollback to instantly revert a bad release.
- **Real-time sync**: serverless functions can't hold websocket
  connections, so the client **polls adaptively (~450ms in a round)**.
  The room version only changes
  when the state actually changes, so polling never flickers or replays
  animations. The 30-second turn timer is enforced on the server whenever
  state is fetched or an action is taken.
- **Bots** (`lib/bots.ts`): pure decision logic from the bot's own cards plus
  public table info only — bots never peek at your cards. They act
  server-side in short chains within the request that advanced the turn to them, with a 5,000-coin table stack that
  refills between rounds. Bot seats can also fill empty multiplayer seats
  (admin: "Add bot").
- **Local dev fallback**: if `DATABASE_URL` is unset, an in-memory store
  is used so `npm run dev` works with zero setup. **Dev only** — data is
  lost on restart and not shared between serverless instances.

## Game rules implemented

- 52-card deck, no jokers, 3 cards per player, private until showdown.
- Rankings: Trail > Pure Sequence > Sequence > Colour > Pair > High Card.
  A-K-Q is the highest sequence, A-2-3 the second-highest. Standard tie-breaks.
- Boot is chosen at table creation / by the admin (10/20/50/100/200/500,
  default 100, configurable in `lib/config.ts`); seen chaal starts at twice
  the boot, blind pays half; raise doubles the chaal (max chaal 1,600);
  pot limit 20,000 forces a showdown; all-in is supported.
- Show only when 2 players remain; side show for seen vs previous seen player
  (loser packs; on a tie the asker packs).
- Game starts only when the table is full (2/3/4 as chosen). Winner takes the
  whole pot; exact ties split it (remainder to earliest seats, deterministic).
- Your own cards stay face-down (and their faces are withheld by the server)
  until you tap **See cards**; a blind player can **Play Blind** / Raise /
  Pack without seeing them.
- After a round ends, the winner is announced in the middle of the table and
  the **next round starts automatically** after ~4.5 seconds, repeating until
  you leave. Players below the boot sit out; if fewer than two players can
  pay the boot, the table waits (the admin can assign coins to unblock it).

## Run locally

```bash
npm install
npm test        # unit tests (hand evaluator, deck, betting, pot split) — no DB needed
npm run dev     # http://localhost:3000  (in-memory store if no DATABASE_URL)
```

To test with Postgres locally, copy `.env.example` to `.env.local` and fill in
`DATABASE_URL` and `AUTH_SECRET`.

## Environment variables

| Variable | Required | What it is |
|---|---|---|
| `AUTH_SECRET` | Yes, in production | Long random secret for signing login cookies (`openssl rand -hex 32`); never commit it |
| `DATABASE_URL` | Yes, in production | Postgres connection string (Neon/local/Vercel) |

### Get a free Postgres

- **Neon via Vercel Marketplace** (easiest): in your Vercel project →
  Storage → Marketplace → Neon → create. Vercel adds `DATABASE_URL` for you.
- Or sign up at [neon.tech](https://neon.tech), create a project, and copy
  the connection string (keep `?sslmode=require`).

## Push to GitHub

```bash
cd teen-patti-vercel
git init
git add .
git commit -m "Multiplayer Teen Patti game"
git branch -M main
git remote add origin https://github.com/<your-username>/teen-patti.git
git push -u origin main
```

(Create the empty `teen-patti` repository on github.com first.)

## Deploy on Vercel

1. Go to [vercel.com](https://vercel.com) → **Add New → Project** → import
   your `teen-patti` GitHub repository. Framework preset: **Next.js** (auto-detected).
2. Add environment variables: `DATABASE_URL` and `AUTH_SECRET`
   (or add Neon from the Marketplace tab, which sets `DATABASE_URL`).
3. Click **Deploy**. You'll get a public URL like
   `https://teen-patti.vercel.app`.
4. Share that URL with friends. Everyone registers, then one person creates a
   private room and sends the **invite link** (`https://your-app/?room=CODE`)
   or the 6-letter room code; friends open it, log in, and join the table.

## Project structure

```
app/page.tsx            Landing -> username -> password -> home -> table (client UI)
app/api/...             Auth (incl. username check), lobby, rooms, action routes
lib/cards.ts            Deck, secure shuffle, hand evaluator + tie-breaks
lib/betting.ts          Blind/chaal amounts, raise, pot splitting
lib/bots.ts             Bot decisions (own cards + public info only)
lib/engine.ts           Server engine: turns, betting, showdown, timer, admin controls
lib/store.ts            Postgres store (DATABASE_URL / in-memory dev), coin history
vercel.json             Pins functions to sin1 (Singapore, next to Neon)
lib/service.ts          Room create/join/bot-table/action service layer
lib/auth.ts             Password hashing + JWT cookie sessions
lib/config.ts           Boot options, limits, initial coins, admin grant cap
lib/ratelimit.ts        In-memory rate limiter (auth/rooms/actions) + client IP
tests/*.test.mjs        Unit tests: engine, admin grants/controls, bots, rate limiter (npm test)
```

## Known limits

- Sync is adaptive polling (~450ms in a round, slower while waiting, paused
  when the tab is hidden), not websockets — true websockets are not possible
  on Vercel hobby/serverless, so ~450ms is the sync floor.
- On Vercel, `vercel.json` pins functions to `sin1` (Singapore) to sit next
  to the Neon database there; keep function and database regions together
  or every query pays cross-region latency.
- No password reset / email — usernames are the identity; pick a password you remember.
- If a player's balance falls below the boot they can't start a new round —
  the table admin can assign them coins from the admin panel, or they can
  win coins back at a low-boot bot table. Balances persist in the database.

## Ponytail rules for this repo

- Delete first: dead code/deps/config go before anything is added.
- Reuse what's here; stdlib/native before a new dependency (none without need).
- Smallest diff that works; no speculative abstraction or config layers.
- One source of truth per fact (schema in `lib/store.ts`, rules in engine).
- Less code, not fewer features: security, tests and user-asked behaviour stay.
- Verify every change: `npm test` + `npm run build` + a live smoke test.
