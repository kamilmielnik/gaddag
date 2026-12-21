import { describe, expect, it } from 'bun:test';

import { type Slices, sortSlices } from './sortSlices.ts';

function createSlices(words: number[][], step: 1 | -1): Slices {
  const starts: number[] = [];
  let offset = 0;

  for (const word of words) {
    starts.push(step === 1 ? offset : offset + word.length - 1);
    offset += word.length;
  }

  return {
    bytes: Uint8Array.from(words.flat()),
    lengths: Uint8Array.from(words, (word) => word.length),
    starts: Int32Array.from(starts),
    step,
  };
}

function createRandomWords(count: number, lettersCount: number, maxLength: number): number[][] {
  let state = count + lettersCount + maxLength;

  function random(limit: number): number {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  }

  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + random(maxLength) }, () => 1 + random(lettersCount)),
  );
}

function compareWords(left: number[], right: number[]): number {
  for (let position = 0; position < Math.min(left.length, right.length); ++position) {
    if (left[position] !== right[position]) {
      return left[position] - right[position];
    }
  }

  return left.length - right.length;
}

function expectSorted(words: number[][]): void {
  for (const step of [1, -1] as const) {
    const order = sortSlices(createSlices(words, step));
    const spelled = words.map((word) => (step === 1 ? word : [...word].reverse()));
    const expected = [...spelled].sort(compareWords);

    expect([...order].sort((left, right) => left - right)).toEqual(words.map((_, index) => index));
    expect([...order].map((index) => spelled[index])).toEqual(expected);
  }
}

describe('sortSlices', () => {
  it('accepts no slices and a single one', () => {
    expectSorted([]);
    expectSorted([[3, 1, 2]]);
  });

  it('puts a slice before its extensions, also where they part between two keys', () => {
    // A key holds 5 letters, so these lengths surround the first two key boundaries.
    expectSorted([11, 10, 9, 6, 5, 4, 1].map((length) => new Array<number>(length).fill(7)));
  });

  it.each([
    // Up to 24 slices go to the insertion sort, up to 4095 to narrow digits, and more to wide ones.
    [20, 63, 8],
    [2000, 63, 8],
    [2000, 2, 63],
    [6000, 63, 8],
    [6000, 2, 12],
  ])('orders %i random slices of %i letters, up to %i long', (count, lettersCount, maxLength) => {
    expectSorted(createRandomWords(count, lettersCount, maxLength));
  });

  it('orders slices that share all but a few letters', () => {
    const shared = new Array<number>(58).fill(63);
    const tails = createRandomWords(5000, 63, 4);

    expectSorted(tails.map((tail) => [...shared, ...tail]));
    expectSorted(tails.map((tail) => [...tail, ...shared]));
  });

  it('keeps every copy of equal slices', () => {
    expectSorted(Array.from({ length: 5000 }, (_, index) => new Array<number>(63).fill(1 + (index % 3))));
  });
});
