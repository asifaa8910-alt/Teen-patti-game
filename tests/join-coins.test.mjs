import { test } from "node:test";
import assert from "node:assert/strict";
import { store } from "../lib/store.ts";
import { createRoom, joinRoomByCode } from "../lib/service.ts";

// Regression: joining a room wiped the joiner's balance to 0 (their
// 10,000 welcome coins vanished) because joinRoomByCode invented a 0
// balance for the joiner and withRoom wrote it back to the DB.
test("new user keeps 10,000 welcome coins after joining a room", async () => {
  const suffix = Date.now().toString(36);
  const host = await store.createPlayer(`host_${suffix}`, "hash");
  const guest = await store.createPlayer(`guest_${suffix}`, "hash");
  assert.equal(guest.coins, 10000);

  const room = await createRoom(host, 4, false, 100);
  const joined = await joinRoomByCode(guest, room.code);

  const guestSeat = joined.seats.find((s) => s.playerId === guest.id);
  assert.equal(guestSeat.coins, 10000);
  const after = await store.getPlayerById(guest.id);
  assert.equal(after.coins, 10000);
});
