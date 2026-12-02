import { Simulation, type BirthTrace, type RunSettings } from "./solver.js";
import type { TourSearchStats } from "./tour-search.js";

const scope = self as DedicatedWorkerGlobalScope;
const generationDelayMs = 25;

type WorkerRequest = RunSettings | { type: "preview"; map: "states" };

type WorkerUpdate =
  | { type: "preview"; rows: string[] }
  | { type: "progress"; rows: string[]; done: boolean; birth?: BirthTrace; tourSearch?: TourSearchStats }
  | { type: "error"; message: string };

function post(update: WorkerUpdate) {
  scope.postMessage(update);
}

function postError(error: unknown) {
  post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  scope.close();
}

scope.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  scope.onmessage = null;
  try {
    if ("type" in data) {
      const preview = new Simulation({
        map: data.map, experiment: "tournament", seed: "42", populationSize: 50, generationLimit: 50,
        chromosomeLengthMultiplier: 2, mutationPercentages: [10, 7, 5], shuffleMultiplier: 2,
        inversionPercentage: 10, tournamentSize: 3, duplicatePenalty: 5000, bonuses: [10000, 5000, 1000],
      });
      post({ type: "preview", rows: preview.initialRows() });
      scope.close();
      return;
    }
    const simulation = new Simulation(data, true, true);
    const header = simulation.initialRows();

    function step() {
      try {
        const update = simulation.nextGeneration();
        post({ type: "progress", ...update });
        if (update.done) scope.close();
        else setTimeout(step, generationDelayMs);
      } catch (error) {
        postError(error);
      }
    }

    post({ type: "progress", rows: header, done: false });
    step();
  } catch (error) {
    postError(error);
  }
};
