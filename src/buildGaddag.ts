import {
  LAST_ARC_FLAG,
  MAX_ARCS_PER_STATE,
  MAX_CHAR_CODE,
  MAX_LETTERS,
  MAX_SEQUENCE_LENGTH,
  MAX_WORD_LENGTH,
  MAX_WORDS,
  SEPARATOR,
} from './constants.ts';
import { type EncodedWords, type GaddagArcs, type WordListScan } from './types.ts';

/**
 * Collects the alphabet of a word list (ordered by UTF-16 code unit) and counts
 * the kept words and letters. Enforces {@link MAX_LETTERS} and {@link MAX_WORDS},
 * guarding every pipeline built on the scan.
 */
export function scanWords(words: readonly string[]): WordListScan {
  /**
   * One flag per code unit — far cheaper than a Set at dictionary scale, and
   * scanning the flags in order yields the sorted alphabet for free.
   */
  const seen = new Uint8Array(MAX_CHAR_CODE + 1);
  let lettersCount = 0;
  let itemsCount = 0;
  let wordsCount = 0;

  for (const word of words) {
    if (typeof word !== 'string') {
      throw new TypeError('Gaddag supports string words only');
    }

    if (!isKeptWord(word)) {
      continue;
    }

    itemsCount += word.length;
    ++wordsCount;

    for (let index = 0; index < word.length; ++index) {
      const charCode = word.charCodeAt(index);

      if (seen[charCode] === 0) {
        seen[charCode] = 1;
        ++lettersCount;
      }
    }
  }

  if (lettersCount > MAX_LETTERS) {
    throw new RangeError(`Gaddag supports up to ${MAX_LETTERS} distinct UTF-16 code units, got ${lettersCount}`);
  }

  if (wordsCount > MAX_WORDS) {
    throw new RangeError(`Gaddag supports up to ${MAX_WORDS} words, got ${wordsCount}`);
  }

  const charCodes = new Int32Array(lettersCount);

  for (let charCode = 0, letter = 0; letter < lettersCount; ++charCode) {
    if (seen[charCode] === 1) {
      charCodes[letter] = charCode;
      ++letter;
    }
  }

  return { charCodes, itemsCount, letterByCharCode: mapCharCodesToLetters(charCodes), wordsCount };
}

/** Builds the code unit → letter index table of an alphabet, sized to its largest code unit. */
export function mapCharCodesToLetters(charCodes: Int32Array): Uint8Array {
  let maxCharCode = -1;

  for (let index = 0; index < charCodes.length; ++index) {
    if (charCodes[index] > maxCharCode) {
      maxCharCode = charCodes[index];
    }
  }

  const letterByCharCode = new Uint8Array(maxCharCode + 1);

  for (let index = 0; index < charCodes.length; ++index) {
    letterByCharCode[charCodes[index]] = index + 1;
  }

  return letterByCharCode;
}

/**
 * Flattens a word list into letter indices. Expects the same `words` the scan
 * came from — {@link scanWords} is what validates the entries — and throws when
 * they differ in letters or in size.
 */
export function encodeWords(words: readonly string[], scan: WordListScan): EncodedWords {
  const { itemsCount, letterByCharCode, wordsCount } = scan;
  const wordBytes = new Uint8Array(itemsCount);
  const wordOffsets = new Int32Array(wordsCount + 1);
  let offset = 0;
  let wordIndex = 0;

  for (const word of words) {
    if (!isKeptWord(word)) {
      continue;
    }

    wordOffsets[wordIndex] = offset;

    for (let index = 0; index < word.length; ++index) {
      const charCode = word.charCodeAt(index);
      const letter = charCode < letterByCharCode.length ? letterByCharCode[charCode] : 0;

      if (letter === 0) {
        throw new Error('encodeWords received a word with a letter outside the scanned alphabet');
      }

      wordBytes[offset] = letter;
      ++offset;
    }

    ++wordIndex;
  }

  if (offset !== itemsCount || wordIndex !== wordsCount) {
    throw new Error('encodeWords received words that differ in size from the scanned word list');
  }

  wordOffsets[wordsCount] = offset;
  return { wordBytes, wordOffsets };
}

/** Empty words carry no sequence; overlong ones cannot be addressed by a 6-bit split position. */
function isKeptWord(word: string): boolean {
  return word.length > 0 && word.length <= MAX_WORD_LENGTH;
}

/**
 * Enumerates every `(word, split)` pair as a packed integer — one per GADDAG
 * sequence. Throws when `wordOffsets` could not have come from
 * {@link encodeWords}: a word index or split position too large for its bits
 * would silently alias another item. Also throws a `RangeError` on Bun past 2^30
 * letters, because it allocates no typed array past 4 GiB.
 */
export function generateItems(wordOffsets: Int32Array): Int32Array {
  const wordsCount = wordOffsets.length - 1;
  assertWordOffsets(wordOffsets);
  const items = new Int32Array(wordOffsets[wordsCount]);
  let itemIndex = 0;

  for (let wordIndex = 0; wordIndex < wordsCount; ++wordIndex) {
    const length = wordOffsets[wordIndex + 1] - wordOffsets[wordIndex];

    for (let split = 1; split <= length; ++split) {
      items[itemIndex] = (wordIndex << 6) | split;
      ++itemIndex;
    }
  }

  return items;
}

/** Offsets must start at 0 and ascend by at most a word's maximum length, within the word index's bits. */
function assertWordOffsets(wordOffsets: Int32Array): void {
  const wordsCount = wordOffsets.length - 1;

  if (wordsCount > MAX_WORDS) {
    throw new RangeError(`Gaddag supports up to ${MAX_WORDS} words, got ${wordsCount}`);
  }

  if (wordsCount >= 0 && wordOffsets[0] !== 0) {
    throw new Error('Gaddag word offsets do not start at 0');
  }

  for (let wordIndex = 0; wordIndex < wordsCount; ++wordIndex) {
    const length = wordOffsets[wordIndex + 1] - wordOffsets[wordIndex];

    if (length < 0 || length > MAX_WORD_LENGTH) {
      throw new RangeError(
        `Gaddag word offsets hold word ${wordIndex} of length ${length}, outside 0..${MAX_WORD_LENGTH}`,
      );
    }
  }
}

/** Radix character of a sequence's end — it sorts before every letter, so a sequence precedes its extensions. */
const END_OF_SEQUENCE = 0;

/** Radix characters: the end of a sequence, then every letter index (the separator included) shifted up by one. */
const RADIX = MAX_LETTERS + 2;

const INSERTION_SORT_THRESHOLD = 24;

/**
 * Ranges the sort stack holds before it first grows. Small, so that the tests
 * exercise the growth: a dictionary-sized sort holds a few dozen ranges at once.
 */
const INITIAL_STACK_RANGES = 16;

/**
 * Orders the sequences with an in-place MSD radix sort. Expects the `items`
 * {@link generateItems} made from the same `wordOffsets`. Throws when
 * `wordOffsets` could not have come from {@link encodeWords}, and a `RangeError`
 * when an item points outside the words of `wordOffsets`, or when `wordBytes`
 * ends before the last word does or holds anything but letter indices
 * 1..{@link MAX_LETTERS} — a larger one has no radix bucket, and the scatter
 * would never finish.
 */
export function sortItems(items: Int32Array, wordBytes: Uint8Array, wordOffsets: Int32Array): void {
  assertWordOffsets(wordOffsets);
  assertWordBytes(wordBytes, wordOffsets);
  assertItems(items, wordOffsets);
  /**
   * Radix character of each item in the range being scattered, so the in-place
   * scatter does not recompute it as items move — 1 byte per item, in place of
   * the 4 bytes per item an auxiliary scatter buffer would cost.
   */
  const buckets = new Uint8Array(items.length);
  const counts = new Int32Array(RADIX);
  const starts = new Int32Array(RADIX);
  const nexts = new Int32Array(RADIX);
  // Manual stack of (low, high, depth) ranges to avoid recursion.
  let stack = new Int32Array(3 * INITIAL_STACK_RANGES);
  let stackTop = 0;

  function push(low: number, high: number, depth: number): void {
    if (stackTop + 3 > stack.length) {
      const grown = new Int32Array(stack.length * 2);
      grown.set(stack);
      stack = grown;
    }

    stack[stackTop] = low;
    stack[stackTop + 1] = high;
    stack[stackTop + 2] = depth;
    stackTop += 3;
  }

  push(0, items.length, 0);

  while (stackTop > 0) {
    stackTop -= 3;
    const low = stack[stackTop];
    const high = stack[stackTop + 1];
    let depth = stack[stackTop + 2];

    if (high - low < 2) {
      continue;
    }

    /**
     * Bucketing costs a fixed pass over all 65 buckets, which dwarfs the work
     * for the many tiny ranges a radix sort produces near the leaves.
     */
    if (high - low <= INSERTION_SORT_THRESHOLD) {
      sortRangeByInsertion(items, low, high, depth, wordBytes, wordOffsets);
      continue;
    }

    for (;;) {
      counts.fill(0);

      for (let index = low; index < high; ++index) {
        const bucket = charAt(items[index], depth, wordBytes, wordOffsets);
        buckets[index] = bucket;
        ++counts[bucket];
      }

      // Skip scatter when the whole range shares the character at this depth.
      let singleBucket = -1;

      for (let bucket = 0; bucket < RADIX; ++bucket) {
        if (counts[bucket] === high - low) {
          singleBucket = bucket;
          break;
        }

        if (counts[bucket] > 0) {
          break;
        }
      }

      if (singleBucket > END_OF_SEQUENCE) {
        ++depth;
        continue;
      }

      if (singleBucket === END_OF_SEQUENCE) {
        break;
      }

      let position = low;

      for (let bucket = 0; bucket < RADIX; ++bucket) {
        starts[bucket] = position;
        nexts[bucket] = position;
        position += counts[bucket];
      }

      let lastBucket = RADIX - 1;

      while (counts[lastBucket] === 0) {
        --lastBucket;
      }

      /**
       * In-place scatter (American flag sort) — swaps each item into its bucket,
       * chasing the displaced item. Chains only ever displace items still at
       * their count-pass positions, so the cached radix characters stay valid,
       * and once every earlier bucket is settled the last one already is.
       */
      for (let bucket = 0; bucket < lastBucket; ++bucket) {
        const end = starts[bucket] + counts[bucket];

        while (nexts[bucket] < end) {
          let item = items[nexts[bucket]];
          let itemBucket = buckets[nexts[bucket]];

          while (itemBucket !== bucket) {
            const target = nexts[itemBucket];
            const displaced = items[target];
            const displacedBucket = buckets[target];
            items[target] = item;
            ++nexts[itemBucket];
            item = displaced;
            itemBucket = displacedBucket;
          }

          items[nexts[bucket]] = item;
          ++nexts[bucket];
        }
      }

      for (let bucket = END_OF_SEQUENCE + 1; bucket < RADIX; ++bucket) {
        if (counts[bucket] > 1) {
          push(starts[bucket], starts[bucket] + counts[bucket], depth + 1);
        }
      }

      break;
    }
  }
}

/**
 * Word bytes must reach the end of the last word, and are letter indices
 * 1..MAX_LETTERS, the only values {@link encodeWords} writes — 0 is the separator.
 */
function assertWordBytes(wordBytes: Uint8Array, wordOffsets: Int32Array): void {
  const lettersCount = wordOffsets[wordOffsets.length - 1];

  if (wordBytes.length < lettersCount) {
    throw new RangeError(`Gaddag word offsets span ${lettersCount} word bytes, got ${wordBytes.length}`);
  }

  for (let index = 0; index < wordBytes.length; ++index) {
    const letter = wordBytes[index];

    if (letter < 1 || letter > MAX_LETTERS) {
      throw new RangeError(`Gaddag word bytes hold letter indices 1..${MAX_LETTERS}, got ${letter} at ${index}`);
    }
  }
}

/**
 * Every item must address a word of `wordOffsets` and a split within that word.
 * Any other reads outside the word, which `sortItems` would answer by losing
 * items and `insertItems` by building a wrong automaton.
 */
function assertItems(items: Int32Array, wordOffsets: Int32Array): void {
  const wordsCount = Math.max(wordOffsets.length - 1, 0);

  for (let index = 0; index < items.length; ++index) {
    const item = items[index];
    const wordIndex = item >>> 6;
    const split = item & 63;

    if (wordIndex >= wordsCount) {
      throw new RangeError(`Gaddag item ${index} points at word ${wordIndex} of ${wordsCount}`);
    }

    const length = wordOffsets[wordIndex + 1] - wordOffsets[wordIndex];

    if (split < 1 || split > length) {
      throw new RangeError(`Gaddag item ${index} splits word ${wordIndex} of length ${length} at ${split}`);
    }
  }
}

/** Orders a small range by comparing sequences directly, from `depth` onwards. */
function sortRangeByInsertion(
  items: Int32Array,
  low: number,
  high: number,
  depth: number,
  wordBytes: Uint8Array,
  wordOffsets: Int32Array,
): void {
  for (let index = low + 1; index < high; ++index) {
    const item = items[index];
    let position = index - 1;

    while (position >= low && compareItems(items[position], item, depth, wordBytes, wordOffsets) > 0) {
      items[position + 1] = items[position];
      --position;
    }

    items[position + 1] = item;
  }
}

/** Compares two sequences character by character, starting at `depth`. */
function compareItems(
  left: number,
  right: number,
  depth: number,
  wordBytes: Uint8Array,
  wordOffsets: Int32Array,
): number {
  for (let position = depth; ; ++position) {
    const leftCharacter = charAt(left, position, wordBytes, wordOffsets);
    const rightCharacter = charAt(right, position, wordBytes, wordOffsets);

    if (leftCharacter !== rightCharacter) {
      return leftCharacter - rightCharacter;
    }

    if (leftCharacter === END_OF_SEQUENCE) {
      return 0;
    }
  }
}

/** Radix character of sequence `item` at position `depth`. */
function charAt(item: number, depth: number, wordBytes: Uint8Array, wordOffsets: Int32Array): number {
  const wordIndex = item >>> 6;
  const split = item & 63;
  const offset = wordOffsets[wordIndex];

  if (depth < split) {
    return wordBytes[offset + split - 1 - depth] + 1;
  }

  if (depth === split) {
    return split < wordOffsets[wordIndex + 1] - offset ? SEPARATOR + 1 : END_OF_SEQUENCE;
  }

  return depth <= wordOffsets[wordIndex + 1] - offset ? wordBytes[offset + depth - 1] + 1 : END_OF_SEQUENCE;
}

/** States along an insertion path sit at depths 0 (root) through MAX_SEQUENCE_LENGTH (deepest leaf). */
const PATH_DEPTH_COUNT = MAX_SEQUENCE_LENGTH + 1;

/**
 * Feeds the ordered sequences to an incremental minimal-automaton builder
 * (Daciuk et al., 2000) and returns the resulting arcs. Throws when the items
 * arrive unsorted — {@link sortItems} is what orders them — or `wordOffsets`
 * could not have come from {@link encodeWords}, and a `RangeError` when an item
 * points outside the words of `wordOffsets`, or when `wordBytes` ends before the
 * last word does or holds anything but letter indices 1..{@link MAX_LETTERS}: a
 * larger one would spill into a label's flag bits, and 0 is the separator.
 * Also throws a `RangeError` past 2^30 arcs, the unused sentinel included. On
 * Bun, about 750 million distinct states are a limit too.
 * Expects the `items` {@link generateItems} made from the same `wordOffsets`.
 */
export function insertItems(items: Int32Array, wordBytes: Uint8Array, wordOffsets: Int32Array): GaddagArcs {
  assertWordOffsets(wordOffsets);
  assertWordBytes(wordBytes, wordOffsets);
  assertItems(items, wordOffsets);
  const builder = new Builder();
  /**
   * Two buffers alternate: the builder keeps the last sequence for its common-prefix
   * comparison, so the next sequence must be built elsewhere.
   */
  let sequence = new Uint8Array(MAX_SEQUENCE_LENGTH);
  let spare = new Uint8Array(MAX_SEQUENCE_LENGTH);

  for (let index = 0; index < items.length; ++index) {
    const item = items[index];
    const wordIndex = item >>> 6;
    const split = item & 63;
    const offset = wordOffsets[wordIndex];
    const length = wordOffsets[wordIndex + 1] - offset;
    let sequenceLength = 0;

    for (let position = split - 1; position >= 0; --position) {
      sequence[sequenceLength] = wordBytes[offset + position];
      ++sequenceLength;
    }

    if (split < length) {
      sequence[sequenceLength] = SEPARATOR;
      ++sequenceLength;

      for (let position = split; position < length; ++position) {
        sequence[sequenceLength] = wordBytes[offset + position];
        ++sequenceLength;
      }
    }

    builder.insert(sequence, sequenceLength);
    const swap = sequence;
    sequence = spare;
    spare = swap;
  }

  return builder.finish();
}

const INITIAL_CAPACITY = 1 << 16;

/** Refs pack an arc index into 30 bits (`(index << 1) | final` must stay within Int32). */
const MAX_ARCS = 1 << 30;

/** Low bits of a target ref hashed under one key; the rest shares another key with the letter. */
const HASH_LOW_BITS = 19;

const HASH_LOW_MASK = (1 << HASH_LOW_BITS) - 1;

/**
 * Incremental minimal-automaton builder. Not a part of the public API — {@link insertItems} is.
 *
 * It keeps one path of temporary states, from the root at depth 0 down. Sorted
 * sequences go in either whole, through {@link insert}, or arc by arc, through
 * {@link extend}, {@link accept}, {@link link} and {@link freeze} — then it is the
 * caller who keeps track of the path and freezes it before {@link finish}.
 */
export class Builder {
  // Frozen arcs (1-indexed; index 0 is a sentinel).
  private labels: Uint8Array;
  private targets: Int32Array;
  private arcTop: number;

  /**
   * Open-addressing registry of frozen states, storing first-arc indices (0 = empty slot).
   * Each entry's hash is kept alongside, so growing rehashes without re-reading arcs.
   */
  private table: Int32Array;
  private tableHashes: Int32Array;
  private tableCount: number;

  /** Random keys of the state hash, two per arc of a state — see {@link hashPath}. */
  private readonly hashKeys: Int32Array;

  // Temporary (not yet minimized) states along the current insertion path.
  private readonly pathLetters: Uint8Array;
  private readonly pathTargets: Int32Array;
  private readonly pathCounts: Int32Array;
  private readonly pathFinal: Uint8Array;

  // The last inserted sequence — a borrowed reference, not a copy.
  private previous: Uint8Array;
  private previousLength: number;

  /** Arc limit — always {@link MAX_ARCS} outside tests, which cannot build 2^30 arcs. */
  private readonly maxArcs: number;

  constructor(maxArcs = MAX_ARCS) {
    this.labels = new Uint8Array(INITIAL_CAPACITY);
    this.targets = new Int32Array(INITIAL_CAPACITY);
    this.arcTop = 1;
    this.table = new Int32Array(INITIAL_CAPACITY);
    this.tableHashes = new Int32Array(INITIAL_CAPACITY);
    this.tableCount = 0;
    this.hashKeys = createHashKeys();
    this.pathLetters = new Uint8Array(PATH_DEPTH_COUNT * MAX_ARCS_PER_STATE);
    this.pathTargets = new Int32Array(PATH_DEPTH_COUNT * MAX_ARCS_PER_STATE);
    this.pathCounts = new Int32Array(PATH_DEPTH_COUNT);
    this.pathFinal = new Uint8Array(PATH_DEPTH_COUNT);
    this.previous = new Uint8Array(0);
    this.previousLength = 0;
    this.maxArcs = maxArcs;
  }

  /** Inserts a sequence, keeping a reference to it until the next call — the caller must not modify it in between. */
  public insert(sequence: Uint8Array, length: number): void {
    const { previous } = this;
    let commonPrefixLength = 0;
    const maxCommon = Math.min(length, this.previousLength);

    while (commonPrefixLength < maxCommon && sequence[commonPrefixLength] === previous[commonPrefixLength]) {
      ++commonPrefixLength;
    }

    /**
     * A sequence sorting below the previous one — or being its strict prefix —
     * would have to reopen already-frozen states and silently corrupt them.
     */
    const outOfOrder =
      commonPrefixLength < maxCommon
        ? sequence[commonPrefixLength] < previous[commonPrefixLength]
        : length < this.previousLength;

    if (outOfOrder) {
      throw new Error('Gaddag sequences must be inserted in sorted order');
    }

    for (let depth = this.previousLength; depth > commonPrefixLength; --depth) {
      this.freeze(depth);
    }

    for (let depth = commonPrefixLength; depth < length; ++depth) {
      this.extend(depth, sequence[depth]);
    }

    this.accept(length);
    this.previous = sequence;
    this.previousLength = length;
  }

  public finish(): GaddagArcs {
    for (let depth = this.previousLength; depth > 0; --depth) {
      this.freeze(depth);
    }

    const rootRef = this.registerState(0);
    const arcLabels = this.labels.slice(0, this.arcTop);
    const arcTargets = this.targets.slice(0, this.arcTop);
    return { arcLabels, arcTargets, rootRef };
  }

  /** Empties the root, whose arcs so far are dropped. The states frozen below it stay available for {@link link}. */
  public restart(): void {
    this.pathCounts[0] = 0;
  }

  /** Adds an arc to the state at `depth`, leading to an empty state at `depth + 1`. */
  public extend(depth: number, letter: number): void {
    this.link(depth, letter, 0);
    this.pathCounts[depth + 1] = 0;
    this.pathFinal[depth + 1] = 0;
  }

  /** Marks the state at `depth` as a word end. */
  public accept(depth: number): void {
    this.pathFinal[depth] = 1;
  }

  /** Adds an arc from the state at `depth` to a frozen state. The arcs of a state must come in ascending order. */
  public link(depth: number, letter: number, ref: number): void {
    const { pathCounts } = this;
    const arc = depth * MAX_ARCS_PER_STATE + pathCounts[depth];
    this.pathLetters[arc] = letter;
    this.pathTargets[arc] = ref;
    ++pathCounts[depth];
  }

  /** Minimizes the state at `depth`, patches its parent's dangling arc, and returns the ref. */
  public freeze(depth: number): number {
    const ref = this.registerState(depth);
    const parentBase = (depth - 1) * MAX_ARCS_PER_STATE;
    this.pathTargets[parentBase + this.pathCounts[depth - 1] - 1] = ref;
    return ref;
  }

  /** Returns the ref of a frozen state equivalent to the temporary state at `depth`. */
  private registerState(depth: number): number {
    const count = this.pathCounts[depth];
    const final = this.pathFinal[depth];

    if (count === 0) {
      return final;
    }

    const base = depth * MAX_ARCS_PER_STATE;
    const hash = this.hashPath(base, count);
    const mask = this.table.length - 1;
    let slot = hash & mask;

    for (;;) {
      const existing = this.table[slot];

      if (existing === 0) {
        break;
      }

      // Comparing the hashes first saves a random read of the arcs on most collisions.
      if (this.tableHashes[slot] === hash && this.equalsPath(existing, base, count)) {
        return (existing << 1) | final;
      }

      slot = (slot + 1) & mask;
    }

    const firstArc = this.appendArcs(base, count);
    this.table[slot] = firstArc;
    this.tableHashes[slot] = hash;
    ++this.tableCount;

    if (this.tableCount * 10 > this.table.length * 7) {
      this.growTable();
    }

    return (firstArc << 1) | final;
  }

  /**
   * Multiplies each arc by keys random to this builder, so that a word list
   * crafted without knowing them cannot make all its states collide and the
   * build take quadratic time. The keys never reach the output: arcs are laid
   * out in insertion order.
   *
   * An arc's 37 bits are split evenly between two keys, because a difference in
   * the high bits of a factor survives only in the high bits of a product. At
   * worst, two states that differ only in the top bit of a 19-bit half collide
   * with a chance of 1 in 2^14.
   */
  private hashPath(base: number, count: number): number {
    const { hashKeys, pathLetters, pathTargets } = this;
    let hash = 0;

    for (let index = 0; index < count; ++index) {
      const target = pathTargets[base + index];
      const low = target & HASH_LOW_MASK;
      const high = (target >>> HASH_LOW_BITS) | (pathLetters[base + index] << (31 - HASH_LOW_BITS));
      hash = (hash + Math.imul(low, hashKeys[2 * index]) + Math.imul(high, hashKeys[2 * index + 1])) | 0;
    }

    return mixBits(hash);
  }

  private equalsPath(firstArc: number, base: number, count: number): boolean {
    const { labels, pathLetters, pathTargets, targets } = this;
    let index = 0;

    while (
      index < count &&
      targets[firstArc + index] === pathTargets[base + index] &&
      labels[firstArc + index] === (pathLetters[base + index] | (index === count - 1 ? LAST_ARC_FLAG : 0))
    ) {
      ++index;
    }

    return index === count;
  }

  private appendArcs(base: number, count: number): number {
    if (this.arcTop + count > this.maxArcs) {
      throw new RangeError(`Gaddag supports up to ${this.maxArcs} arcs`);
    }

    if (this.arcTop + count > this.labels.length) {
      const capacity = Math.max(this.labels.length * 2, this.arcTop + count);
      const labels = new Uint8Array(capacity);
      labels.set(this.labels);
      this.labels = labels;
      const targets = new Int32Array(capacity);
      targets.set(this.targets);
      this.targets = targets;
    }

    const firstArc = this.arcTop;

    for (let index = 0; index < count; ++index) {
      this.labels[this.arcTop] = this.pathLetters[base + index] | (index === count - 1 ? LAST_ARC_FLAG : 0);
      this.targets[this.arcTop] = this.pathTargets[base + index];
      ++this.arcTop;
    }

    return firstArc;
  }

  private growTable(): void {
    const previousTable = this.table;
    const previousHashes = this.tableHashes;
    this.table = new Int32Array(previousTable.length * 2);
    this.tableHashes = new Int32Array(previousTable.length * 2);
    const mask = this.table.length - 1;

    for (let index = 0; index < previousTable.length; ++index) {
      const firstArc = previousTable[index];

      if (firstArc === 0) {
        continue;
      }

      const hash = previousHashes[index];
      let slot = hash & mask;

      while (this.table[slot] !== 0) {
        slot = (slot + 1) & mask;
      }

      this.table[slot] = firstArc;
      this.tableHashes[slot] = hash;
    }
  }
}

function createHashKeys(): Int32Array {
  return Int32Array.from({ length: 2 * MAX_ARCS_PER_STATE }, () => Math.random() * 2 ** 32);
}

/** MurmurHash3's finalizer: spreads every bit into the low ones, which pick the slot. */
function mixBits(value: number): number {
  let mixed = value;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x85ebca6b);
  mixed = Math.imul(mixed ^ (mixed >>> 13), 0xc2b2ae35);
  return mixed ^ (mixed >>> 16);
}
