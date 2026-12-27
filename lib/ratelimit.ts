/* Simple fixed-window rate limiter.
   NOTE: buckets live in this server instance's memory. On Vercel (hobby)
   each function instance has its own buckets, so limits are approximate
   across instances — good enough to stop casual spam/brute-force at the
   current scale. For strict global limits, move buckets to Redis/Upstash
   or Postgres later. */

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function createRateLimiter(limit: number, windowMs: number) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    check(key: string, now: number = Date.now()): RateLimitResult {
      // Opportunistic cleanup so the map cannot grow unbounded.
      if (buckets.size > 5000) {
        for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
      }
      const bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, remaining: limit - 1, retryAfterSeconds: 0 };
      }
      if (bucket.count >= limit) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
        };
      }
      bucket.count += 1;
      return { allowed: true, remaining: limit - bucket.count, retryAfterSeconds: 0 };
    },
  };
}

/** Auth endpoints (login/register/check): strict, per IP + username. */
export const authLimiter = createRateLimiter(10, 60_000);
/** Room creation (multiplayer + bot tables): per player. */
export const roomCreateLimiter = createRateLimiter(10, 60_000);
/** Joining by code: per player (a bit looser, mistyped codes happen). */
export const roomJoinLimiter = createRateLimiter(30, 60_000);
/** In-room actions (bet/pack/admin/...): per player. Polling GETs are NOT limited. */
export const roomActionLimiter = createRateLimiter(60, 60_000);

/** Best-effort client IP behind Vercel/Amplify proxies. */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (req.headers.get("x-real-ip") ?? "unknown").slice(0, 64);
}
