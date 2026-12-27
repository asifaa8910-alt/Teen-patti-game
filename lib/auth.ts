import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

const COOKIE = "tp_session";
function secret(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s && process.env.NODE_ENV === "production")
    throw new Error("AUTH_SECRET env var is required in production");
  return new TextEncoder().encode(s ?? "dev-only-secret-change-me");
}
export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);

export async function setSessionCookie(playerId: string, username: string): Promise<void> {
  const token = await new SignJWT({ username })
    .setProtectedHeader({ alg: "HS256" }).setSubject(playerId)
    .setIssuedAt().setExpirationTime("30d").sign(secret());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: "lax", path: "/",
    secure: process.env.NODE_ENV === "production", maxAge: 60 * 60 * 24 * 30,
  });
}
export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
export async function currentSession(): Promise<{ id: string; username: string } | null> {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    if (!payload.sub) return null;
    return { id: payload.sub, username: String(payload.username ?? "") };
  } catch { return null; }
}
export async function currentPlayerId(): Promise<string | null> {
  return (await currentSession())?.id ?? null;
}
