import assert from "node:assert/strict";
import { test } from "node:test";
import { TourSearch } from "../dist/tour-search.js";

test("rotating or reversing a complete tour does not create a new tour", () => {
  const search = new TourSearch();
  assert.deepEqual(search.snapshot(), { evaluated: 0, unique: 0, estimated: false });
  for (const route of [[0, 1, 2, 3], [2, 3, 0, 1], [1, 0, 3, 2], [0, 1, 3, 2]]) {
    search.add(Uint8Array.from(route));
  }
  assert.deepEqual(search.snapshot(), { evaluated: 4, unique: 2, estimated: false });
});

test("large searches estimate distinct tours and ignore repeated candidates", () => {
  const search = new TourSearch();
  const innerCities = [2, 3, 4, 5, 6, 7, 8, 9, 10];
  const route = new Uint8Array(12);
  route[1] = 1;
  route[11] = 11;
  for (let rank = 0; rank < 120_000; rank++) {
    let remainder = rank;
    const available = innerCities.slice();
    for (let i = 2; i < 11; i++) {
      const divisor = available.length;
      route[i] = available.splice(remainder % divisor, 1)[0];
      remainder = Math.floor(remainder / divisor);
    }
    search.add(route);
    if (rank === 99_999) assert.equal(search.snapshot().estimated, false);
  }
  const stats = search.snapshot();
  assert.equal(stats.estimated, true);
  assert.ok(Math.abs(stats.unique - 120_000) < 2_400);
  for (let i = 0; i < 10_000; i++) search.add(route);
  assert.deepEqual(search.snapshot(), { ...stats, evaluated: 130_000 });
});
