import { json, fail, requireSessionPlayer, unauthorized, tooMany } from "@/lib/api";
import { roomActionLimiter } from "@/lib/ratelimit";
import { roomAction } from "@/lib/service";

export async function POST(req: Request, ctx: { params: Promise<{ code: string }> }) {
  try {
    const player = await requireSessionPlayer();
    if (!player) return unauthorized();
    const limit = roomActionLimiter.check(player.id);
    if (!limit.allowed) return tooMany(limit.retryAfterSeconds);
    const { code } = await ctx.params;
    const body = await req.json();
    const { actionId, type, amount, targetId, isPublic, locked } = body;
    return json(await roomAction(player, code, String(actionId ?? ""), String(type ?? ""), {
      amount: amount === undefined ? undefined : Number(amount),
      targetId: targetId === undefined ? undefined : String(targetId),
      isPublic: isPublic === undefined ? undefined : Boolean(isPublic),
      locked: locked === undefined ? undefined : Boolean(locked),
    }));
  } catch (err) { return fail(err); }
}
