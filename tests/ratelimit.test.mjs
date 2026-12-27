import { test } from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, clientIp } from "../lib/ratelimit.ts";

test("rate limiter allows up to the limit, then blocks with retry-after", () => {
  const limiter = createRateLimiter(3, 60_000);
  const t0 = 1_000_000;
  assert.equal(limiter.check("a", t0).allowed, true);
  assert.equal(limiter.check("a", t0 + 1000).allowed, true);
  const third = limiter.check("a", t0 + 2000);
  assert.equal(third.allowed, true);
  assert.equal(third.remaining, 0);
  const blocked = limiter.check("a", t0 + 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= 60);
});

test("rate limiter keys are independent and windows reset", () => {
  const limiter = createRateLimiter(1, 10_000);
  const t0 = 5_000_000;
  assert.equal(limiter.check("user-1", t0).allowed, true);
  assert.equal(limiter.check("user-2", t0).allowed, true); // different key
  assert.equal(limiter.check("user-1", t0 + 100).allowed, false);
  assert.equal(limiter.check("user-1", t0 + 10_001).allowed, true); // window reset
});

test("clientIp reads the first x-forwarded-for entry safely", () => {
  const req = new Request("http://localhost/api", {
    headers: { "x-forwarded-for": "203.0.113.7, 10.0.0.1" },
  });
  assert.equal(clientIp(req), "203.0.113.7");
  const bare = new Request("http://localhost/api");
  assert.equal(clientIp(bare), "unknown");
});
