import { store } from "@/lib/store";
import { json, fail } from "@/lib/api";

// Landing flow step 1 (username) -> step 2 (password): tell the client
// whether this username logs in or creates a new account.
export async function POST(req: Request) {
  try {
    const { username } = await req.json();
    const name = String(username ?? "").trim();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(name))
      return json({ exists: false, valid: false, error: "Username must be 3-20 characters: letters, numbers or underscore." });
    const player = await store.getPlayerByUsername(name);
    return json({ exists: Boolean(player), valid: true });
  } catch (err) { return fail(err); }
}
