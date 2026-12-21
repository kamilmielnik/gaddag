import { Builder } from './buildGaddag.ts';
import { MAX_WORD_LENGTH, SEPARATOR } from './constants.ts';
import { sortSlices } from './sortSlices.ts';
import { type EncodedWords, type GaddagArcs } from './types.ts';

/** Every distinct non-empty prefix of a word list, each after its own prefixes. */
interface Prefixes {
  /** Position of each prefix's last letter in the word bytes. */
  ends: Int32Array;
  lengths: Uint8Array;
  /** Ref of the state each prefix leads to in the automaton of the words themselves. */
  refs: Int32Array;
}

/**
 * Builds the minimal GADDAG of an encoded word list. The words may come in any
 * order and repeat.
 *
 * What follows the separator in `reverse(prefix) + ◇ + suffix` depends on the
 * prefix alone: it is every suffix that completes the prefix to a word. The
 * automaton of the words themselves already has a state accepting just those —
 * the one the prefix leads to. So that automaton is built first, and then each
 * distinct prefix is inserted once, reversed, with a separator arc to its state.
 * A dictionary has several times fewer distinct prefixes than it has
 * `(word, split)` pairs, which is what makes this so much faster than
 * enumerating the sequences one by one.
 *
 * Both parts go through one state registry, so states they have in common are
 * shared and the result is as minimal as the one `insertItems` builds. Only the
 * order of the states differs.
 */
export function buildArcs(encoded: EncodedWords): GaddagArcs {
  const words = sortWords(encoded);
  const builder = new Builder();
  const prefixes = insertWords(builder, words);
  builder.restart();
  insertReversedPrefixes(builder, prefixes, words.wordBytes);
  return builder.finish();
}

/** Returns the words in ascending order — the very same object when they already are, as in most dictionary files. */
function sortWords(encoded: EncodedWords): EncodedWords {
  if (areWordsSorted(encoded)) {
    return encoded;
  }

  const { wordBytes, wordOffsets } = encoded;
  const wordsCount = wordOffsets.length - 1;
  const lengths = new Uint8Array(wordsCount);

  for (let wordIndex = 0; wordIndex < wordsCount; ++wordIndex) {
    lengths[wordIndex] = wordOffsets[wordIndex + 1] - wordOffsets[wordIndex];
  }

  const starts = wordOffsets.subarray(0, wordsCount);
  const order = sortSlices({ bytes: wordBytes, lengths, starts, step: 1 });
  // Copied rather than read through `order`, so that the next passes go through the memory in sequence.
  const sortedBytes = new Uint8Array(wordBytes.length);
  const sortedOffsets = new Int32Array(wordsCount + 1);
  let offset = 0;

  for (let index = 0; index < wordsCount; ++index) {
    const wordIndex = order[index];
    const start = starts[wordIndex];
    const length = lengths[wordIndex];

    for (let position = 0; position < length; ++position) {
      sortedBytes[offset + position] = wordBytes[start + position];
    }

    offset += length;
    sortedOffsets[index + 1] = offset;
  }

  return { wordBytes: sortedBytes, wordOffsets: sortedOffsets };
}

function areWordsSorted({ wordBytes, wordOffsets }: EncodedWords): boolean {
  for (let wordIndex = 1; wordIndex < wordOffsets.length - 1; ++wordIndex) {
    const previousStart = wordOffsets[wordIndex - 1];
    const start = wordOffsets[wordIndex];
    const previousLength = start - previousStart;
    const length = wordOffsets[wordIndex + 1] - start;
    const maxCommon = Math.min(previousLength, length);
    const common = countCommonLetters(wordBytes, previousStart, start, 1, maxCommon);
    const isAscending =
      common < maxCommon ? wordBytes[previousStart + common] < wordBytes[start + common] : previousLength <= length;

    if (!isAscending) {
      return false;
    }
  }

  return true;
}

/** Inserts sorted words into an empty builder and returns their distinct prefixes. */
function insertWords(builder: Builder, words: EncodedWords): Prefixes {
  const { wordBytes, wordOffsets } = words;
  const prefixesCount = countPrefixes(words);
  const ends = new Int32Array(prefixesCount);
  const lengths = new Uint8Array(prefixesCount);
  const refs = new Int32Array(prefixesCount);
  /** Index of the prefix spelled by the first `depth` letters of the current word. */
  const pathPrefixes = new Int32Array(MAX_WORD_LENGTH + 1);
  let prefixIndex = 0;
  let previousStart = 0;
  let previousLength = 0;

  for (let wordIndex = 0; wordIndex < wordOffsets.length - 1; ++wordIndex) {
    const start = wordOffsets[wordIndex];
    const length = wordOffsets[wordIndex + 1] - start;
    const maxCommon = Math.min(previousLength, length);
    const common = countCommonLetters(wordBytes, previousStart, start, 1, maxCommon);

    // On a repeated word both loops are empty, and accepting it again changes nothing.
    for (let depth = previousLength; depth > common; --depth) {
      refs[pathPrefixes[depth]] = builder.freeze(depth);
    }

    for (let depth = common; depth < length; ++depth) {
      builder.extend(depth, wordBytes[start + depth]);
      ends[prefixIndex] = start + depth;
      lengths[prefixIndex] = depth + 1;
      pathPrefixes[depth + 1] = prefixIndex;
      ++prefixIndex;
    }

    builder.accept(length);
    previousStart = start;
    previousLength = length;
  }

  for (let depth = previousLength; depth > 0; --depth) {
    refs[pathPrefixes[depth]] = builder.freeze(depth);
  }

  return { ends, lengths, refs };
}

/** Counts the distinct non-empty prefixes of sorted words. */
function countPrefixes({ wordBytes, wordOffsets }: EncodedWords): number {
  let prefixesCount = 0;
  let previousStart = 0;
  let previousLength = 0;

  for (let wordIndex = 0; wordIndex < wordOffsets.length - 1; ++wordIndex) {
    const start = wordOffsets[wordIndex];
    const length = wordOffsets[wordIndex + 1] - start;
    const maxCommon = Math.min(previousLength, length);
    prefixesCount += length - countCommonLetters(wordBytes, previousStart, start, 1, maxCommon);
    previousStart = start;
    previousLength = length;
  }

  return prefixesCount;
}

/** Inserts every prefix reversed, with a separator arc to what may follow it, and freezes all but the root. */
function insertReversedPrefixes(builder: Builder, { ends, lengths, refs }: Prefixes, wordBytes: Uint8Array): void {
  const order = sortSlices({ bytes: wordBytes, lengths, starts: ends, step: -1 });
  let previousEnd = 0;
  let previousLength = 0;

  for (let index = 0; index < order.length; ++index) {
    const prefixIndex = order[index];
    const end = ends[prefixIndex];
    const length = lengths[prefixIndex];
    const ref = refs[prefixIndex];
    const maxCommon = Math.min(previousLength, length);
    const common = countCommonLetters(wordBytes, previousEnd, end, -1, maxCommon);

    for (let depth = previousLength; depth > common; --depth) {
      builder.freeze(depth);
    }

    for (let depth = common; depth < length; ++depth) {
      builder.extend(depth, wordBytes[end - depth]);
    }

    // The word-end bit says that the prefix is a word itself. That word has no separator in its sequence.
    if ((ref & 1) === 1) {
      builder.accept(length);
    }

    // The separator sorts before every letter, and the extensions of a prefix come after it.
    if (ref >>> 1 !== 0) {
      builder.link(length, SEPARATOR, ref & ~1);
    }

    previousEnd = end;
    previousLength = length;
  }

  for (let depth = previousLength; depth > 0; --depth) {
    builder.freeze(depth);
  }
}

/** Counts the letters two slices share from their starts on, `maxCommon` at most, reading in the direction of `step`. */
function countCommonLetters(
  wordBytes: Uint8Array,
  leftStart: number,
  rightStart: number,
  step: 1 | -1,
  maxCommon: number,
): number {
  let common = 0;

  while (common < maxCommon && wordBytes[leftStart + step * common] === wordBytes[rightStart + step * common]) {
    ++common;
  }

  return common;
}
