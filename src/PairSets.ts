import { createHashKeys, HASH_LOW_BITS, HASH_LOW_MASK, mixBits } from './hash.ts';

/**
 * Larger sets repeat less often: hardly ever in English dictionaries, about a third of the time in the Polish one.
 * Remembering them too takes more memory, and does not make building any faster.
 */
export const MAX_PAIRS_PER_SET = 4;

const KEYS_PER_PAIR = 4;

const INITIAL_CAPACITY = 1 << 12;

/**
 * Finds the ref of the state built for a set of (state, end) pairs before. Not a part of the public API.
 *
 * Sets are compared in full, so a hash collision only costs time.
 */
export class PairSets {
  /** Open-addressing table of set numbers (0 = empty slot). */
  private table: Int32Array = new Int32Array(INITIAL_CAPACITY);

  // Sets, indexed by their number, which starts from 1. The pairs of a set end where those of the next one start.
  private hashes: Int32Array = new Int32Array(INITIAL_CAPACITY);
  private offsets: Int32Array = new Int32Array(INITIAL_CAPACITY);
  private refs: Int32Array = new Int32Array(INITIAL_CAPACITY);
  private setsCount = 0;

  private states: Int32Array = new Int32Array(INITIAL_CAPACITY);
  private ends: Int32Array = new Int32Array(INITIAL_CAPACITY);

  /** Random keys of the set hash, so that no word list can be crafted to make all its sets collide. */
  private readonly hashKeys = createHashKeys(KEYS_PER_PAIR * MAX_PAIRS_PER_SET);

  /**
   * Returns the number of the set at `low..high` of the given arrays, adding it
   * unless it is there already. Expects its pairs in ascending order of states.
   */
  public add(states: Int32Array, ends: Int32Array, low: number, high: number): number {
    const hash = this.hashPairs(states, ends, low, high);
    const mask = this.table.length - 1;
    let slot = hash & mask;

    for (;;) {
      const existing = this.table[slot];

      if (existing === 0) {
        break;
      }

      if (this.hashes[existing] === hash && this.equalsPairs(existing, states, ends, low, high)) {
        return existing;
      }

      slot = (slot + 1) & mask;
    }

    const set = this.append(hash, states, ends, low, high);
    this.table[slot] = set;

    if (this.setsCount * 10 > this.table.length * 7) {
      this.growTable();
    }

    return set;
  }

  /** Returns the ref set for the set with this number, 0 when there is none yet. */
  public getRef(set: number): number {
    return this.refs[set];
  }

  public setRef(set: number, ref: number): void {
    this.refs[set] = ref;
  }

  private hashPairs(states: Int32Array, ends: Int32Array, low: number, high: number): number {
    const { hashKeys } = this;
    let hash = 0;
    let key = 0;

    for (let index = low; index < high; ++index) {
      const state = states[index];
      const end = ends[index];
      hash =
        (hash +
          Math.imul(state & HASH_LOW_MASK, hashKeys[key]) +
          Math.imul(state >>> HASH_LOW_BITS, hashKeys[key + 1]) +
          Math.imul(end & HASH_LOW_MASK, hashKeys[key + 2]) +
          Math.imul(end >>> HASH_LOW_BITS, hashKeys[key + 3])) |
        0;
      key += KEYS_PER_PAIR;
    }

    return mixBits(hash);
  }

  private equalsPairs(set: number, states: Int32Array, ends: Int32Array, low: number, high: number): boolean {
    const offset = this.offsets[set];
    const count = high - low;

    if (this.offsets[set + 1] - offset !== count) {
      return false;
    }

    let index = 0;

    while (
      index < count &&
      this.states[offset + index] === states[low + index] &&
      this.ends[offset + index] === ends[low + index]
    ) {
      ++index;
    }

    return index === count;
  }

  private append(hash: number, states: Int32Array, ends: Int32Array, low: number, high: number): number {
    ++this.setsCount;
    const set = this.setsCount;

    // The offset after the last set is there too.
    if (set + 1 >= this.offsets.length) {
      this.hashes = double(this.hashes);
      this.offsets = double(this.offsets);
      this.refs = double(this.refs);
    }

    const offset = this.offsets[set];
    const count = high - low;

    if (offset + count > this.states.length) {
      this.states = double(this.states);
      this.ends = double(this.ends);
    }

    for (let index = 0; index < count; ++index) {
      this.states[offset + index] = states[low + index];
      this.ends[offset + index] = ends[low + index];
    }

    this.hashes[set] = hash;
    this.offsets[set + 1] = offset + count;
    return set;
  }

  private growTable(): void {
    const table = new Int32Array(this.table.length * 2);
    const mask = table.length - 1;

    for (let set = 1; set <= this.setsCount; ++set) {
      let slot = this.hashes[set] & mask;

      while (table[slot] !== 0) {
        slot = (slot + 1) & mask;
      }

      table[slot] = set;
    }

    this.table = table;
  }
}

function double(array: Int32Array): Int32Array {
  const doubled = new Int32Array(array.length * 2);
  doubled.set(array);
  return doubled;
}
