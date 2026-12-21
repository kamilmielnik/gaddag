import { describe, expect, it, spyOn } from 'bun:test';

import { Builder, encodeWords, generateItems, insertItems, scanWords, sortItems } from './buildGaddag.ts';
import { LAST_ARC_FLAG, LETTER_MASK, MAX_LETTERS, MAX_WORD_LENGTH, MAX_WORDS, SEPARATOR } from './constants.ts';
import { Gaddag } from './Gaddag.ts';
import { type GaddagArcs } from './types.ts';

const MULBERRY32_INCREMENT = 0x6d2b79f5;
const UINT32_RANGE = 2 ** 32;

/** As many letters as an alphabet can have. */
const MAX_ALPHABET = Array.from({ length: MAX_LETTERS }, (_, index) => String.fromCharCode(0x21 + index)).join('');

function createSeededRandom(seed: number): () => number {
  let state = seed;
  return (): number => {
    state = (state + MULBERRY32_INCREMENT) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / UINT32_RANGE;
  };
}

function createRandomWordGenerator(seed: number, letters: string, maxLength: number): () => string {
  const random = createSeededRandom(seed);

  return (): string => {
    const length = 1 + Math.floor(random() * maxLength);
    let word = '';

    for (let index = 0; index < length; ++index) {
      word += letters[Math.floor(random() * letters.length)];
    }

    return word;
  };
}

describe('Gaddag.fromArray', () => {
  it('handles duplicated and unsorted input', () => {
    const gaddag = Gaddag.fromArray(['zebra', 'ant', 'zebra', 'ant', 'bee']);

    expect(gaddag.has('zebra')).toBe(true);
    expect(gaddag.has('ant')).toBe(true);
    expect(gaddag.has('bee')).toBe(true);
    expect(gaddag.has('zebr')).toBe(false);
  });

  it('collapses many copies of one word into the automaton of a single copy', () => {
    // More copies than the radix sort hands to insertion sort, so a whole bucket
    // of identical sequences reaches the bucketing pass.
    const copies = [...Array.from({ length: 100 }, () => 'abc'), 'abd', ...Array.from({ length: 50 }, () => 'x')];
    const fromCopies = Gaddag.fromArray(copies);
    const fromSingles = Gaddag.fromArray(['abc', 'abd', 'x']);

    expect([...fromCopies.arcLabels]).toEqual([...fromSingles.arcLabels]);
    expect([...fromCopies.arcTargets]).toEqual([...fromSingles.arcTargets]);
    expect(fromCopies.rootRef).toBe(fromSingles.rootRef);
  });

  it('handles an empty word list', () => {
    const gaddag = Gaddag.fromArray([]);

    expect(gaddag.has('a')).toBe(false);
    expect(gaddag.hasPrefix('')).toBe(false);
    expect(gaddag.hasPrefix('a')).toBe(false);
  });

  it('skips empty words', () => {
    const gaddag = Gaddag.fromArray(['', 'ab', '']);

    expect(gaddag.has('ab')).toBe(true);
    expect(gaddag.has('')).toBe(false);
  });

  it('supports one-letter words', () => {
    const gaddag = Gaddag.fromArray(['a', 'ab']);

    expect(gaddag.has('a')).toBe(true);
    expect(gaddag.has('b')).toBe(false);
    expect(gaddag.has('ab')).toBe(true);
  });

  it('skips words longer than MAX_WORD_LENGTH', () => {
    const longWord = 'ab'.repeat(MAX_WORD_LENGTH);
    const gaddag = Gaddag.fromArray([longWord, 'ab']);

    expect(gaddag.has('ab')).toBe(true);
    expect(gaddag.has(longWord)).toBe(false);
  });

  it('supports words of exactly MAX_WORD_LENGTH', () => {
    const word = 'a'.repeat(MAX_WORD_LENGTH);
    const gaddag = Gaddag.fromArray([word]);

    expect(gaddag.has(word)).toBe(true);
    expect(gaddag.has(`${word}a`)).toBe(false);
  });

  it('throws a RangeError when the alphabet exceeds 63 distinct characters', () => {
    const words = Array.from({ length: 64 }, (_, index) => String.fromCharCode(97 + index));

    expect(() => Gaddag.fromArray(words)).toThrow(RangeError);
    expect(() => Gaddag.fromArray(words)).toThrow('Gaddag supports up to 63 distinct UTF-16 code units, got 64');
  });

  it('supports a state with the maximum of 64 arcs: the separator plus every letter', () => {
    const letters = Array.from({ length: 63 }, (_, index) => String.fromCharCode(97 + index));
    const [x] = letters;
    // 'x' + c gives the state behind 'x' a separator arc; c + 'x' gives it an arc per letter.
    const words = letters.flatMap((letter) => [`${x}${letter}`, `${letter}${x}`]);
    const gaddag = Gaddag.fromArray(words);
    let arcIndex = gaddag.getArc(gaddag.rootRef, gaddag.getLetter(x.charCodeAt(0))) >>> 1;
    let arcsCount = 1;

    while (gaddag.arcLabels[arcIndex] < LAST_ARC_FLAG) {
      ++arcIndex;
      ++arcsCount;
    }

    expect(arcsCount).toBe(64);
    expect(() => gaddag.validate()).not.toThrow();

    for (const word of words) {
      expect(gaddag.has(word)).toBe(true);
    }
  });

  it('supports an alphabet of exactly 63 distinct characters', () => {
    const words = Array.from({ length: 63 }, (_, index) => String.fromCharCode(97 + index));
    const gaddag = Gaddag.fromArray(words);

    for (const word of words) {
      expect(gaddag.has(word)).toBe(true);
    }
  });

  it('does not count skipped words against MAX_WORDS', () => {
    const words = new Array<string>(MAX_WORDS + 1).fill('');
    words[0] = 'ab';
    const gaddag = Gaddag.fromArray(words);

    expect(gaddag.has('ab')).toBe(true);
  });

  it('rejects sparse arrays through the string type guard', () => {
    // Iterating a sparse array yields its holes as undefined entries.
    const words = new Array<string>(3);

    expect(() => Gaddag.fromArray(words)).toThrow('Gaddag supports string words only');
  });

  it('throws a clear error for non-string entries', () => {
    expect(() => Gaddag.fromArray([42 as never])).toThrow('Gaddag supports string words only');
    expect(() => Gaddag.fromArray([undefined as never])).toThrow('Gaddag supports string words only');
    expect(() => Gaddag.fromArray(['ab', null as never])).toThrow('Gaddag supports string words only');
  });

  it('packs the highest word index and split position without overflow', () => {
    // wordIndex << 6 | split must stay inside Int32: (MAX_WORDS - 1) << 6 | 63 === 2^31 - 1.
    expect(((MAX_WORDS - 1) << 6) | MAX_WORD_LENGTH).toBe(2 ** 31 - 1);
  });

  it('builds a minimal automaton: no two states are identical and every state is reachable', () => {
    const randomWord = createRandomWordGenerator(3, 'abcdef', 7);
    const words = ['talking', 'walking', 'talked', 'walked', ...Array.from({ length: 300 }, randomWord)];
    const gaddag = Gaddag.fromArray(words);
    const states = collectStates(gaddag);

    expect(states.size).toBeGreaterThan(100);
    expect(new Set(states.values()).size).toBe(states.size);
    expect(collectReachableStates(gaddag).size).toBe(states.size);
  });

  it('builds identical automatons regardless of input order', () => {
    const words = ['car', 'card', 'care', 'cozy', 'bar', 'bard'];
    const sorted = Gaddag.fromArray([...words].sort());
    const reversed = Gaddag.fromArray([...words].sort().reverse());

    expect([...sorted.arcLabels]).toEqual([...reversed.arcLabels]);
    expect([...sorted.arcTargets]).toEqual([...reversed.arcTargets]);
    expect(sorted.rootRef).toBe(reversed.rootRef);
  });

  it('matches a brute-force dictionary on random words', () => {
    const randomWord = createRandomWordGenerator(42, 'abcdefg', 8);
    const words = new Set<string>();

    for (let index = 0; index < 500; ++index) {
      words.add(randomWord());
    }

    const gaddag = Gaddag.fromArray([...words]);

    for (const word of words) {
      expect(gaddag.has(word)).toBe(true);
    }

    for (let index = 0; index < 2000; ++index) {
      const word = randomWord();
      expect(gaddag.has(word)).toBe(words.has(word));
    }
  });

  it('accepts exactly the GADDAG sequences of the words it keeps', () => {
    const alphabets = [
      'ab',
      'abcdefg',
      'aąbcćeęłńóśźż',
      MAX_ALPHABET,
      // NUL is an ordinary code unit, not the separator.
      '\u0000xy',
      // Surrogate pairs: a shared leading surrogate and two trailing ones.
      '💚💙a',
    ];

    for (const [alphabetIndex, letters] of alphabets.entries()) {
      for (let seed = 1; seed <= 20; ++seed) {
        const random = createSeededRandom(100 * alphabetIndex + seed);
        // Every fifth list also holds words past MAX_WORD_LENGTH, which must be skipped.
        const maxLength = seed % 5 === 0 ? MAX_WORD_LENGTH + 5 : 8;
        const randomWord = createRandomWordGenerator(100 * alphabetIndex + seed, letters, maxLength);
        const words = Array.from({ length: Math.floor(random() * 200) }, randomWord);
        words.push('', ...words.slice(0, 10));
        const gaddag = Gaddag.fromArray(words);

        expect(collectSequences(gaddag)).toEqual(spellSequences(gaddag, words));
        expect(() => gaddag.validate()).not.toThrow();
      }
    }
  });

  it('builds the automaton that inserting every GADDAG sequence builds', () => {
    const alphabets = ['a', 'ab', 'abcdefg', 'aąbcćeęłńóśźż', MAX_ALPHABET, '💚💙a'];

    for (const [alphabetIndex, letters] of alphabets.entries()) {
      for (let seed = 1; seed <= 20; ++seed) {
        const maxLength = seed % 5 === 0 ? MAX_WORD_LENGTH + 5 : 8;
        const randomWord = createRandomWordGenerator(1000 * alphabetIndex + seed, letters, maxLength);
        const words = Array.from({ length: 40 * seed }, randomWord);
        // Unsorted, with repeated and empty words.
        const unsorted = [...words, '', ...words.slice(0, 20)];
        const gaddag = Gaddag.fromArray(unsorted);

        expect(() => gaddag.validate()).not.toThrow();
        expectSameAutomaton(gaddag, buildFromItems(unsorted));
        expectSameArcs(Gaddag.fromArray([...new Set(words)].sort()), gaddag);
      }
    }
  }, 60_000);

  it('builds the same automaton from long words that share their beginnings or their ends', () => {
    const randomWord = createRandomWordGenerator(11, 'abc', 6);
    const shared = 'abcab'.repeat(11);
    const ends = Array.from({ length: 300 }, randomWord);

    for (const words of [ends.map((end) => shared + end), ends.map((end) => end + shared)]) {
      const gaddag = Gaddag.fromArray(words);

      expect(() => gaddag.validate()).not.toThrow();
      expectSameAutomaton(gaddag, buildFromItems(words));
    }
  });

  it('leaves the word list as it was', () => {
    const words = Object.freeze(['b', 'a', 'b', '', 'ab']);

    expect(Gaddag.fromArray(words).has('ab')).toBe(true);
    expect(words).toEqual(['b', 'a', 'b', '', 'ab']);
  });

  it('matches a brute-force dictionary on prefixes', () => {
    const randomWord = createRandomWordGenerator(1337, 'abcde', 6);
    const words = new Set<string>();

    for (let index = 0; index < 300; ++index) {
      words.add(randomWord());
    }

    function hasPrefixBruteForce(prefix: string): boolean {
      for (const word of words) {
        if (word.startsWith(prefix)) {
          return true;
        }
      }

      return false;
    }

    const gaddag = Gaddag.fromArray([...words]);

    for (let index = 0; index < 2000; ++index) {
      const prefix = randomWord();
      expect(gaddag.hasPrefix(prefix)).toBe(hasPrefixBruteForce(prefix));
    }
  });

  it('scales to word lists that overflow the initial storage', () => {
    /**
     * Enough random words to grow the arc storage, rehash the state registry,
     * and grow the radix-sort stack.
     */
    const randomWord = createRandomWordGenerator(7, 'abcdefghij', 10);
    const words = new Set<string>();

    while (words.size < 120000) {
      words.add(randomWord());
    }

    const gaddag = Gaddag.fromArray([...words]);

    expect(gaddag.arcsCount).toBeGreaterThan(1 << 16);

    let index = 0;

    for (const word of words) {
      if (index % 100 === 0) {
        expect(gaddag.has(word)).toBe(true);
        expect(gaddag.has(`${word}zz`)).toBe(false);
      }

      ++index;
    }
  });
});

/** Builds from the GADDAG sequences one by one — the public pipeline, and what fromArray itself used to do. */
function buildFromItems(words: string[]): Gaddag {
  const scan = scanWords(words);
  const { wordBytes, wordOffsets } = encodeWords(words, scan);
  const items = generateItems(wordOffsets);
  sortItems(items, wordBytes, wordOffsets);
  return new Gaddag(insertItems(items, wordBytes, wordOffsets), scan.charCodes);
}

function expectSameArcs(actual: Gaddag, expected: Gaddag): void {
  expect(actual.arcLabels).toEqual(expected.arcLabels);
  expect(actual.arcTargets).toEqual(expected.arcTargets);
  expect(actual.rootRef).toBe(expected.rootRef);
}

/** Walks both automata in step and pairs their states up one to one, whatever order the states are stored in. */
function expectSameAutomaton(actual: Gaddag, expected: Gaddag): void {
  expect(actual.charCodes).toEqual(expected.charCodes);
  expect(actual.arcsCount).toBe(expected.arcsCount);

  const expectedByActual = new Map([[actual.rootRef, expected.rootRef]]);
  const actualByExpected = new Map([[expected.rootRef, actual.rootRef]]);
  const pending = [actual.rootRef];

  while (pending.length > 0) {
    const actualRef = pending.pop() as number;
    const actualArcs = collectArcs(actual, actualRef);
    const expectedArcs = collectArcs(expected, expectedByActual.get(actualRef) as number);

    expect(actualArcs.map(({ letter }) => letter)).toEqual(expectedArcs.map(({ letter }) => letter));

    for (const [index, { target }] of actualArcs.entries()) {
      const expectedTarget = expectedArcs[index].target;

      expect(target & 1).toBe(expectedTarget & 1);

      if (!expectedByActual.has(target) && !actualByExpected.has(expectedTarget)) {
        expectedByActual.set(target, expectedTarget);
        actualByExpected.set(expectedTarget, target);
        pending.push(target);
      }

      expect(expectedByActual.get(target)).toBe(expectedTarget);
      expect(actualByExpected.get(expectedTarget)).toBe(target);
    }
  }
}

function collectArcs(gaddag: Gaddag, ref: number): { letter: number; target: number }[] {
  const arcs: { letter: number; target: number }[] = [];
  const firstArc = ref >>> 1;

  for (let index = firstArc; firstArc !== 0; ++index) {
    const label = gaddag.arcLabels[index];
    arcs.push({ letter: label & LETTER_MASK, target: gaddag.arcTargets[index] });

    if (label >= LAST_ARC_FLAG) {
      break;
    }
  }

  return arcs;
}

/** Maps each state's first arc index to a signature of its arcs, so identical states collide. */
function collectStates(gaddag: Gaddag): Map<number, string> {
  const states = new Map<number, string>();

  for (let index = 1; index <= gaddag.arcsCount;) {
    const firstArc = index;
    const arcs: string[] = [];

    for (;;) {
      const label = gaddag.arcLabels[index];
      arcs.push(`${label & LETTER_MASK}>${gaddag.arcTargets[index]}`);
      ++index;

      if (label >= LAST_ARC_FLAG) {
        break;
      }
    }

    states.set(firstArc, arcs.join(','));
  }

  return states;
}

/** Every sequence the automaton accepts, sorted, as comma-joined letter indices — 0 is the separator. */
function collectSequences(gaddag: Gaddag): string[] {
  const sequences: string[] = [];
  const path: number[] = [];

  function walk(ref: number): void {
    let index = ref >>> 1;

    if (index === 0) {
      return;
    }

    for (;;) {
      const label = gaddag.arcLabels[index];
      const target = gaddag.arcTargets[index];
      path.push(label & LETTER_MASK);

      if ((target & 1) === 1) {
        sequences.push(path.join());
      }

      walk(target);
      path.pop();

      if (label >= LAST_ARC_FLAG) {
        return;
      }

      ++index;
    }
  }

  walk(gaddag.rootRef);
  return sequences.sort();
}

/** The GADDAG sequences of the words a Gaddag keeps, spelled and sorted like {@link collectSequences}. */
function spellSequences(gaddag: Gaddag, words: string[]): string[] {
  const sequences = new Set<string>();

  for (const word of words) {
    if (word.length === 0 || word.length > MAX_WORD_LENGTH) {
      continue;
    }

    // Split by UTF-16 code unit, as the automaton does — not by code point.
    const letters = word.split('').map((character) => gaddag.getLetter(character.charCodeAt(0)));

    for (let split = 1; split <= letters.length; ++split) {
      const reversedPrefix = letters.slice(0, split).reverse();
      const suffix = letters.slice(split);
      sequences.add((suffix.length > 0 ? [...reversedPrefix, SEPARATOR, ...suffix] : reversedPrefix).join());
    }
  }

  return [...sequences].sort();
}

function collectReachableStates(gaddag: Gaddag): Set<number> {
  const reached = new Set<number>();
  const pending = [gaddag.rootRef >>> 1];

  while (pending.length > 0) {
    const firstArc = pending.pop() as number;

    if (firstArc === 0 || reached.has(firstArc)) {
      continue;
    }

    reached.add(firstArc);

    for (let index = firstArc; ; ++index) {
      pending.push(gaddag.arcTargets[index] >>> 1);

      if (gaddag.arcLabels[index] >= LAST_ARC_FLAG) {
        break;
      }
    }
  }

  return reached;
}

describe('scanWords', () => {
  it('collects the alphabet in ascending code-unit order with its letter mapping', () => {
    const scan = scanWords(['db', 'ca']);

    expect([...scan.charCodes]).toEqual(['a', 'b', 'c', 'd'].map((letter) => letter.charCodeAt(0)));
    expect(scan.letterByCharCode['a'.charCodeAt(0)]).toBe(1);
    expect(scan.letterByCharCode['d'.charCodeAt(0)]).toBe(4);
    expect(scan.wordsCount).toBe(2);
    expect(scan.itemsCount).toBe(4);
  });

  it('excludes skipped words from the counts and the alphabet', () => {
    const scan = scanWords(['', 'ab', 'c'.repeat(MAX_WORD_LENGTH + 1)]);

    expect(scan.wordsCount).toBe(1);
    expect(scan.itemsCount).toBe(2);
    expect([...scan.charCodes]).toEqual(['a', 'b'].map((letter) => letter.charCodeAt(0)));
  });

  it('throws when the kept words exceed MAX_WORDS, guarding pipelines that skip fromArray', () => {
    const words = new Array<string>(MAX_WORDS + 1).fill('a');

    expect(() => scanWords(words)).toThrow(`Gaddag supports up to ${MAX_WORDS} words, got ${MAX_WORDS + 1}`);
  });
});

describe('encodeWords', () => {
  it('flattens kept words into letter indices with one offset per word', () => {
    const words = ['', 'ba', 'c'.repeat(MAX_WORD_LENGTH + 1), 'd'];
    const { wordBytes, wordOffsets } = encodeWords(words, scanWords(words));

    expect([...wordOffsets]).toEqual([0, 2, 3]);
    expect([...wordBytes]).toEqual([2, 1, 3]);
  });

  it('rejects words that differ from the scanned list instead of encoding garbage', () => {
    const scan = scanWords(['ab', 'd']);

    expect(() => encodeWords(['ab', 'd', 'a'], scan)).toThrow('differ in size');
    expect(() => encodeWords(['ab'], scan)).toThrow('differ in size');
    // 'c' sits inside the letter table's range, 'z' beyond it.
    expect(() => encodeWords(['ac', 'd'], scan)).toThrow('outside the scanned alphabet');
    expect(() => encodeWords(['ab', 'z'], scan)).toThrow('outside the scanned alphabet');
  });
});

describe('generateItems', () => {
  it('packs one (word, split) item per letter', () => {
    const items = generateItems(Int32Array.from([0, 2, 3]));

    expect([...items]).toEqual([(0 << 6) | 1, (0 << 6) | 2, (1 << 6) | 1]);
  });

  it('accepts empty words and words of exactly MAX_WORD_LENGTH', () => {
    expect(generateItems(Int32Array.from([0, 0, MAX_WORD_LENGTH])).length).toBe(MAX_WORD_LENGTH);
    expect(generateItems(new Int32Array(0)).length).toBe(0);
  });

  it('rejects word offsets encodeWords cannot produce instead of aliasing items', () => {
    // A split of 64 would carry into the word index: (0 << 6) | 64 === (1 << 6) | 0.
    expect(() => generateItems(Int32Array.from([0, MAX_WORD_LENGTH + 1]))).toThrow(RangeError);
    expect(() => generateItems(Int32Array.from([0, MAX_WORD_LENGTH + 1]))).toThrow(
      `word 0 of length ${MAX_WORD_LENGTH + 1}, outside 0..${MAX_WORD_LENGTH}`,
    );
    expect(() => generateItems(Int32Array.from([0, 2, 1]))).toThrow('word 1 of length -1');
    expect(() => generateItems(Int32Array.from([1, 3]))).toThrow('do not start at 0');
  });

  it('rejects more than MAX_WORDS words, whose indices would overflow the packed item', () => {
    expect(() => generateItems(new Int32Array(MAX_WORDS + 2))).toThrow(
      `Gaddag supports up to ${MAX_WORDS} words, got ${MAX_WORDS + 1}`,
    );
  });
});

describe('sortItems', () => {
  it('orders items by their GADDAG sequence', () => {
    const randomWord = createRandomWordGenerator(99, 'abc', 5);
    const words = [...new Set(Array.from({ length: 200 }, randomWord))];
    const { wordBytes, wordOffsets } = encodeWords(words, scanWords(words));
    const items = generateItems(wordOffsets);

    function sequenceOf(item: number): number[] {
      const wordIndex = item >>> 6;
      const split = item & 63;
      const offset = wordOffsets[wordIndex];
      const length = wordOffsets[wordIndex + 1] - offset;
      const sequence: number[] = [];

      for (let position = split - 1; position >= 0; --position) {
        sequence.push(wordBytes[offset + position]);
      }

      if (split < length) {
        sequence.push(0);

        for (let position = split; position < length; ++position) {
          sequence.push(wordBytes[offset + position]);
        }
      }

      return sequence;
    }

    function compareSequences(left: number[], right: number[]): number {
      for (let position = 0; position < Math.min(left.length, right.length); ++position) {
        if (left[position] !== right[position]) {
          return left[position] - right[position];
        }
      }

      return left.length - right.length;
    }

    sortItems(items, wordBytes, wordOffsets);

    const sequences = [...items].map(sequenceOf);
    const expected = [...sequences].sort(compareSequences);

    expect(sequences).toEqual(expected);
  });

  it('rejects word bytes that end before the last word does', () => {
    const wordOffsets = Int32Array.from([0, 2, 3]);
    const items = generateItems(wordOffsets);

    expect(() => sortItems(items, Uint8Array.from([1, 2]), wordOffsets)).toThrow(RangeError);
    expect(() => sortItems(items, Uint8Array.from([1, 2]), wordOffsets)).toThrow('span 3 word bytes, got 2');
    expect(() => sortItems(items, Uint8Array.from([1, 2, 3]), wordOffsets)).not.toThrow();
  });

  it('accepts an empty word list', () => {
    expect(() => sortItems(new Int32Array(0), new Uint8Array(0), new Int32Array(0))).not.toThrow();
    expect(() => sortItems(new Int32Array(0), new Uint8Array(0), new Int32Array(1))).not.toThrow();
  });

  it('rejects word offsets encodeWords cannot produce', () => {
    const wordBytes = new Uint8Array(MAX_WORD_LENGTH + 1).fill(1);
    const items = Int32Array.from([1]);

    expect(() => sortItems(items, wordBytes, Int32Array.from([0, MAX_WORD_LENGTH + 1]))).toThrow(
      `word 0 of length ${MAX_WORD_LENGTH + 1}, outside 0..${MAX_WORD_LENGTH}`,
    );
    expect(() => sortItems(items, wordBytes, Int32Array.from([0, 2, 1]))).toThrow('word 1 of length -1');
    expect(() => sortItems(items, wordBytes, Int32Array.from([1, 3]))).toThrow('do not start at 0');
  });

  it('rejects items made from other word offsets instead of losing some of them', () => {
    const items = generateItems(Int32Array.from([0, 2, 3]));
    const itemsBefore = [...items];

    // Word 1 does not exist here.
    expect(() => sortItems(items, Uint8Array.from([1, 2]), Int32Array.from([0, 2]))).toThrow(RangeError);
    expect(() => sortItems(items, Uint8Array.from([1, 2]), Int32Array.from([0, 2]))).toThrow(
      'item 2 points at word 1 of 1',
    );
    expect(() => sortItems(items, new Uint8Array(0), new Int32Array(0))).toThrow('item 0 points at word 0 of 0');
    // Word 0 is one letter long here, so it has no split at 2.
    expect(() => sortItems(items, Uint8Array.from([1, 2, 3]), Int32Array.from([0, 1, 3]))).toThrow(RangeError);
    expect(() => sortItems(items, Uint8Array.from([1, 2, 3]), Int32Array.from([0, 1, 3]))).toThrow(
      'item 1 splits word 0 of length 1 at 2',
    );
    expect([...items]).toEqual(itemsBefore);
  });

  it('rejects word bytes that are not letter indices instead of sorting forever', () => {
    // More one-letter words than the insertion sort takes, so the range reaches the radix scatter.
    const wordOffsets = Int32Array.from({ length: 31 }, (_, index) => index);
    const items = generateItems(wordOffsets);

    for (const letter of [SEPARATOR, MAX_LETTERS + 1, 255]) {
      const wordBytes = new Uint8Array(30).fill(1);
      wordBytes[5] = letter;

      expect(() => sortItems(items, wordBytes, wordOffsets)).toThrow(RangeError);
      expect(() => sortItems(items, wordBytes, wordOffsets)).toThrow(
        `Gaddag word bytes hold letter indices 1..${MAX_LETTERS}, got ${letter} at 5`,
      );
    }
  });
});

describe('insertItems', () => {
  it('rejects word bytes that end before the last word does instead of building a wrong automaton', () => {
    const wordOffsets = Int32Array.from([0, 1]);
    const items = generateItems(wordOffsets);

    expect(() => insertItems(items, new Uint8Array(0), wordOffsets)).toThrow(RangeError);
    expect(() => insertItems(items, new Uint8Array(0), wordOffsets)).toThrow('span 1 word bytes, got 0');
  });

  it('rejects word offsets encodeWords cannot produce instead of building a wrong automaton', () => {
    const wordBytes = new Uint8Array(MAX_WORD_LENGTH + 1).fill(1);
    const items = Int32Array.from([1]);

    // A 64-letter word spells a sequence of 65, longer than the builder's insertion path.
    expect(() => insertItems(items, wordBytes, Int32Array.from([0, MAX_WORD_LENGTH + 1]))).toThrow(
      `word 0 of length ${MAX_WORD_LENGTH + 1}, outside 0..${MAX_WORD_LENGTH}`,
    );
    expect(() => insertItems(items, wordBytes, Int32Array.from([0, 2, 1]))).toThrow('word 1 of length -1');
    expect(() => insertItems(items, wordBytes, Int32Array.from([1, 3]))).toThrow('do not start at 0');
  });

  it('rejects items that address no split of a word instead of building a wrong automaton', () => {
    const wordBytes = Uint8Array.from([1, 2]);
    const wordOffsets = Int32Array.from([0, 1, 2]);

    // Word 7 does not exist, splits start at 1, and a negative item reads as a huge word index.
    for (const item of [(7 << 6) | 1, 0 << 6, (0 << 6) | 2, -1]) {
      expect(() => insertItems(Int32Array.from([item]), wordBytes, wordOffsets)).toThrow(RangeError);
      expect(() => insertItems(Int32Array.from([item]), wordBytes, wordOffsets)).toThrow('Gaddag item 0');
    }
  });

  it('produces same-length arc arrays, an even root ref, and a terminated final arc', () => {
    const words = ['car', 'card', 'care'];
    const { wordBytes, wordOffsets } = encodeWords(words, scanWords(words));
    const items = generateItems(wordOffsets);
    sortItems(items, wordBytes, wordOffsets);
    const { arcLabels, arcTargets, rootRef } = insertItems(items, wordBytes, wordOffsets);

    expect(arcLabels.length).toBe(arcTargets.length);
    expect(rootRef & 1).toBe(0);
    expect(rootRef >>> 1).toBeGreaterThan(0);
    expect(arcLabels[arcLabels.length - 1]).toBeGreaterThanOrEqual(LAST_ARC_FLAG);
  });

  it('rejects items arriving out of order', () => {
    const words = ['b', 'a'];
    const { wordBytes, wordOffsets } = encodeWords(words, scanWords(words));
    const items = generateItems(wordOffsets);

    expect(() => insertItems(items, wordBytes, wordOffsets)).toThrow('sorted order');
  });

  it('rejects a sequence arriving after its own extension', () => {
    // Without sorting, rev('aa') arrives before its strict prefix rev('a').
    const words = ['aa', 'a'];
    const { wordBytes, wordOffsets } = encodeWords(words, scanWords(words));
    const items = generateItems(wordOffsets);

    expect(() => insertItems(items, wordBytes, wordOffsets)).toThrow('sorted order');
  });

  it('rejects word bytes that are not letter indices instead of writing them into arc labels', () => {
    // 0 is the separator; 65 would read back as letter 1 with a reserved label bit set.
    const wordOffsets = Int32Array.from([0, 1, 2]);
    const items = generateItems(wordOffsets);

    for (const letter of [SEPARATOR, MAX_LETTERS + 2]) {
      const wordBytes = Uint8Array.from([1, letter]);

      expect(() => insertItems(items, wordBytes, wordOffsets)).toThrow(RangeError);
      expect(() => insertItems(items, wordBytes, wordOffsets)).toThrow(
        `Gaddag word bytes hold letter indices 1..${MAX_LETTERS}, got ${letter} at 1`,
      );
    }
  });
});

describe('Builder', () => {
  it('throws a RangeError instead of growing past its arc limit', () => {
    // A three-letter chain freezes into three one-arc states after the sentinel at index 0: four arcs in all.
    function buildChain(maxArcs: number): void {
      const builder = new Builder(maxArcs);
      builder.insert(Uint8Array.from([1, 2, 3]), 3);
      builder.finish();
    }

    expect(() => buildChain(3)).toThrow(RangeError);
    expect(() => buildChain(3)).toThrow('Gaddag supports up to 3 arcs');
    expect(() => buildChain(4)).not.toThrow();
  });

  it('builds the same arcs from whole sequences and arc by arc', () => {
    const whole = new Builder();
    whole.insert(Uint8Array.from([1, SEPARATOR, 2]), 3);
    whole.insert(Uint8Array.from([1, 2]), 2);

    const stepwise = new Builder();
    stepwise.extend(0, 2);
    stepwise.accept(1);
    const suffixRef = stepwise.freeze(1);
    const suffixesRef = stepwise.finish().rootRef;
    stepwise.restart();
    stepwise.extend(0, 1);
    stepwise.link(1, SEPARATOR, suffixesRef);
    stepwise.link(1, 2, suffixRef);
    stepwise.freeze(1);

    expect(stepwise.finish()).toEqual(whole.finish());
  });

  it('tells states apart also when all their hashes collide', () => {
    const randomWord = createRandomWordGenerator(5, 'abc', 6);
    const words = Array.from({ length: 200 }, randomWord);
    const expected = Gaddag.fromArray(words);
    // Keys of 0 hash every state to 0.
    const random = spyOn(Math, 'random').mockReturnValue(0);

    try {
      expectSameArcs(Gaddag.fromArray(words), expected);
    } finally {
      random.mockRestore();
    }
  });

  it('hashes states under keys of its own, which do not affect the arcs', () => {
    // A fixed hash would let a crafted word list collide every state and make the build quadratic.
    function build(): { arcs: GaddagArcs; hashes: Int32Array } {
      const builder = new Builder();
      builder.insert(Uint8Array.from([1, 2, 3]), 3);
      builder.insert(Uint8Array.from([1, 3, 2]), 3);
      const arcs = builder.finish();
      return { arcs, hashes: builder['tableHashes'].filter((hash) => hash !== 0).sort() };
    }

    const first = build();
    const second = build();

    expect(first.hashes.length).toBeGreaterThan(0);
    expect(first.hashes).not.toEqual(second.hashes);
    expect(first.arcs).toEqual(second.arcs);
  });
});

describe('build pipeline', () => {
  it('composes into a working Gaddag without fromArray', () => {
    const words = ['scrabble', 'solver'];
    const scan = scanWords(words);
    const { wordBytes, wordOffsets } = encodeWords(words, scan);
    const items = generateItems(wordOffsets);
    sortItems(items, wordBytes, wordOffsets);
    const arcs = insertItems(items, wordBytes, wordOffsets);
    const gaddag = new Gaddag(arcs, scan.charCodes);

    expect(gaddag.has('scrabble')).toBe(true);
    expect(gaddag.has('solver')).toBe(true);
    expect(gaddag.has('scrab')).toBe(false);
    expect(gaddag.hasPrefix('scrab')).toBe(true);
  });
});
