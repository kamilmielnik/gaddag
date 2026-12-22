import {
  LAST_ARC_FLAG,
  LETTER_MASK,
  MAX_ARCS_PER_STATE,
  MAX_CHAR_CODE,
  MAX_LETTERS,
  MAX_WORD_LENGTH,
  MAX_WORDS,
} from './constants.ts';
import { createHashKeys, HASH_LOW_BITS, HASH_LOW_MASK, mixBits } from './hash.ts';
import { type ArcList, type EncodedWords, type GaddagArcs, type WordListScan } from './types.ts';

/**
 * Collects the alphabet of a word list (ordered by UTF-16 code unit) and counts
 * the kept words and letters. Enforces {@link MAX_LETTERS} and {@link MAX_WORDS}.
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

/** Empty words carry no sequence; overlong ones do not fit the builder's path. */
function isKeptWord(word: string): boolean {
  return word.length > 0 && word.length <= MAX_WORD_LENGTH;
}

/** States along an insertion path sit at depths 0 (root) through MAX_WORD_LENGTH (deepest leaf). */
const PATH_DEPTH_COUNT = MAX_WORD_LENGTH + 1;

const INITIAL_CAPACITY = 1 << 16;

/** Refs pack an arc index into 30 bits (`(index << 1) | final` must stay within Int32), and index 0 is a sentinel. */
const MAX_ARCS = (1 << 30) - 1;

/**
 * Incremental minimal-automaton builder (Daciuk et al., 2000). Not a part of the public API.
 *
 * It keeps one path of temporary states, from the root at depth 0 down. Sorted
 * sequences go in arc by arc, through {@link extend}, {@link accept}, {@link link},
 * {@link freeze} and {@link append}. It is the caller who keeps track of the path and freezes it
 * before {@link finish}.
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

  /** Arc limit, the sentinel not included — {@link MAX_ARCS} unless the caller asks for a lower one. */
  private readonly maxArcs: number;

  constructor(maxArcs: number = MAX_ARCS) {
    this.labels = new Uint8Array(INITIAL_CAPACITY);
    this.targets = new Int32Array(INITIAL_CAPACITY);
    this.arcTop = 1;
    this.table = new Int32Array(INITIAL_CAPACITY);
    this.tableHashes = new Int32Array(INITIAL_CAPACITY);
    this.tableCount = 0;
    this.hashKeys = createHashKeys(2 * MAX_ARCS_PER_STATE);
    this.pathLetters = new Uint8Array(PATH_DEPTH_COUNT * MAX_ARCS_PER_STATE);
    this.pathTargets = new Int32Array(PATH_DEPTH_COUNT * MAX_ARCS_PER_STATE);
    this.pathCounts = new Int32Array(PATH_DEPTH_COUNT);
    this.pathFinal = new Uint8Array(PATH_DEPTH_COUNT);
    this.maxArcs = Math.min(maxArcs, MAX_ARCS);
  }

  /** Minimizes the root and returns all the arcs frozen so far. */
  public finish(): GaddagArcs {
    const rootRef = this.registerState(0);
    const arcLabels = this.labels.slice(0, this.arcTop);
    const arcTargets = this.targets.slice(0, this.arcTop);
    return { arcLabels, arcTargets, rootRef };
  }

  /** Lists the arcs frozen so far, and then those of the root, which counts as the state with its first arc at 0. */
  public listArcs(): ArcList {
    const frozenCount = this.arcTop - 1;
    const rootCount = this.pathCounts[0];
    const letters = new Uint8Array(frozenCount + rootCount);
    const sources = new Int32Array(letters.length);
    const targets = new Int32Array(letters.length);
    let firstArc = 1;

    for (let index = 0; index < frozenCount; ++index) {
      const label = this.labels[index + 1];
      letters[index] = label & LETTER_MASK;
      sources[index] = firstArc;

      if (label >= LAST_ARC_FLAG) {
        firstArc = index + 2;
      }
    }

    targets.set(this.targets.subarray(1, this.arcTop));
    letters.set(this.pathLetters.subarray(0, rootCount), frozenCount);
    targets.set(this.pathTargets.subarray(0, rootCount), frozenCount);
    return { letters, sources, targets };
  }

  /** Index past the last frozen arc, and so past the first arc of every frozen state. */
  public get arcsEnd(): number {
    return this.arcTop;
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
    this.patchParent(depth, ref);
    return ref;
  }

  /**
   * Does what {@link freeze} does, but without looking for an equivalent state,
   * nor letting later ones find this one. It is the caller who knows that there
   * will be none.
   */
  public append(depth: number): number {
    const firstArc = this.appendArcs(depth * MAX_ARCS_PER_STATE, this.pathCounts[depth]);
    const ref = (firstArc << 1) | this.pathFinal[depth];
    this.patchParent(depth, ref);
    return ref;
  }

  private patchParent(depth: number, ref: number): void {
    const parentBase = (depth - 1) * MAX_ARCS_PER_STATE;
    this.pathTargets[parentBase + this.pathCounts[depth - 1] - 1] = ref;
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
   * An arc's 37 bits are split evenly between two keys: the letter goes with the
   * high bits of the target. See {@link createHashKeys}.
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
    // Negated, so that a limit of NaN lets nothing through instead of everything.
    if (!(this.arcTop - 1 + count <= this.maxArcs)) {
      throw new RangeError(`Gaddag takes more than ${this.maxArcs} arcs`);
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
