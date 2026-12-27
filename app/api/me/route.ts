import { json, fail, requirePlayer, unauthorized } from "@/lib/api";
export async function GET() {
  try {
    const player = await requirePlayer();
    if (!player) return unauthorized();
    return json({ id: player.id, username: player.username, coins: player.coins });
  } catch (err) { return fail(err); }
}
