import { json, fail, requirePlayer, unauthorized } from "@/lib/api";
import { lobbyData } from "@/lib/service";
export async function GET() {
  try {
    const player = await requirePlayer();
    if (!player) return unauthorized();
    return json(await lobbyData(player));
  } catch (err) { return fail(err); }
}
