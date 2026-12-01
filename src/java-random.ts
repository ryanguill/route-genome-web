const LIMB = 0x1000000;
const MASK = LIMB - 1;
const MULTIPLIER_LOW = 0xece66d;
const MULTIPLIER_HIGH = 0x5de;
const floatBits = new DataView(new ArrayBuffer(8));

/** Return the next smaller representable positive double. */
export function nextDown(value: number): number {
  floatBits.setFloat64(0, value);
  const low = floatBits.getUint32(4);
  if (low === 0) {
    floatBits.setUint32(0, floatBits.getUint32(0) - 1);
  }
  floatBits.setUint32(4, low - 1);
  return floatBits.getFloat64(0);
}

/** The same 48-bit generator and bounded draws as java.util.Random. */
export class JavaRandom {
  private low: number;
  private high: number;

  constructor(seed: bigint) {
    const state = BigInt.asUintN(48, seed ^ 0x5deece66dn);
    this.low = Number(state & BigInt(MASK));
    this.high = Number(state >> 24n);
  }

  private next(bits: number): number {
    // A 24-bit product fits exactly in a JavaScript number. The high
    // cross-products matter only modulo 2^24, so imul can discard their carry.
    const product = this.low * MULTIPLIER_LOW + 11;
    this.high = (Math.floor(product / LIMB) + Math.imul(this.low, MULTIPLIER_HIGH)
      + Math.imul(this.high, MULTIPLIER_LOW)) & MASK;
    this.low = product & MASK;
    return (this.high << 8 | this.low >>> 16) >>> (32 - bits);
  }

  int(bound: number): number {
    let draw = this.next(31);
    const mask = bound - 1;
    if ((bound & mask) === 0) {
      return Math.floor(bound * draw / 0x80000000);
    }
    let result = draw % bound;
    while ((draw - result + mask | 0) < 0) {
      draw = this.next(31);
      result = draw % bound;
    }
    return result;
  }

  range(origin: number, bound: number): number {
    const span = bound - origin;
    const mask = span - 1;
    const draw = this.next(32);
    // The two-argument overload uses low bits for a power-of-two span.
    if ((span & mask) === 0) {
      return origin + (draw & mask);
    }
    let unsigned = draw >>> 1;
    let result = unsigned % span;
    while ((unsigned - result + mask | 0) < 0) {
      unsigned = this.next(31);
      result = unsigned % span;
    }
    return origin + result;
  }

  boolean(): boolean {
    return this.next(1) === 1;
  }

  double(bound: number): number {
    const value = (this.next(26) * 0x8000000 + this.next(27)) / 0x20000000000000 * bound;
    return value < bound ? value : nextDown(bound);
  }
}
