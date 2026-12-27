-- Teen Patti tables for the AWS Amplify Gen 3 managed Postgres database.
-- Idempotent (IF NOT EXISTS): lib/store.ts also creates these tables on
-- first use, so running this migration and the app's auto-creation together
-- is safe. Keep this schema in sync with ensureSchema() in lib/store.ts.

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  coins BIGINT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  max_players INT NOT NULL,
  is_public BOOLEAN NOT NULL,
  status TEXT NOT NULL,
  state JSONB NOT NULL,
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS coin_transactions (
  id BIGSERIAL PRIMARY KEY,
  player_id TEXT NOT NULL,
  room_id TEXT,
  amount BIGINT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE IF NOT EXISTS processed_actions (
  action_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ DEFAULT now()
);
