import { verifyPassword, setSessionCookie } from "@/lib/auth";
import { store } from "@/lib/store";
import { json, fail } from "@/lib/api";
import { GameError } from "@/lib/engine";

export async function POST(req: Request) {
  try {
    const { username, password } = await req.json();
    const player = await store.getPlayerByUsername(String(username ?? "").trim());
    if (!player || !(await verifyPassword(String(password ?? ""), player.passwordHash)))
      throw new GameError("Wrong username or password.");
    await setSessionCookie(player.id, player.username);
    return json({ id: player.id, username: player.username, coins: player.coins });
  } catch (err) { return fail(err); }
}
