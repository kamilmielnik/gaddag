import { describe, expect, it } from 'bun:test';

import {
  COMPACT_HEADER_BYTES,
  COMPACT_MAGIC,
  LETTER_MASK,
  MAX_LETTERS,
  MAX_WORD_LENGTH,
  MAX_WORDS,
} from './constants.ts';
import { Gaddag } from './Gaddag.ts';

const WORDS = [
  'a',
  'ab',
  'able',
  'ale',
  'axe',
  'bar',
  'bard',
  'barn',
  'car',
  'card',
  'care',
  'cozy',
  'flame',
  'flames',
];

const WORD_END = 64;
const LAST = 128;

interface CompactParts {
  arcCount?: number;
  charCodes?: number[];
  labels: number[];
  letterCount?: number;
  magic?: number;
  targets: number[];
}

/** Bytes put together by hand, to spell what serializeCompact never would. */
function compact(parts: CompactParts): Uint8Array<ArrayBuffer> {
  const { charCodes = [97, 98, 99], labels, magic = COMPACT_MAGIC, targets } = parts;
  const { arcCount = labels.length, letterCount = charCodes.length } = parts;
  const bytes = new Uint8Array(COMPACT_HEADER_BYTES + 2 * charCodes.length + labels.length + targets.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, magic, true);
  view.setUint32(4, letterCount, true);
  view.setUint32(8, arcCount, true);
  charCodes.forEach((charCode, index) => view.setUint16(COMPACT_HEADER_BYTES + 2 * index, charCode, true));
  bytes.set(labels, COMPACT_HEADER_BYTES + 2 * charCodes.length);
  bytes.set(targets, COMPACT_HEADER_BYTES + 2 * charCodes.length + labels.length);
  return bytes;
}

/** A chain of states where both 'a' and 'b' complete a word and lead on to the same state: 2^(n+1) - 2 words. */
function compactDoubling(length: number): Uint8Array {
  const a = 1 | WORD_END;
  const b = 2 | WORD_END | LAST;
  // Every 'a' leads to a new state. Then come the 'b' arcs, the deepest one first.
  const labels = [...new Array<number>(length).fill(a), ...new Array<number>(length).fill(b)];
  const targets = [...new Array<number>(length - 1).fill(1), 0, 0];

  for (let state = 1; state < length; ++state) {
    targets.push(state + 1);
  }

  return compact({ labels, targets });
}

function createRandom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

function expectRoundTrip(words: string[]): void {
  const gaddag = Gaddag.fromArray(words);
  const copy = Gaddag.deserializeCompact(gaddag.serializeCompact());

  expect(copy.serialize()).toEqual(gaddag.serialize());
}

/** The bytes may repeat a state or list a letter that no word has, but neither may show in the arcs. */
function expectSameAsFromArray(gaddag: Gaddag): void {
  const words = collectWords(gaddag);
  const expected = Gaddag.fromArray(words);
  const letters = Array.from(gaddag.arcLabels, (label) => gaddag.charCodes[(label & LETTER_MASK) - 1]);
  const expectedLetters = Array.from(expected.arcLabels, (label) => expected.charCodes[(label & LETTER_MASK) - 1]);

  expect(letters).toEqual(expectedLetters);
  expect(gaddag.arcTargets).toEqual(expected.arcTargets);
  expect(gaddag.rootRef).toBe(expected.rootRef);
}

/** A word is a path without a separator that ends at a word end, reversed. */
function collectWords(gaddag: Gaddag): string[] {
  const words: string[] = [];

  function walk(ref: number, word: string): void {
    for (let letter = 1; letter <= gaddag.charCodes.length; ++letter) {
      const target = gaddag.getArc(ref, letter);

      if (target !== 0) {
        const longer = String.fromCharCode(gaddag.charCodes[letter - 1]) + word;

        if ((target & 1) === 1) {
          words.push(longer);
        }

        walk(target, longer);
      }
    }
  }

  walk(gaddag.rootRef, '');
  return words;
}

describe('Gaddag.serializeCompact', () => {
  it('writes the documented format', () => {
    // The root leads to 'a' (a word, new state 1: 'b') and 'b' (no word, the same state).
    const bytes: Uint8Array<ArrayBuffer> = Gaddag.fromArray(['bb', 'ab', 'a']).serializeCompact();

    expect(bytes).toEqual(
      compact({
        charCodes: [97, 98],
        labels: [1 | WORD_END, 2 | WORD_END | LAST, 2 | LAST],
        targets: [1, 0, 2],
      }),
    );
  });

  it('skips letters that no word starts with', () => {
    expect(Gaddag.fromArray(['ba']).serializeCompact()).toEqual(
      compact({ charCodes: [97, 98], labels: [2 | LAST, 1 | WORD_END | LAST], targets: [1, 0] }),
    );
  });

  it('gives the same bytes regardless of the order the states are stored in', () => {
    const gaddag = Gaddag.fromArray(WORDS);

    expect(Gaddag.fromArray([...WORDS].reverse()).serializeCompact()).toEqual(gaddag.serializeCompact());
    expect(Gaddag.deserialize(gaddag.serialize()).serializeCompact()).toEqual(gaddag.serializeCompact());
  });
});

describe('Gaddag.deserializeCompact', () => {
  it('restores the very same automaton', () => {
    expectRoundTrip(WORDS);
    expectRoundTrip(['a']);
    expectRoundTrip(['a'.repeat(MAX_WORD_LENGTH)]);
    expectRoundTrip(['żyło', 'żyła', 'być', '\uffff', '\u0000']);
    expectRoundTrip(Array.from({ length: MAX_LETTERS }, (_, index) => `${String.fromCharCode(97 + index)}a`));
  });

  it('restores an empty dictionary', () => {
    const copy = Gaddag.deserializeCompact(Gaddag.fromArray([]).serializeCompact());

    expect(copy.arcsCount).toBe(0);
    expect(copy.hasPrefix('')).toBe(false);
  });

  it('restores random dictionaries, also with state numbers that take more than a byte', () => {
    for (let seed = 1; seed <= 30; ++seed) {
      const random = createRandom(seed);
      const lettersCount = 1 + random(30);
      const words = Array.from({ length: random(3000) }, () =>
        String.fromCharCode(...Array.from({ length: 1 + random(10) }, () => 97 + random(lettersCount))),
      );

      expectRoundTrip(words);
    }
  });

  it('reads a view at any byte offset', () => {
    const bytes = Gaddag.fromArray(WORDS).serializeCompact();
    const shifted = new Uint8Array(bytes.length + 2);
    shifted.set(bytes, 1);

    expect(Gaddag.deserializeCompact(shifted.subarray(1, bytes.length + 1)).has('flames')).toBe(true);
  });

  it('reads bytes without spelling their words', () => {
    // 33,554,430 words with 805,306,370 letters.
    const gaddag = Gaddag.deserializeCompact(compactDoubling(24));

    expect(gaddag.has('ab'.repeat(12))).toBe(true);
    expect(gaddag.has('ab'.repeat(13))).toBe(false);
    expect(gaddag.arcsCount).toBeLessThan(1000);
    expect(() => gaddag.validate()).not.toThrow();
  });

  it('rejects more words than the limit', () => {
    const bytes = Gaddag.fromArray(WORDS).serializeCompact();

    expect(Gaddag.deserializeCompact(bytes, WORDS.length).has('able')).toBe(true);
    expect(() => Gaddag.deserializeCompact(bytes, WORDS.length - 1)).toThrow(`more than ${WORDS.length - 1} words`);
    expect(() => Gaddag.deserializeCompact(bytes, NaN)).toThrow('more than NaN words');

    // 2^61 words in 258 bytes, and no limit to raise past what fromArray accepts.
    expect(() => Gaddag.deserializeCompact(compactDoubling(60))).toThrow(`more than ${MAX_WORDS} words`);
    expect(() => Gaddag.deserializeCompact(compactDoubling(60), Infinity)).toThrow(`more than ${MAX_WORDS} words`);
  });

  it('rejects more letters than the limit', () => {
    const bytes = Gaddag.fromArray(WORDS).serializeCompact();
    const lettersCount = WORDS.join('').length;

    expect(Gaddag.deserializeCompact(bytes, WORDS.length, lettersCount).has('able')).toBe(true);
    expect(() => Gaddag.deserializeCompact(bytes, WORDS.length, lettersCount - 1)).toThrow(
      `more than ${lettersCount - 1} letters in all the words`,
    );
    expect(() => Gaddag.deserializeCompact(bytes, WORDS.length, NaN)).toThrow('more than NaN letters');

    // 2^21 - 2 words fit under their limit, but they have 39,845,890 letters.
    expect(() => Gaddag.deserializeCompact(compactDoubling(20), MAX_WORDS, 39_845_889)).toThrow(
      'more than 39845889 letters',
    );
  });

  it('rejects more arcs than the limit', () => {
    const gaddag = Gaddag.fromArray(WORDS);
    const bytes = gaddag.serializeCompact();
    const { arcsCount } = gaddag;

    expect(Gaddag.deserializeCompact(bytes, WORDS.length, Infinity, arcsCount).arcsCount).toBe(arcsCount);

    // The words themselves take fewer arcs than their GADDAG, so 1 is too few to read them, and the others to build it.
    for (const maxArcs of [1, arcsCount - 1, NaN]) {
      expect(() => Gaddag.deserializeCompact(bytes, WORDS.length, Infinity, maxArcs)).toThrow(RangeError);
      expect(() => Gaddag.deserializeCompact(bytes, WORDS.length, Infinity, maxArcs)).toThrow(
        `Gaddag takes more than ${maxArcs} arcs`,
      );
    }
  });

  it('accepts states that a minimal automaton would share', () => {
    // 'a' and 'b' each lead to a state of their own, though both take just 'c'.
    const c = 3 | WORD_END | LAST;
    const gaddag = Gaddag.deserializeCompact(compact({ labels: [1, c, 2 | LAST, c], targets: [1, 0, 1, 0] }));

    expect(gaddag.has('ac')).toBe(true);
    expect(gaddag.has('bc')).toBe(true);
    expect(gaddag.arcsCount).toBe(Gaddag.fromArray(['ac', 'bc']).arcsCount);
  });

  const a = 1 | WORD_END | LAST;
  // A word of 40 letters, whose state is then met again behind 30 more: no new state is too deep, but the word is.
  const deepLabels = [...new Array<number>(39).fill(1 | LAST), a];
  const longLabels = [1, ...deepLabels.slice(1), ...new Array<number>(30).fill(2 | LAST), 2 | LAST];
  const longTargets = [...new Array<number>(39).fill(1), 0, ...new Array<number>(30).fill(1), 40];

  it.each<[string, Uint8Array, string]>([
    ['a truncated header', new Uint8Array(COMPACT_HEADER_BYTES - 1), 'truncated header, 11 bytes'],
    ['the output of serialize', Gaddag.fromArray(WORDS).serialize(), 'unexpected magic number'],
    ['too many letters', compact({ labels: [], letterCount: 64, targets: [] }), 'letter count 64 outside 0..63'],
    [
      'more arcs than bytes',
      compact({ arcCount: 2 ** 32 - 1, labels: [a], targets: [0] }),
      'are too few for 3 letters',
    ],
    ['a malformed alphabet', compact({ charCodes: [98, 97], labels: [a], targets: [0] }), 'not an ascending UTF-16'],
    [
      'a letter outside the alphabet',
      compact({ labels: [4 | WORD_END | LAST], targets: [0] }),
      'has letter 4, outside',
    ],
    ['a separator', compact({ labels: [WORD_END | LAST], targets: [0] }), 'arc 0 breaks the letter order'],
    ['letters out of order', compact({ labels: [2 | WORD_END, a], targets: [0, 0] }), 'arc 1 breaks the letter order'],
    ['an arc that leads nowhere', compact({ labels: [1 | LAST], targets: [0] }), 'arc 0 leads nowhere'],
    ['a state that has not ended yet', compact({ labels: [1 | LAST], targets: [2] }), 'arc 0 targets state 1 of 0'],
    ['a state without a last arc', compact({ labels: [1 | WORD_END], targets: [0] }), 'final arc does not terminate'],
    ['a new state without arcs', compact({ labels: [1 | LAST], targets: [1] }), 'final arc does not terminate'],
    ['arcs of no state', compact({ labels: [a, a], targets: [0, 0] }), '1 arcs past the last state'],
    ['bytes past the last target', compact({ labels: [a], targets: [0, 0] }), '1 bytes past the last target'],
    ['bytes after no arcs', compact({ labels: [], targets: [0] }), '1 bytes past the last target'],
    ['a cut off target', compact({ labels: [a], targets: [128] }), 'targets end too early'],
    [
      'an endless target',
      compact({ labels: [a], targets: [128, 128, 128, 128, 128, 0] }),
      'a target takes more than 5 bytes',
    ],
    [
      'a chain of new states longer than a word',
      compact({ labels: new Array<number>(64).fill(1 | LAST), targets: new Array<number>(64).fill(1) }),
      'a word is longer than 63 letters',
    ],
    [
      'a word made longer by a state met before',
      compact({ labels: longLabels, targets: longTargets }),
      'a word is longer than 63 letters',
    ],
  ])('rejects %s', (_name, bytes, message) => {
    expect(() => Gaddag.deserializeCompact(bytes)).toThrow(message);
  });

  it('either rejects corrupted bytes or returns what fromArray builds from their words', () => {
    const bytes = Gaddag.fromArray(WORDS).serializeCompact();
    const random = createRandom(7);
    let acceptedCount = 0;

    for (let run = 0; run < 5000; ++run) {
      const corrupted = bytes.slice(0, random(10) === 0 ? random(bytes.length) : bytes.length);

      for (let change = 0; change <= random(3); ++change) {
        corrupted[random(corrupted.length)] = random(256);
      }

      let gaddag: Gaddag | undefined;

      try {
        gaddag = Gaddag.deserializeCompact(corrupted, 1000);
      } catch (error) {
        expect((error as Error).message).toStartWith('Invalid Gaddag data: ');
      }

      if (gaddag) {
        gaddag.validate();
        expectSameAsFromArray(gaddag);
        ++acceptedCount;
      }
    }

    expect(acceptedCount).toBeGreaterThan(0);
  });
});
