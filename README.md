# Teen Patti — Multiplayer (Next.js + Postgres, deployable on Vercel)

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

English UI only, responsive, realistic cards (corner ranks, pips, face cards,
patterned backs), green felt oval table with wood/gold rim, chip stacks for
the pot and bets, dealing/flip/chip animations, turn highlight + timer,
winner celebration, table feed and toasts. Animations respect
`prefers-reduced-motion` and never replay on a background poll.

Virtual coins only — no real money, no payments.

## How it works (architecture)

- **Next.js (App Router, TypeScript)** — one app: React frontend + API routes.
- **Server-authoritative engine** (`lib/engine.ts`, `lib/cards.ts`): cards are
  dealt on the server with a cryptographically secure shuffle
  (`node:crypto`), opponents' cards are never sent to your browser before
  showdown, every bet is validated against turn order and balance, duplicate
  action ids are rejected (idempotency), and every coin movement is recorded
  in `coin_transactions`.
- **Postgres** (`lib/store.ts`) via `DATABASE_URL` and the `pg` package.
  Tables (`players`, `rooms`, `coin_transactions`, `processed_actions`) are
  created automatically on first use. Room actions run in a database
  transaction with `SELECT ... FOR UPDATE` row locks on the room and player
  rows, so balances can't go negative or be double-spent.
- **Auth**: username + password (bcrypt hashing), signed JWT in an httpOnly
  cookie (`AUTH_SECRET`).
- **Real-time sync**: serverless functions (Vercel / AWS Amplify) can't hold
  Socket.IO websocket connections, so the client **polls the room state
  every 0.9 seconds** and updates the table. The room version only changes
  when the state actually changes, so polling never flickers or replays
  animations. The 30-second turn timer is enforced on the server whenever
  state is fetched or an action is taken.
- **Bots** (`lib/bots.ts`): pure decision logic from the bot's own cards plus
  public table info only — bots never peek at your cards. They act
  server-side, one paced action per poll, with a 5,000-coin table stack that
  refills between rounds. Bot seats can also fill empty multiplayer seats
  (admin: "Add bot").
- **Local dev fallback**: if `DATABASE_URL` is unset, an in-memory store is
  used so `npm run dev` works with zero setup. **Dev only** — data is lost on
  restart and not shared between serverless instances. Always set
  `DATABASE_URL` in production.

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

## Run locally

```bash
npm install
npm test        # unit tests (hand evaluator, deck, betting, pot split) — no DB needed
npm run dev     # http://localhost:3000  (in-memory store if DATABASE_URL unset)
```

To test with Postgres locally, copy `.env.example` to `.env.local` and fill in
`DATABASE_URL` and `AUTH_SECRET`.

## Environment variables

| Variable | Required | What it is |
|---|---|---|
| `DATABASE_URL` | Yes, in production | Postgres connection string |
| `AUTH_SECRET` | Yes, in production | Long random secret for signing login cookies (`openssl rand -hex 32`) |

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

## Deploy on AWS Amplify (alternative)

The same app deploys on **AWS Amplify (Gen 3)**: connect the GitHub repo,
framework **Next.js**, and set the same environment variables
(`DATABASE_URL` — Amplify's managed Postgres or Neon — and `AUTH_SECRET`).
No code changes are needed; sync uses polling, which works on serverless
hosting.

## Project structure

```
app/page.tsx            Landing -> username -> password -> home -> table (client UI)
app/api/...             Auth (incl. username check), lobby, rooms, action routes
lib/cards.ts            Deck, secure shuffle, hand evaluator + tie-breaks
lib/betting.ts          Blind/chaal amounts, raise, pot splitting
lib/bots.ts             Bot decisions (own cards + public info only)
lib/engine.ts           Server engine: turns, betting, showdown, timer, admin controls
lib/store.ts            Postgres store (+ in-memory dev fallback), coin history
lib/service.ts          Room create/join/bot-table/action service layer
lib/auth.ts             Password hashing + JWT cookie sessions
lib/config.ts           Boot options, limits, initial coins, admin grant cap
tests/*.test.mjs        Unit tests: engine, admin grants/controls, bots (npm test)
```

## Known limits

- Sync is 0.9s polling, not websockets (serverless constraint on Vercel/Amplify).
- No password reset / email — usernames are the identity; pick a password you remember.
- If a player's balance falls below the boot they can't start a new round —
  the table admin can assign them coins from the admin panel, or they can
  win coins back at a low-boot bot table. Balances persist in the database.
