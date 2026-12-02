import { CITY_DISTANCES } from "./city-distances.js";
import { JavaRandom, nextDown } from "./java-random.js";
import { STATE_CITIES, STATE_OPTIMUM } from "./state-cities.js";
import { TourSearch, type TourSearchStats } from "./tour-search.js";

export type Experiment = "baseline" | "fitness" | "inversion" | "tournament";
export type SimulationMap = "classic" | "states";

export interface RunSettings {
  map?: SimulationMap;
  experiment: Experiment;
  seed: string;
  populationSize: number;
  generationLimit: number;
  chromosomeLengthMultiplier: number;
  mutationPercentages: [number, number, number];
  shuffleMultiplier: number;
  inversionPercentage: number;
  tournamentSize: number;
  duplicatePenalty: number;
  bonuses: [number, number, number];
}

export interface BirthStats {
  cities: number;
  km: number;
  duplicates: number;
  fitness: number;
}

interface BirthParent {
  individual: number;
  genome: string;
  stats: BirthStats;
}

interface BirthStage {
  kind: "crossover" | "mutation" | "shuffle" | "inversion";
  genome: string;
  stats: BirthStats;
  mutations?: { position: number; from: string; to: string }[];
  gainKm?: number;
}

export interface BirthTrace {
  generation: number;
  individual: number;
  crossover: number;
  parents: [BirthParent, BirthParent];
  stages: BirthStage[];
}

interface BirthBuffer {
  parentA: Uint16Array;
  parentB: Uint16Array;
  crossover: Uint16Array;
  // Three accepted replacements at most, each packed as position and new gene.
  mutations: Uint32Array;
  mutationCount: Uint8Array;
  // Three cuts and a packed section order per child. Order zero means no shuffle.
  shuffle: Uint16Array;
  inversion: Uint8Array;
}

interface GenerationUpdate {
  rows: string[];
  done: boolean;
  birth?: BirthTrace;
  tourSearch?: TourSearchStats;
}

const ALPHABET = 26;
const TRIPLET_COUNT = ALPHABET ** 3;
const A = "A".charCodeAt(0);
const REPLAY_SYMBOLS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const CLOSED_TOUR_ADJUSTMENT = 5000;
const OPTIMUM_TOLERANCE = 1e-6;

const CLASSIC_CITIES = [
  ["AAA", "Memphis", "TN", 35.15, -90.05],
  ["BBB", "Beverly Hills", "CA", 34.088808, -118.40612],
  ["CCC", "Las Vegas", "NV", 36.17208, -115.12237],
  ["DDD", "Seattle", "WA", 47.63287, -122.32253],
  ["EEE", "Denver", "CO", 39.75, -104.99],
  ["FFF", "Chicago", "IL", 41.7446, -87.71188],
  ["GGG", "Portland", "ME", 43.6606, -70.2589],
  ["HHH", "Brooklyn", "NY", 40.645099, -73.945032],
  ["III", "Richmond", "VA", 37.633316, -77.54775],
  ["JJJ", "Orlando", "FL", 28.53988, -81.37267],
  ["KKK", "Boise", "ID", 43.622, -116.322],
  ["LLL", "Minneapolis", "MN", 44.943, -93.093],
  ["MMM", "San Antonio", "TX", 29.4685, -98.5264],
  ["NNN", "New Orleans", "LA", 29.956, -90.079],
  ["OOO", "Pittsburgh", "PA", 40.366, -79.897],
  ["PPP", "Billings", "MT", 45.774, -108.500],
  ["QQQ", "Bismark", "ND", 46.823, -100.774],
  ["RRR", "Santa Fe", "NM", 35.791, -105.993],
  ["SSS", "Charleston", "SC", 32.7795, -79.937],
  ["TTT", "San Francisco", "CA", 37.78, -122.42],
] as const;

type City = readonly [triplet: string, name: string, state: string, latitude: number, longitude: number];

interface MapData {
  cities: readonly City[];
  optimum: { kilometers: number; tour: string } | undefined;
  cityCodes: Uint16Array;
  cityIndex: Int8Array;
  distances: Float64Array;
  unitsPerKm: number;
  coverageWeight: number;
  duplicateTiebreak: number;
  replayVersion: number;
}

function buildCityIndices(cities: readonly City[]): Pick<MapData, "cityCodes" | "cityIndex"> {
  const cityCodes = new Uint16Array(cities.length);
  const cityIndex = new Int8Array(TRIPLET_COUNT).fill(-1);
  for (const [index, [triplet]] of cities.entries()) {
    let code = 0;
    for (const letter of triplet) {
      code = code * ALPHABET + letter.charCodeAt(0) - A;
    }
    cityCodes[index] = code;
    cityIndex[code] = index;
  }
  return { cityCodes, cityIndex };
}

function roundedDistanceMatrix(cities: readonly City[]): Float64Array {
  const radians = Math.PI / 180;
  const coordinates = cities.map(([, , , latitude, longitude]) => ({
    latitude: latitude * radians,
    longitude: longitude * radians,
    cosine: Math.cos(latitude * radians),
  }));
  const count = cities.length;
  const distances = new Float64Array(count ** 2);
  for (let i = 0; i < count; i++) {
    const from = coordinates[i];
    for (let j = i + 1; j < count; j++) {
      const to = coordinates[j];
      const dLatitude = Math.sin((to.latitude - from.latitude) / 2);
      const dLongitude = Math.sin((to.longitude - from.longitude) / 2);
      const a = Math.min(1, dLatitude ** 2 + from.cosine * to.cosine * dLongitude ** 2);
      // Meter weights are non-negative integers and are summed before converting to km.
      const meters = Math.round(6372797 * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))));
      distances[i * count + j] = distances[j * count + i] = meters;
    }
  }
  return distances;
}

const CLASSIC: MapData = {
  cities: CLASSIC_CITIES,
  optimum: { kilometers: 13523.309065536, tour: "AMRECBTDKPQLFOGHISJN" },
  ...buildCityIndices(CLASSIC_CITIES),
  distances: CITY_DISTANCES,
  unitsPerKm: 1,
  coverageWeight: 100000,
  duplicateTiebreak: 1e-9,
  replayVersion: 3,
};

const stateDistances = roundedDistanceMatrix(STATE_CITIES);
const STATES: MapData = {
  cities: STATE_CITIES,
  optimum: STATE_OPTIMUM,
  ...buildCityIndices(STATE_CITIES),
  distances: stateDistances,
  unitsPerKm: 1000,
  coverageWeight: Math.ceil(Math.max(...stateDistances) * STATE_CITIES.length / 1000) + 1,
  // Total penalty stays smaller than the one-meter distance resolution.
  duplicateTiebreak: 1e-7,
  replayVersion: 4,
};

const TRIPLETS = Array.from({ length: TRIPLET_COUNT }, (_, code) => String.fromCharCode(
  A + Math.floor(code / (ALPHABET ** 2)),
  A + Math.floor(code / ALPHABET) % ALPHABET,
  A + code % ALPHABET,
));

function validateInteger(label: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be a whole number from ${min} to ${max}.`);
  }
}

function validateSettings(settings: RunSettings): bigint {
  if (settings.map !== undefined && settings.map !== "classic" && settings.map !== "states") {
    throw new Error("Unknown simulation map.");
  }
  if (!(["baseline", "fitness", "inversion", "tournament"] as const).includes(settings.experiment)) {
    throw new Error("Unknown solver experiment.");
  }
  validateInteger("Population size", settings.populationSize, 50, 10000);
  validateInteger("Generation limit", settings.generationLimit, 50, 5000);
  validateInteger("Chromosome length multiplier", settings.chromosomeLengthMultiplier, 2, 20);
  validateInteger("Inversion percentage", settings.inversionPercentage, 0, 100);
  validateInteger("Tournament size", settings.tournamentSize, 2, 10);
  validateInteger("Duplicate location score penalty", settings.duplicatePenalty, 0, 100000);
  if (settings.mutationPercentages.length !== 3 || settings.bonuses.length !== 3) {
    throw new Error("Enter three mutation chances and three roulette bonuses.");
  }
  for (const percentage of settings.mutationPercentages) {
    validateInteger("Mutation percentage", percentage, 0, 100);
  }
  for (const boost of settings.bonuses) {
    validateInteger("Roulette bonus", boost, 0, 100000);
  }
  if (!Number.isInteger(settings.shuffleMultiplier * 10)
      || settings.shuffleMultiplier < 0 || settings.shuffleMultiplier > 99.9) {
    throw new Error("Enter a shuffle multiplier from 0 to 99.9 in steps of 0.1.");
  }
  if (/^-?[0-9]{1,19}$/.test(settings.seed)) {
    const seed = BigInt(settings.seed);
    if (seed >= -(1n << 63n) && seed < (1n << 63n)) {
      return seed;
    }
  }
  throw new Error("Enter a seed between −9223372036854775808 and 9223372036854775807.");
}

export class Simulation {
  private readonly settings: RunSettings;
  private readonly map: MapData;
  private readonly random: JavaRandom;
  private readonly chromosomeLength: number;
  private readonly scores: Float64Array;
  private readonly order: number[];
  private readonly weights: Float64Array;
  private readonly route: Uint8Array;
  private readonly invertedCityGenes: Int16Array;
  private readonly shuffleBuffer: Uint16Array;
  private readonly cuts = new Uint16Array(5);
  private readonly sections = new Uint8Array(4);
  private readonly baseline: boolean;
  private readonly tournament: boolean;
  private readonly useInversion: boolean;
  private readonly birthBuffer?: BirthBuffer;
  private readonly tourSearch?: TourSearch;
  private readonly evaluated: BirthStats = { cities: 0, km: 0, duplicates: 0, fitness: 0 };
  private population: Uint16Array;
  private children: Uint16Array;
  private routeDuplicates = 0;
  private generation = 0;
  private shuffleOdds = 0;
  private done = false;
  private bestFitness = Number.POSITIVE_INFINITY;
  private bestKm = 0;
  private shortestCompleteKm = Number.POSITIVE_INFINITY;
  private shortestCompleteGeneration = 0;

  constructor(settings: RunSettings, captureBirth = false, trackTours = false) {
    this.random = new JavaRandom(validateSettings(settings));
    this.settings = {
      ...settings,
      mutationPercentages: [...settings.mutationPercentages],
      bonuses: [...settings.bonuses],
    };
    this.map = settings.map === "states" ? STATES : CLASSIC;
    const cityCount = this.map.cities.length;
    this.route = new Uint8Array(cityCount);
    this.invertedCityGenes = new Int16Array(cityCount);
    this.chromosomeLength = cityCount * settings.chromosomeLengthMultiplier;
    const size = settings.populationSize;
    this.population = new Uint16Array(size * this.chromosomeLength);
    this.children = new Uint16Array(this.population.length);
    this.scores = new Float64Array(size);
    this.order = Array.from({ length: size }, (_, index) => index);
    this.weights = new Float64Array(Math.floor(size / 2));
    this.shuffleBuffer = new Uint16Array(this.chromosomeLength);
    this.baseline = settings.experiment === "baseline";
    this.tournament = settings.experiment === "tournament";
    this.useInversion = (this.tournament || settings.experiment === "inversion") && settings.inversionPercentage > 0;
    if (trackTours) this.tourSearch = new TourSearch();
    if (captureBirth) {
      this.birthBuffer = {
        parentA: new Uint16Array(size),
        parentB: new Uint16Array(size),
        crossover: new Uint16Array(size),
        mutations: new Uint32Array(size * 3),
        mutationCount: new Uint8Array(size),
        shuffle: new Uint16Array(size * 4),
        inversion: new Uint8Array(size),
      };
    }
    for (let i = 0; i < this.population.length; i++) {
      this.population[i] = this.random.int(TRIPLET_COUNT);
    }
  }

  initialRows(): string[] {
    const { cities, optimum, replayVersion } = this.map;
    const rows = ["gats-replay\t" + replayVersion, ...cities.map((city) => "C\t" + city.join("\t"))];
    if (optimum) {
      rows.push(["O", optimum.kilometers, this.baseline ? CLOSED_TOUR_ADJUSTMENT : 0, optimum.tour].join("\t"));
    }
    return rows;
  }

  nextGeneration(): GenerationUpdate {
    if (this.done) {
      return { rows: [], done: true };
    }

    this.generation++;
    if (this.generation > 1) {
      this.breed();
    }

    const size = this.settings.populationSize;
    const { optimum } = this.map;
    const cityCount = this.route.length;
    let meanFitness = 0;
    let meanCoverage = 0;
    let maxCoverage = 0;
    let leader = 0;
    let leaderFitness = Number.POSITIVE_INFINITY;
    let leaderKm = 0;

    for (let chromosome = 0; chromosome < size; chromosome++) {
      const { cities: coverage, km: routeKm, fitness } =
        this.evaluateGenome(this.population, chromosome * this.chromosomeLength);
      if (coverage === cityCount) this.tourSearch?.add(this.route);

      this.scores[chromosome] = fitness;
      meanFitness += fitness;
      meanCoverage += coverage;
      maxCoverage = Math.max(maxCoverage, coverage);
      if (fitness < leaderFitness) {
        leader = chromosome;
        leaderFitness = fitness;
        leaderKm = routeKm;
      }
      if (coverage === cityCount && routeKm < this.shortestCompleteKm - OPTIMUM_TOLERANCE) {
        this.shortestCompleteKm = routeKm;
        this.shortestCompleteGeneration = this.generation;
      }
    }

    meanFitness /= size;
    meanCoverage /= size;
    if (this.generation > 1) {
      this.shuffleOdds = meanCoverage * this.settings.shuffleMultiplier;
    }
    const leaderGenome = this.serializeGenome(this.population, leader * this.chromosomeLength);
    let bestGenome = "";
    let birth: BirthTrace | undefined;
    if (leaderFitness < this.bestFitness) {
      this.bestFitness = leaderFitness;
      this.bestKm = leaderKm;
      bestGenome = leaderGenome;
      if (this.birthBuffer && this.generation > 1) {
        birth = this.traceBirth(leader, this.birthBuffer);
      }
    }

    this.done = this.generation === this.settings.generationLimit
      || (optimum !== undefined && Math.abs(this.shortestCompleteKm - optimum.kilometers) <= OPTIMUM_TOLERANCE);
    const rows = [[
      "G", this.generation, this.bestFitness, meanFitness, meanCoverage, maxCoverage, this.bestKm,
      bestGenome, leaderFitness, leaderKm, leaderGenome,
      this.shortestCompleteGeneration === 0 ? "" : this.shortestCompleteKm,
      this.shortestCompleteGeneration,
    ].join("\t")];
    if (this.generation === 1 || this.generation % 10 === 0 || this.done) {
      rows.push(this.serializePopulation());
    }
    const update: GenerationUpdate = { rows, done: this.done };
    if (birth) update.birth = birth;
    if (this.tourSearch) update.tourSearch = this.tourSearch.snapshot();
    return update;
  }

  // The returned scratch stats may be overwritten by the next evaluation.
  private evaluateGenome(genes: Uint16Array, offset: number): BirthStats {
    const { distances, unitsPerKm, coverageWeight, duplicateTiebreak } = this.map;
    const cityCount = this.route.length;
    const closedTourAdjustment = CLOSED_TOUR_ADJUSTMENT * unitsPerKm;
    const coverage = this.decodeRoute(genes, offset);
    let routeDistance = 0;
    let weightedDistance = (cityCount - 1) * closedTourAdjustment;
    if (coverage > 1) {
      let previous = this.route[coverage - 1];
      for (let i = 0; i < coverage; i++) {
        const current = this.route[i];
        const distance = distances[current * cityCount + previous];
        weightedDistance -= closedTourAdjustment;
        weightedDistance += distance;
        routeDistance += distance;
        previous = current;
      }
    }
    const routeKm = routeDistance / unitsPerKm;
    const missing = cityCount - coverage;
    const score = this.evaluated;
    score.cities = coverage;
    score.km = routeKm;
    score.duplicates = this.routeDuplicates;
    score.fitness = this.baseline
      ? missing * 1000 + this.routeDuplicates * this.settings.duplicatePenalty + weightedDistance / unitsPerKm
      : missing * coverageWeight + Math.round(routeKm * 1000000) / 1000000 + this.routeDuplicates * duplicateTiebreak;
    return score;
  }

  private decodeRoute(genes: Uint16Array, offset: number): number {
    const { cityIndex } = this.map;
    let seenLow = 0;
    let seenHigh = 0;
    let duplicates = 0;
    let size = 0;
    const end = offset + this.chromosomeLength;
    for (let i = offset; i < end; i++) {
      const city = cityIndex[genes[i]];
      if (city < 0) {
        continue;
      }
      const bit = 1 << (city & 31);
      if (((city < 32 ? seenLow : seenHigh) & bit) !== 0) {
        duplicates++;
        continue;
      }
      if (city < 32) {
        seenLow |= bit;
      } else {
        seenHigh |= bit;
      }
      this.route[size++] = city;
    }
    this.routeDuplicates = duplicates;
    return size;
  }

  private breed(): void {
    let totalWeight = 0;
    if (!this.tournament) {
      for (let i = 0; i < this.order.length; i++) {
        this.order[i] = i;
      }
      this.order.sort((a, b) => this.scores[a] - this.scores[b]);
      const lastSurvivor = this.order[this.weights.length - 1];
      const scoreOffset = Math.max(1000000, this.scores[lastSurvivor] + 1);
      for (let i = 0; i < this.weights.length; i++) {
        totalWeight += scoreOffset - this.scores[this.order[i]] + (this.settings.bonuses[i] ?? 0);
        this.weights[i] = totalWeight;
      }
    }

    const random = this.random;
    const chromosomeLength = this.chromosomeLength;
    const birth = this.birthBuffer;
    for (let offset = 0; offset < this.children.length; offset += chromosomeLength) {
      const child = offset / chromosomeLength;
      let first: number;
      let second: number;
      if (this.tournament) {
        first = this.pickTournament(-1);
        second = this.pickTournament(first);
      } else {
        const firstPlace = this.findParent(random.double(totalWeight));
        const from = firstPlace === 0 ? 0 : this.weights[firstPlace - 1];
        const to = this.weights[firstPlace];
        let ticket = random.double(totalWeight - (to - from));
        if (ticket >= from) {
          ticket = Math.min(to + (ticket - from), nextDown(totalWeight));
        }
        first = this.order[firstPlace];
        second = this.order[this.findParent(ticket)];
      }

      if (random.boolean()) {
        const temporary = first;
        first = second;
        second = temporary;
      }
      const crossover = random.int(chromosomeLength + 1);
      const prefix = first * chromosomeLength;
      const suffix = second * chromosomeLength;
      this.children.set(this.population.subarray(prefix, prefix + crossover), offset);
      this.children.set(this.population.subarray(suffix + crossover, suffix + chromosomeLength), offset + crossover);
      if (birth) {
        birth.parentA[child] = first;
        birth.parentB[child] = second;
        birth.crossover[child] = crossover;
        birth.shuffle[child * 4 + 3] = 0;
      }

      let mutated = false;
      let mutationCount = 0;
      for (const chance of this.settings.mutationPercentages) {
        if (random.int(100) < chance) {
          const gene = random.int(TRIPLET_COUNT);
          const position = random.int(chromosomeLength);
          this.children[offset + position] = gene;
          if (birth) {
            birth.mutations[child * 3 + mutationCount++] = (position << 16) | gene;
          }
          mutated = true;
        }
      }
      if (!mutated && random.int(100) < this.shuffleOdds) {
        const order = this.shuffle(offset);
        if (birth) {
          const slot = child * 4;
          birth.shuffle[slot] = this.cuts[1];
          birth.shuffle[slot + 1] = this.cuts[2];
          birth.shuffle[slot + 2] = this.cuts[3];
          birth.shuffle[slot + 3] = order + 1;
        }
      }
      const inversion = this.settings.inversionPercentage;
      let inverted = false;
      if (this.useInversion && (inversion === 10 ? random.int(10) === 0 : random.int(100) < inversion)) {
        inverted = this.improveByInversion(offset);
      }
      if (birth) {
        birth.mutationCount[child] = mutationCount;
        birth.inversion[child] = Number(inverted);
      }
    }

    const previous = this.population;
    this.population = this.children;
    this.children = previous;
  }

  private pickTournament(excluded: number): number {
    const limit = this.settings.populationSize - (excluded < 0 ? 0 : 1);
    let winner = -1;
    for (let draw = 0; draw < this.settings.tournamentSize; draw++) {
      let candidate = this.random.int(limit);
      if (excluded >= 0 && candidate >= excluded) {
        candidate++;
      }
      if (winner < 0 || this.scores[candidate] < this.scores[winner]) {
        winner = candidate;
      }
    }
    return winner;
  }

  private findParent(ticket: number): number {
    let low = 0;
    let high = this.weights.length - 1;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ticket < this.weights[middle]) {
        high = middle;
      } else {
        low = middle + 1;
      }
    }
    return low;
  }

  private shuffle(offset: number): number {
    const { cuts, sections, random, chromosomeLength, children } = this;
    cuts[1] = random.int(chromosomeLength - 3);
    cuts[2] = random.range(cuts[1] + 1, chromosomeLength - 2);
    cuts[3] = random.range(cuts[2] + 1, chromosomeLength - 1);
    cuts[4] = chromosomeLength;

    for (let i = 0; i < sections.length; i++) {
      sections[i] = i;
    }
    let order = 0;
    for (let remaining = sections.length; remaining > 0; remaining--) {
      const pick = random.int(remaining);
      const section = sections[pick];
      sections[pick] = sections[remaining - 1];
      order |= section << (2 * (sections.length - remaining));
    }
    this.applyShuffle(children, offset, cuts, order);
    return order;
  }

  private applyShuffle(genes: Uint16Array, offset: number, cuts: Uint16Array, order: number): void {
    let destination = 0;
    for (let position = 0; position < this.sections.length; position++) {
      const section = (order >>> (2 * position)) & 3;
      this.shuffleBuffer.set(genes.subarray(offset + cuts[section], offset + cuts[section + 1]), destination);
      destination += cuts[section + 1] - cuts[section];
    }
    genes.set(this.shuffleBuffer, offset);
  }

  private improveByInversion(offset: number): boolean {
    const { route, children, invertedCityGenes } = this;
    const { cityCodes, cityIndex, distances, unitsPerKm } = this.map;
    const cityCount = route.length;
    const length = this.decodeRoute(children, offset);
    let start = 0;
    let end = 0;
    let bestGain = OPTIMUM_TOLERANCE * unitsPerKm;
    for (let i = 0; i < length - 2; i++) {
      const a = route[i];
      const b = route[i + 1];
      for (let j = i + 2; j < length; j++) {
        if (i === 0 && j === length - 1) {
          continue;
        }
        const c = route[j];
        const d = route[(j + 1) % length];
        const gain = distances[a * cityCount + b] + distances[c * cityCount + d]
          - distances[a * cityCount + c] - distances[b * cityCount + d];
        if (gain > bestGain) {
          bestGain = gain;
          start = i + 1;
          end = j;
        }
      }
    }
    if (start === end) {
      return false;
    }

    // Rename all occurrences so a repeat cannot become the first stop out of order.
    invertedCityGenes.fill(-1);
    for (let i = start; i <= end; i++) {
      invertedCityGenes[route[i]] = cityCodes[route[end - (i - start)]];
    }
    const limit = offset + this.chromosomeLength;
    for (let i = offset; i < limit; i++) {
      const city = cityIndex[children[i]];
      if (city >= 0 && invertedCityGenes[city] >= 0) {
        children[i] = invertedCityGenes[city];
      }
    }
    return true;
  }

  private traceBirth(child: number, birth: BirthBuffer): BirthTrace {
    // The swapped children buffer still holds the previous generation.
    const previous = this.children;
    const crossover = birth.crossover[child];
    const parentA = birth.parentA[child];
    const parentB = birth.parentB[child];
    const prefix = parentA * this.chromosomeLength;
    const suffix = parentB * this.chromosomeLength;
    const parent = (individual: number, offset: number): BirthParent => ({
      individual: individual + 1,
      genome: this.serializeGenome(previous, offset),
      stats: { ...this.evaluateGenome(previous, offset) },
    });

    const genome = new Uint16Array(this.chromosomeLength);
    genome.set(previous.subarray(prefix, prefix + crossover));
    genome.set(previous.subarray(suffix + crossover, suffix + this.chromosomeLength), crossover);
    const stage = (kind: BirthStage["kind"], genes: Uint16Array = genome, offset = 0): BirthStage => ({
      kind,
      genome: this.serializeGenome(genes, offset),
      stats: { ...this.evaluateGenome(genes, offset) },
    });
    const stages = [stage("crossover")];

    if (birth.mutationCount[child] > 0) {
      const mutations: NonNullable<BirthStage["mutations"]> = [];
      for (let i = 0; i < birth.mutationCount[child]; i++) {
        const edit = birth.mutations[child * 3 + i];
        const position = edit >>> 16;
        const gene = edit & 0xffff;
        mutations.push({ position, from: TRIPLETS[genome[position]], to: TRIPLETS[gene] });
        genome[position] = gene;
      }
      stages.push({ ...stage("mutation"), mutations });
    }

    const slot = child * 4;
    const shuffleOrder = birth.shuffle[slot + 3];
    if (shuffleOrder > 0) {
      const cuts = new Uint16Array([0, birth.shuffle[slot], birth.shuffle[slot + 1], birth.shuffle[slot + 2], this.chromosomeLength]);
      this.applyShuffle(genome, 0, cuts, shuffleOrder - 1);
      stages.push(stage("shuffle"));
    }

    if (birth.inversion[child]) {
      const inverted = stage("inversion", this.population, child * this.chromosomeLength);
      const gainKm = stages[stages.length - 1].stats.km - inverted.stats.km;
      stages.push({ ...inverted, gainKm });
    }

    return {
      generation: this.generation,
      individual: child + 1,
      crossover,
      parents: [parent(parentA, prefix), parent(parentB, suffix)],
      stages,
    };
  }

  private serializeGenome(genes: Uint16Array, offset: number): string {
    const triplets = [];
    for (let i = 0; i < this.chromosomeLength; i++) {
      triplets.push(TRIPLETS[genes[offset + i]]);
    }
    return triplets.join("-");
  }

  private serializePopulation(): string {
    const phenotypes = ["P", String(this.generation)];
    for (let offset = 0; offset < this.population.length; offset += this.chromosomeLength) {
      const stops = this.decodeRoute(this.population, offset);
      let phenotype = "";
      for (let i = 0; i < stops; i++) {
        phenotype += REPLAY_SYMBOLS[this.route[i]];
      }
      phenotypes.push(phenotype);
    }
    return phenotypes.join("\t");
  }
}
