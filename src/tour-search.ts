export interface TourSearchStats {
  evaluated: number;
  unique: number;
  estimated: boolean;
}

const exactLimit = 100_000;
const registerBits = 14;
const registerCount = 1 << registerBits;
const estimateWeight = 0.7213 / (1 + 1.079 / registerCount);

// Every complete tour contains city zero. Start there and take the direction
// with the smaller neighboring city first, since distances are symmetric.
function cycleKey(route: Uint8Array): string {
  const size = route.length;
  const origin = route.indexOf(0);
  const clockwise = (origin + 1) % size;
  const counterclockwise = (origin + size - 1) % size;
  const direction = route[clockwise] < route[counterclockwise] ? 1 : -1;
  let key = "";
  for (let stop = 1, index = origin; stop < size; stop++) {
    index = (index + direction + size) % size;
    key += String.fromCharCode(65 + route[index]);
  }
  return key;
}

export class TourSearch {
  private exact: Set<string> | undefined = new Set();
  private readonly registers = new Uint8Array(registerCount);
  private evaluated = 0;
  private estimate = 0;
  private changed = false;

  add(route: Uint8Array): void {
    this.evaluated++;
    const key = cycleKey(route);
    if (this.exact) {
      this.exact.add(key);
      if (this.exact.size <= exactLimit) return;
      // Keep large runs bounded. Feed the exact history into HyperLogLog once.
      const history = this.exact;
      this.estimate = history.size;
      this.exact = undefined;
      for (const previous of history) this.recordHash(previous);
    } else {
      this.recordHash(key);
    }
  }

  snapshot(): TourSearchStats {
    if (this.changed) {
      let harmonicSum = 0;
      for (const rank of this.registers) harmonicSum += 2 ** -rank;
      // The sketch starts well above HyperLogLog's small-range threshold.
      const rawEstimate = Math.round(estimateWeight * registerCount ** 2 / harmonicSum);
      this.estimate = Math.max(this.estimate, rawEstimate);
      this.changed = false;
    }
    return {
      evaluated: this.evaluated,
      unique: this.exact?.size ?? Math.min(this.evaluated, this.estimate),
      estimated: !this.exact,
    };
  }

  private recordHash(key: string): void {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    // Mix all bits before splitting the hash into a register and rank.
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    hash ^= hash >>> 16;
    const bucket = hash >>> (32 - registerBits);
    const rank = Math.clz32((hash << registerBits) | (1 << (registerBits - 1))) + 1;
    if (rank <= this.registers[bucket]) return;
    this.registers[bucket] = rank;
    this.changed = true;
  }
}
