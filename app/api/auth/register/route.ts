import { hashPassword, setSessionCookie } from "@/lib/auth";
import { store } from "@/lib/store";
import { json, fail } from "@/lib/api";
import { GameError } from "@/lib/engine";

export async function POST(req: Request) {
  try {
    const { username, password } = await req.json();
    const name = String(username ?? "").trim();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(name))
      throw new GameError("Username must be 3-20 characters: letters, numbers or underscore.");
    if (String(password ?? "").length < 6)
      throw new GameError("Password must be at least 6 characters.");
    const player = await store.createPlayer(name, await hashPassword(String(password)));
    if (!player) throw new GameError("That username is already taken. Try logging in.");
    await setSessionCookie(player.id, player.username);
    return json({ id: player.id, username: player.username, coins: player.coins });
  } catch (err) { return fail(err); }
}
