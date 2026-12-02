import assert from "node:assert/strict";
import { test } from "node:test";
import { Simulation } from "../dist/solver.js";

const settings = {
  map: "classic", experiment: "tournament", seed: "43", populationSize: 1000,
  generationLimit: 500, chromosomeLengthMultiplier: 6, mutationPercentages: [10, 7, 5],
  shuffleMultiplier: 2, inversionPercentage: 10, tournamentSize: 3,
  duplicatePenalty: 5000, bonuses: [10000, 5000, 1000],
};

test("record birth traces match the replay and leave seeded outcomes unchanged", () => {
  const plain = new Simulation(settings);
  const traced = new Simulation(settings, true, true);
  const observedStages = new Set();
  let tracked = { evaluated: 0, unique: 0 };

  for (let generation = 1; generation <= settings.generationLimit; generation++) {
    const { rows, done, birth, tourSearch } = traced.nextGeneration();
    assert.deepEqual(plain.nextGeneration(), { rows, done });
    assert.ok(tourSearch.evaluated >= tracked.evaluated);
    assert.ok(tourSearch.evaluated <= generation * settings.populationSize);
    assert.ok(tourSearch.unique >= tracked.unique && tourSearch.unique <= tourSearch.evaluated);
    const population = rows[1]?.split("\t").slice(2);
    if (population) {
      const complete = population.filter((route) => route.length === 20).length;
      assert.equal(tourSearch.evaluated - tracked.evaluated, complete);
    }
    tracked = tourSearch;
    const result = rows[0].split("\t");
    assert.equal(Boolean(birth), generation > 1 && Boolean(result[7]));

    if (birth) {
      assert.equal(birth.generation, generation);
      assert.notEqual(birth.parents[0].individual, birth.parents[1].individual);
      const [parentA, parentB] = birth.parents.map(({ genome }) => genome.split("-"));
      let genes = [...parentA.slice(0, birth.crossover), ...parentB.slice(birth.crossover)];
      assert.equal(birth.stages[0].kind, "crossover");
      assert.equal(birth.stages[0].genome, genes.join("-"));

      for (const [i, stage] of birth.stages.entries()) {
        observedStages.add(stage.kind);
        if (stage.kind === "mutation") {
          for (const { position, from, to } of stage.mutations) {
            assert.equal(genes[position], from);
            genes[position] = to;
          }
          assert.equal(stage.genome, genes.join("-"));
        }
        if (stage.kind === "shuffle") {
          assert.deepEqual(stage.genome.split("-").sort(), genes.slice().sort());
        }
        if (stage.kind === "inversion") {
          assert.ok(stage.gainKm > 0);
          assert.equal(stage.stats.cities, birth.stages[i - 1].stats.cities);
          assert.ok(Math.abs(birth.stages[i - 1].stats.km - stage.stats.km - stage.gainKm) < 1e-7);
        }
        genes = stage.genome.split("-");
      }
      const final = birth.stages.at(-1);
      assert.equal(final.genome, result[7]);
      assert.equal(final.stats.fitness, Number(result[2]));
      assert.equal(final.stats.km, Number(result[6]));
    }

    if (done) {
      assert.equal(generation, 84);
      break;
    }
  }

  assert.deepEqual([...observedStages].sort(), ["crossover", "inversion", "mutation", "shuffle"]);
});
