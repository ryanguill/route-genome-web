import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const javaCommit = "1ef321d566e37bf15cba396ac53d0634aae4ea9d";
const fixtureFile = new URL("./fixtures/java-1ef321d.json", import.meta.url);
const standard = {
  seed: "42",
  populationSize: 100,
  generationLimit: 100,
  chromosomeLengthMultiplier: 6,
  mutationPercentages: [10, 7, 5],
  shuffleMultiplier: 2,
  inversionPercentage: 10,
  tournamentSize: 3,
  duplicatePenalty: 5000,
  bonuses: [10000, 5000, 1000],
};

const scenarios = [
  ...["baseline", "fitness", "inversion", "tournament"].map((experiment) => ({
    name: experiment,
    settings: { ...standard, experiment },
  })),
  {
    name: "exact optimum stops the tournament at generation 84",
    settings: { ...standard, experiment: "tournament", seed: "43", populationSize: 1000, generationLimit: 500 },
  },
  {
    name: "custom tournament settings and the maximum signed seed",
    settings: {
      ...standard, experiment: "tournament", seed: "9223372036854775807",
      populationSize: 71, generationLimit: 53, chromosomeLengthMultiplier: 4,
      mutationPercentages: [17, 0, 13], shuffleMultiplier: 8.5,
      inversionPercentage: 35, tournamentSize: 5,
    },
  },
  {
    name: "custom baseline penalty and bonuses with the minimum signed seed",
    settings: {
      ...standard, experiment: "baseline", seed: "-9223372036854775808",
      populationSize: 73, generationLimit: 55, chromosomeLengthMultiplier: 7,
      mutationPercentages: [100, 25, 5], shuffleMultiplier: 3.2,
      duplicatePenalty: 24567, bonuses: [12500, 6400, 3200],
    },
  },
];

function summarize(rows) {
  const stable = createHash("sha256");
  const generations = [];
  const snapshots = [];
  let firstComplete = 0;
  let optimalGeneration = 0;
  let optimalKm;
  for (const row of rows) {
    const fields = row.split("\t");
    switch (fields[0]) {
      case "C":
        stable.update(JSON.stringify([...fields.slice(0, 4), +fields[4], +fields[5]]) + "\n");
        continue;
      case "O":
        optimalKm = +fields[1];
        stable.update(JSON.stringify([fields[0], optimalKm, +fields[2], fields[3]]) + "\n");
        continue;
      case "G": {
        const generation = +fields[1];
        const distance = fields[11] ? +fields[11] : null;
        if (distance !== null) {
          firstComplete ||= generation;
          if (Math.abs(distance - optimalKm) <= 1e-6) optimalGeneration ||= generation;
        }
        // Nearly equivalent Java and JS floating-point values are checked separately.
        stable.update(JSON.stringify([
          fields[0], generation, +fields[4], +fields[5], fields[7], fields[10], +fields[12],
        ]) + "\n");
        generations.push({
          generation, bestFitness: +fields[2], meanFitness: +fields[3], bestDistance: +fields[6],
          leaderFitness: +fields[8], leaderDistance: +fields[9], shortestCompleteKm: distance,
        });
        continue;
      }
      case "P":
        snapshots.push(+fields[1]);
        break;
      case "gats-replay":
        break;
      default:
        throw new Error(`Unexpected replay row ${fields[0]}`);
    }
    stable.update(row + "\n");
  }
  const { generation: finalGeneration } = generations.at(-1);
  const checkpoints = new Set([
    1, Math.ceil(finalGeneration / 2), finalGeneration, firstComplete, optimalGeneration,
  ]);
  return {
    digest: stable.digest("hex"),
    finalGeneration,
    firstComplete,
    optimalGeneration,
    snapshots,
    checkpoints: generations.filter(({ generation }) => checkpoints.has(generation)),
  };
}

const harness = `
import com.Config;
import com.Experiment;
import com.GeneticAlgorithmTravellingSalesman;
import com.ReplayWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.Properties;
import java.util.Random;

public class ParityCapture {
    public static void main(String[] args) {
        Properties settings = new Properties();
        for (int i = 2; i < args.length; i += 2) {
            settings.setProperty(args[i], args[i + 1]);
        }
        PrintWriter output = new PrintWriter(System.out, false, StandardCharsets.UTF_8);
        new GeneticAlgorithmTravellingSalesman(new Config(settings), new Random(Long.parseLong(args[1])),
                new ReplayWriter(output), false, Experiment.fromId(args[0])).run();
        output.flush();
    }
}
`;

function regenerateFixtures() {
  const javaRepo = fileURLToPath(new URL("../../ga-travelling-salesman/", import.meta.url));
  assert.equal(execFileSync("git", ["-C", javaRepo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), javaCommit);
  assert.equal(execFileSync("git", ["-C", javaRepo, "status", "--porcelain", "--", "src"], { encoding: "utf8" }).trim(), "");
  const directory = mkdtempSync(join(tmpdir(), "route-genome-parity-"));
  try {
    const source = join(directory, "ParityCapture.java");
    writeFileSync(source, harness);
    execFileSync("javac", ["--release", "17", "-sourcepath", join(javaRepo, "src"), "-d", directory, source]);
    const runs = scenarios.map(({ name, settings }) => {
      const properties = {
        NUMBER_OF_CHROMOSOMES_PER_GENERATION: settings.populationSize,
        NUMBER_OF_GENERATIONS_TO_RUN: settings.generationLimit,
        CHROMOSOME_LENGTH_MULTIPLIER: settings.chromosomeLengthMultiplier,
        FIRST_MUTATION_PERCENTAGE: settings.mutationPercentages[0],
        SECOND_MUTATION_PERCENTAGE: settings.mutationPercentages[1],
        THIRD_MUTATION_PERCENTAGE: settings.mutationPercentages[2],
        CHROMOSOME_SHUFFLE_ODDS_MULTIPLIER: settings.shuffleMultiplier,
        INVERSION_PERCENTAGE: settings.inversionPercentage,
        TOURNAMENT_SIZE: settings.tournamentSize,
        DUPLICATE_LOCATION_SCORE_PENALTY: settings.duplicatePenalty,
        SUPER_INDIVIDUAL_BONUS_FIRST: settings.bonuses[0],
        SUPER_INDIVIDUAL_BONUS_SECOND: settings.bonuses[1],
        SUPER_INDIVIDUAL_BONUS_THIRD: settings.bonuses[2],
      };
      const output = execFileSync("java", ["-cp", directory, "ParityCapture", settings.experiment, settings.seed,
        ...Object.entries(properties).flatMap(([key, value]) => [key, String(value)]),
      ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      return { name, ...summarize(output.replace(/\r?\n$/, "").split(/\r?\n/)) };
    });
    writeFileSync(fixtureFile, JSON.stringify({ javaCommit, runs }, null, 2) + "\n");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv.includes("--regenerate-java-fixtures")) {
  regenerateFixtures();
} else {
  const { Simulation } = await import("../dist/solver.js");
  const fixtures = JSON.parse(readFileSync(fixtureFile, "utf8"));

  function run(settings) {
    const simulation = new Simulation(settings);
    const rows = simulation.initialRows();
    for (let i = 0; i < settings.generationLimit; i++) {
      const result = simulation.nextGeneration();
      rows.push(...result.rows);
      if (result.done) return rows;
    }
    assert.fail("Simulation did not stop at its generation limit.");
  }

  assert.equal(fixtures.javaCommit, javaCommit);
  assert.equal(fixtures.runs.length, scenarios.length);
  for (const [scenarioIndex, { name, settings }] of scenarios.entries()) {
    test(`Java seeded parity · ${name}`, () => {
      const { checkpoints, ...actual } = summarize(run(settings));
      const { name: referenceName, checkpoints: expectedCheckpoints, ...expected } = fixtures.runs[scenarioIndex];
      assert.equal(referenceName, name);
      assert.deepEqual(actual, expected);
      assert.deepEqual(checkpoints.map(({ generation }) => generation), expectedCheckpoints.map(({ generation }) => generation));
      for (const [index, checkpoint] of checkpoints.entries()) {
        for (const [key, value] of Object.entries(checkpoint)) {
          const expectedValue = expectedCheckpoints[index][key];
          if (expectedValue === null || value === null) {
            assert.equal(value, expectedValue, key);
          } else {
            assert.ok(Math.abs(value - expectedValue) <= 1e-6, `${key} at generation ${checkpoint.generation}: ${value} vs ${expectedValue}`);
          }
        }
      }
    });
  }

  test("Two independently initialized runs with the same seed produce identical replays", () => {
    const { settings } = scenarios[5];
    assert.deepEqual(run(settings), run(settings));
    assert.notDeepEqual(run(settings), run({ ...settings, seed: "1" }));
  });
}
