import { Builder } from './buildGaddag.ts';
import { insertReversedPrefixes } from './insertReversedPrefixes.ts';
import { sortSlices } from './sortSlices.ts';
import { type EncodedWords, type GaddagArcs } from './types.ts';

/**
 * Builds the minimal GADDAG of an encoded word list. The words may come in any
 * order and repeat.
 *
 * What follows the separator in `reverse(prefix) + ◇ + suffix` depends on the
 * prefix alone: it is every suffix that completes the prefix to a word. The
 * automaton of the words themselves already has a state accepting just those —
 * the one the prefix leads to. So that automaton is built first, and then the
 * reversed prefixes are added to it.
 */
export function buildArcs(encoded: EncodedWords): GaddagArcs {
  const builder = new Builder();
  insertWords(builder, sortWords(encoded));
  insertReversedPrefixes(builder);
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
  const order = sortSlices({ bytes: wordBytes, lengths, starts });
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
    const common = countCommonLetters(wordBytes, previousStart, start, maxCommon);
    const isAscending =
      common < maxCommon ? wordBytes[previousStart + common] < wordBytes[start + common] : previousLength <= length;

    if (!isAscending) {
      return false;
    }
  }

  return true;
}

/** Inserts sorted words into an empty builder, and freezes all but the root. */
function insertWords(builder: Builder, { wordBytes, wordOffsets }: EncodedWords): void {
  let previousStart = 0;
  let previousLength = 0;

  for (let wordIndex = 0; wordIndex < wordOffsets.length - 1; ++wordIndex) {
    const start = wordOffsets[wordIndex];
    const length = wordOffsets[wordIndex + 1] - start;
    const maxCommon = Math.min(previousLength, length);
    const common = countCommonLetters(wordBytes, previousStart, start, maxCommon);

    // On a repeated word both loops are empty, and accepting it again changes nothing.
    for (let depth = previousLength; depth > common; --depth) {
      builder.freeze(depth);
    }

    for (let depth = common; depth < length; ++depth) {
      builder.extend(depth, wordBytes[start + depth]);
    }

    builder.accept(length);
    previousStart = start;
    previousLength = length;
  }

  for (let depth = previousLength; depth > 0; --depth) {
    builder.freeze(depth);
  }
}

/** Counts the letters two words share from their starts on, `maxCommon` at most. */
function countCommonLetters(wordBytes: Uint8Array, leftStart: number, rightStart: number, maxCommon: number): number {
  let common = 0;

  while (common < maxCommon && wordBytes[leftStart + common] === wordBytes[rightStart + common]) {
    ++common;
  }

  return common;
}
