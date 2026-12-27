import { json, fail, requireSessionPlayer, unauthorized } from "@/lib/api";
import { getRoomView } from "@/lib/service";

export async function GET(_req: Request, ctx: { params: Promise<{ code: string }> }) {
  try {
    const player = await requireSessionPlayer();
    if (!player) return unauthorized();
    const { code } = await ctx.params;
    return json(await getRoomView(player, code));
  } catch (err) { return fail(err); }
}
