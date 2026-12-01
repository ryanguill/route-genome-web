import assert from "node:assert/strict";
import { test } from "node:test";
import { Simulation } from "../dist/solver.js";
import { STATE_CITIES, STATE_OPTIMUM } from "../dist/state-cities.js";

const symbols = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const contiguousStates = "AL AR AZ CA CO CT DE FL GA IA ID IL IN KS KY LA MA MD ME MI MN MO MS MT NC ND NE NH NJ NM NV NY OH OK OR PA RI SC SD TN TX UT VA VT WA WI WV WY".split(" ");

const settings = {
  map: "states", experiment: "tournament", seed: "43", populationSize: 100,
  generationLimit: 50, chromosomeLengthMultiplier: 6, mutationPercentages: [10, 7, 5],
  shuffleMultiplier: 2, inversionPercentage: 10, tournamentSize: 3,
  duplicatePenalty: 5000, bonuses: [10000, 5000, 1000],
};

function legMeters([, , , lat1, lon1], [, , , lat2, lon2]) {
  const radians = Math.PI / 180;
  const lat = lat1 * radians;
  const otherLat = lat2 * radians;
  const hav = Math.sin((otherLat - lat) / 2) ** 2 +
    Math.cos(lat) * Math.cos(otherLat) * Math.sin((lon2 - lon1) * radians / 2) ** 2;
  return Math.round(6372797 * (2 * Math.atan2(Math.sqrt(hav), Math.sqrt(1 - hav))));
}

test("the challenge has one unique location in each contiguous state", () => {
  assert.deepEqual(STATE_CITIES.map(([, , state]) => state).sort(), contiguousStates);
  assert.equal(new Set(STATE_CITIES.map(([triplet]) => triplet)).size, 48);
  assert.equal(new Set(STATE_CITIES.map(([, , , lat, lon]) => `${lat},${lon}`)).size, 48);
});

test("the certified route visits all 48 cities and matches its integer-meter length", () => {
  assert.ok(STATE_OPTIMUM);
  assert.equal(STATE_OPTIMUM.tour.length, 48);
  assert.equal(new Set(STATE_OPTIMUM.tour).size, 48);
  const stops = [...STATE_OPTIMUM.tour].map((letter) => STATE_CITIES[symbols.indexOf(letter)]);
  const meters = stops.reduce((sum, city, i) => sum + legMeters(city, stops[(i + 1) % stops.length]), 0);
  assert.equal(meters, 18_929_490);
  assert.equal(STATE_OPTIMUM.kilometers * 1000, meters);
});

test("the live solver emits v4 snapshots with distinct cities above index 31", () => {
  const sim = new Simulation(settings);
  const header = sim.initialRows();
  assert.equal(header[0], "gats-replay\t4");
  assert.equal(header.filter((row) => row.startsWith("C\t")).length, 48);
  assert.equal(header.at(-1), `O\t${STATE_OPTIMUM.kilometers}\t0\t${STATE_OPTIMUM.tour}`);
  let sawUpperMask = false;
  for (let generation = 1; generation <= settings.generationLimit; generation++) {
    const { rows, done } = sim.nextGeneration();
    assert.match(rows[0], new RegExp(`^G\\t${generation}\\t`));
    assert.equal(rows[0].split("\t")[10].split("-").length, 288);
    if (rows[1]) {
      const [kind, stamp, ...routes] = rows[1].split("\t");
      assert.equal(kind, "P");
      assert.equal(Number(stamp), generation);
      assert.equal(routes.length, settings.populationSize);
      for (const route of routes) {
        assert.equal(new Set(route).size, route.length);
        for (const letter of route) {
          const index = symbols.indexOf(letter);
          assert.ok(index >= 0 && index < 48);
          sawUpperMask ||= index >= 32;
        }
      }
    }
    assert.equal(done, generation === settings.generationLimit);
  }
  assert.ok(sawUpperMask);
});
