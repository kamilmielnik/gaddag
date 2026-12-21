/** Letters packed into one sort key, 6 bits each — as many as a non-negative Int32 holds. */
const LETTERS_PER_KEY = 5;

const LETTER_BITS = 6;

const KEY_BITS = LETTERS_PER_KEY * LETTER_BITS;

const LAST_LETTER_MASK = (1 << LETTER_BITS) - 1;

const INSERTION_SORT_THRESHOLD = 24;

/** Ranges at least this long sort by wide digits: fewer passes, at the cost of more buckets to go through. */
const WIDE_DIGIT_THRESHOLD = 4096;

/** Both digit widths divide KEY_BITS. */
const WIDE_DIGIT_BITS = 10;

const NARROW_DIGIT_BITS = 6;

/** Slices of a byte array holding letter indices 1..63, each read from its start in the direction of `step`. */
export interface Slices {
  bytes: Uint8Array;
  lengths: Uint8Array;
  /** Position of the first letter of each slice. */
  starts: Int32Array;
  /** 1 reads the slices forwards, -1 backwards. */
  step: 1 | -1;
}

/**
 * Returns the indices of the slices in lexicographic order, a slice before its
 * extensions. Equal slices end up next to each other in no particular order.
 *
 * A radix sort that goes 5 letters at a time: each round copies the next letters
 * of every slice into a key and sorts by the keys alone, because the bytes
 * themselves are scattered all over the memory. Slices with equal keys then go
 * through another round, so the recursion is as deep as the longest slice has
 * keys.
 */
export function sortSlices(slices: Slices): Int32Array {
  return new SliceSorter(slices).sort();
}

class SliceSorter {
  private readonly bytes: Uint8Array;
  private readonly lengths: Uint8Array;
  private readonly starts: Int32Array;
  private readonly step: number;

  private readonly indices: Int32Array;
  private readonly keys: Int32Array;

  // Buffers the radix passes scatter into.
  private readonly spareIndices: Int32Array;
  private readonly spareKeys: Int32Array;

  private readonly narrowCounts = new Int32Array(1 << NARROW_DIGIT_BITS);
  private readonly wideCounts = new Int32Array(1 << WIDE_DIGIT_BITS);

  constructor({ bytes, lengths, starts, step }: Slices) {
    this.bytes = bytes;
    this.lengths = lengths;
    this.starts = starts;
    this.step = step;
    this.indices = new Int32Array(starts.length);
    this.keys = new Int32Array(starts.length);
    this.spareIndices = new Int32Array(starts.length);
    this.spareKeys = new Int32Array(starts.length);
  }

  public sort(): Int32Array {
    const { indices } = this;

    for (let index = 0; index < indices.length; ++index) {
      indices[index] = index;
    }

    this.sortRange(0, indices.length, 0);
    return indices;
  }

  /** Sorts the slices in `low..high`, which share their first `depth` letters. */
  private sortRange(low: number, high: number, depth: number): void {
    const { keys } = this;
    this.fillKeys(low, high, depth);

    if (high - low <= INSERTION_SORT_THRESHOLD) {
      this.sortByInsertion(low, high);
    } else {
      this.sortByRadix(low, high);
    }

    for (let groupStart = low; groupStart < high;) {
      const key = keys[groupStart];
      let groupEnd = groupStart + 1;

      while (groupEnd < high && keys[groupEnd] === key) {
        ++groupEnd;
      }

      // A key without a last letter reached the end of its slice, so the whole group is equal.
      if (groupEnd - groupStart > 1 && (key & LAST_LETTER_MASK) !== 0) {
        // Overwrites the keys of this group only, and the loop is done with them.
        this.sortRange(groupStart, groupEnd, depth + LETTERS_PER_KEY);
      }

      groupStart = groupEnd;
    }
  }

  /** Packs the letters of each slice from `depth` on into its key, first letter highest, 0 past the end. */
  private fillKeys(low: number, high: number, depth: number): void {
    const { bytes, indices, keys, lengths, starts, step } = this;

    for (let index = low; index < high; ++index) {
      const slice = indices[index];
      const start = starts[slice] + step * depth;
      const remaining = lengths[slice] - depth;
      let key = 0;

      for (let position = 0; position < LETTERS_PER_KEY; ++position) {
        key = (key << LETTER_BITS) | (position < remaining ? bytes[start + step * position] : 0);
      }

      keys[index] = key;
    }
  }

  private sortByInsertion(low: number, high: number): void {
    const { indices, keys } = this;

    for (let index = low + 1; index < high; ++index) {
      const key = keys[index];
      const slice = indices[index];
      let position = index - 1;

      while (position >= low && keys[position] > key) {
        keys[position + 1] = keys[position];
        indices[position + 1] = indices[position];
        --position;
      }

      keys[position + 1] = key;
      indices[position + 1] = slice;
    }
  }

  /** Least-significant-digit radix sort by the keys. */
  private sortByRadix(low: number, high: number): void {
    const isWide = high - low >= WIDE_DIGIT_THRESHOLD;
    const digitBits = isWide ? WIDE_DIGIT_BITS : NARROW_DIGIT_BITS;
    const counts = isWide ? this.wideCounts : this.narrowCounts;
    const digitMask = counts.length - 1;
    let { indices, keys, spareIndices, spareKeys } = this;

    for (let shift = 0; shift < KEY_BITS; shift += digitBits) {
      counts.fill(0);

      for (let index = low; index < high; ++index) {
        ++counts[(keys[index] >>> shift) & digitMask];
      }

      // Nothing to reorder when the whole range shares the digit.
      if (counts[(keys[low] >>> shift) & digitMask] === high - low) {
        continue;
      }

      let next = low;

      for (let digit = 0; digit < counts.length; ++digit) {
        const count = counts[digit];
        counts[digit] = next;
        next += count;
      }

      for (let index = low; index < high; ++index) {
        const key = keys[index];
        const digit = (key >>> shift) & digitMask;
        const target = counts[digit];
        ++counts[digit];
        spareKeys[target] = key;
        spareIndices[target] = indices[index];
      }

      [indices, spareIndices] = [spareIndices, indices];
      [keys, spareKeys] = [spareKeys, keys];
    }

    if (indices !== this.indices) {
      for (let index = low; index < high; ++index) {
        this.indices[index] = indices[index];
        this.keys[index] = keys[index];
      }
    }
  }
}
