import { json, fail, requireSessionPlayer, unauthorized, tooMany } from "@/lib/api";
import { roomCreateLimiter, roomJoinLimiter } from "@/lib/ratelimit";
import { createRoom, createBotRoom, joinRoomByCode } from "@/lib/service";

export async function POST(req: Request) {
  try {
    const player = await requireSessionPlayer();
    if (!player) return unauthorized();
    const body = await req.json();
    if (body.joinCode) {
      const limit = roomJoinLimiter.check(player.id);
      if (!limit.allowed) return tooMany(limit.retryAfterSeconds);
      return json(await joinRoomByCode(player, String(body.joinCode)));
    }
    const limit = roomCreateLimiter.check(player.id);
    if (!limit.allowed) return tooMany(limit.retryAfterSeconds);
    if (body.mode === "bots")
      return json(await createBotRoom(player, Number(body.botCount ?? 3), Number(body.boot ?? 100)));
    return json(await createRoom(player, Number(body.maxPlayers ?? 4), Boolean(body.isPublic), Number(body.boot ?? 100)));
  } catch (err) { return fail(err); }
}
