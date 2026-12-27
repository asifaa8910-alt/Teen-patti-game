import { verifyPassword, setSessionCookie } from "@/lib/auth";
import { store } from "@/lib/store";
import { json, fail, tooMany } from "@/lib/api";
import { authLimiter, clientIp } from "@/lib/ratelimit";
import { GameError } from "@/lib/engine";

export async function POST(req: Request) {
  try {
    const { username, password } = await req.json();
    const limit = authLimiter.check(`${clientIp(req)}:${String(username ?? "").trim().toLowerCase()}`);
    if (!limit.allowed) return tooMany(limit.retryAfterSeconds);
    const player = await store.getPlayerByUsername(String(username ?? "").trim());
    if (!player || !(await verifyPassword(String(password ?? ""), player.passwordHash)))
      throw new GameError("Wrong username or password.");
    await setSessionCookie(player.id, player.username);
    return json({ id: player.id, username: player.username, coins: player.coins });
  } catch (err) { return fail(err); }
}
