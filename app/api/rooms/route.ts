import { json, fail, requirePlayer, unauthorized } from "@/lib/api";
import { createRoom, createBotRoom, joinRoomByCode } from "@/lib/service";

export async function POST(req: Request) {
  try {
    const player = await requirePlayer();
    if (!player) return unauthorized();
    const body = await req.json();
    if (body.joinCode) return json(await joinRoomByCode(player, String(body.joinCode)));
    if (body.mode === "bots")
      return json(await createBotRoom(player, Number(body.botCount ?? 3), Number(body.boot ?? 100)));
    return json(await createRoom(player, Number(body.maxPlayers ?? 4), Boolean(body.isPublic), Number(body.boot ?? 100)));
  } catch (err) { return fail(err); }
}
