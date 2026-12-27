import { NextResponse } from "next/server";
import { currentPlayerId } from "./auth.ts";
import { store, type Player } from "./store.ts";
import { GameError } from "./engine.ts";

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });
export function fail(err: unknown) {
  if (err instanceof GameError) return json({ error: err.message }, 400);
  console.error(err);
  return json({ error: "Something went wrong. Please try again." }, 500);
}
export async function requirePlayer(): Promise<Player | null> {
  const id = await currentPlayerId();
  if (!id) return null;
  return store.getPlayerById(id);
}
export const unauthorized = () => json({ error: "Please log in first." }, 401);
export const tooMany = (retryAfterSeconds: number) =>
  NextResponse.json(
    { error: `Too many requests. Please wait ${retryAfterSeconds} seconds and try again.` },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } });
