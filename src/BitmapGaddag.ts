import { BITMAP_HEADER_LENGTH, BITMAP_MAGIC, LAST_ARC_FLAG } from './constants.ts';
import { Gaddag } from './Gaddag.ts';
import { invalidData } from './validation.ts';

const WORD_BITS = 32;

/**
 * A GADDAG in a format made for move generators, also those in WebAssembly. Finding
 * the arcs that a move can follow takes one bitwise AND with the letters of a state,
 * while in a {@link Gaddag} it takes looking at every arc. In exchange, it takes up
 * to twice the memory. {@link BITMAP_MAGIC} documents the format.
 *
 * As in {@link Gaddag}, letter 0 is the separator, `ref & 1` tells whether the path
 * spells a complete word, and ref 0 means "no such state". Other than that, refs are
 * different: `ref = (index of the state in states << 1) | isWordEnd`.
 */
export class BitmapGaddag {
  /** Ref of the root state. */
  public readonly rootRef: number;

  /** Letters and targets of the arcs of each state. Index 0 is unused. */
  public readonly states: Int32Array;

  /** UTF-16 code unit of each letter index (position 0 holds the code unit of letter 1). */
  private readonly charCodes: Int32Array;

  private readonly letterByCharCode: Map<number, number>;

  /**
   * Reads the output of `packGaddag` in place, without copying it, so `bytes`
   * can be a view of the memory of a WebAssembly instance, and `states.byteOffset`
   * is then the address of the states there. Do not mutate the bytes afterwards.
   * Growing that memory detaches them, so grow it first.
   *
   * Throws a `RangeError` when `bytes` is not 4-byte aligned, and an `Error` when the
   * magic number or the byte length is wrong. Everything else is trusted.
   */
  constructor(bytes: Uint8Array) {
    if (!isBitmapGaddag(bytes)) {
      throw invalidData('unexpected magic number');
    }

    const words = new Int32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
    const [, letterCount, statesLength, rootRef] = words;

    if (bytes.byteLength !== 4 * (BITMAP_HEADER_LENGTH + letterCount + statesLength)) {
      throw invalidData(`unexpected length of ${bytes.byteLength} bytes`);
    }

    this.rootRef = rootRef;
    this.charCodes = words.subarray(BITMAP_HEADER_LENGTH, BITMAP_HEADER_LENGTH + letterCount);
    this.states = words.subarray(BITMAP_HEADER_LENGTH + letterCount);
    this.letterByCharCode = new Map(Array.from(this.charCodes, (charCode, index) => [charCode, index + 1]));
  }

  /** Returns whether `word` is in the dictionary. The empty string never is. */
  public has(word: string): boolean {
    let ref = this.rootRef;

    for (let index = word.length - 1; index >= 0 && ref !== 0; --index) {
      const letter = this.getLetter(word.charCodeAt(index));
      ref = letter > 0 ? this.getArc(ref, letter) : 0;
    }

    return (ref & 1) === 1;
  }

  /** Maps a UTF-16 code unit to its letter index, or -1 when it is not in the alphabet, like {@link Gaddag.getLetter}. */
  public getLetter(charCode: number): number {
    return this.letterByCharCode.get(charCode) ?? -1;
  }

  /**
   * Follows the arc labeled with `letter` from the state `ref` points at.
   * Returns the target ref, or 0 when there is no such arc.
   *
   * Unlike in {@link Gaddag.getArc}, `letter` has to be in 0..63: this does not
   * check it, and -1 from {@link BitmapGaddag.getLetter} reads as another letter.
   */
  public getArc(ref: number, letter: number): number {
    const state = ref >>> 1;

    if (state === 0) {
      return 0;
    }

    const isHigh = letter >= WORD_BITS;
    const letters = this.states[isHigh ? state + 1 : state];
    // Shifts only use the lowest 5 bits of the letter.
    const bit = 1 << letter;

    if ((letters & bit) === 0) {
      return 0;
    }

    const arcsBefore = countBits(letters & (bit - 1)) + (isHigh ? countBits(this.states[state]) : 0);
    return this.states[state + 2 + arcsBefore];
  }

  /**
   * Creates a {@link Gaddag} of the same words, for code that reads arcs. It takes a
   * moment with large dictionaries. States stay in the order of this dictionary,
   * which every lookup supports, but not {@link Gaddag.validate} or
   * {@link Gaddag.serializeCompact}.
   */
  public toGaddag(): Gaddag {
    const { charCodes, rootRef, states } = this;
    const firstArcs = this.getFirstArcs();
    const arcsEnd = firstArcs[states.length];
    const arcLabels = new Uint8Array(arcsEnd);
    const arcTargets = new Int32Array(arcsEnd);
    let arc = 1;

    for (let state = 1; state < states.length;) {
      let target = state + 2;

      for (let letter = 0; letter < 2 * WORD_BITS; ++letter) {
        if ((states[state + (letter < WORD_BITS ? 0 : 1)] & (1 << letter)) !== 0) {
          const ref = states[target++];
          arcLabels[arc] = letter;
          arcTargets[arc++] = (firstArcs[ref >>> 1] << 1) | (ref & 1);
        }
      }

      arcLabels[arc - 1] |= LAST_ARC_FLAG;
      state = target;
    }

    return new Gaddag({ arcLabels, arcTargets, rootRef: firstArcs[rootRef >>> 1] << 1 }, charCodes.slice());
  }

  /** The first arc that each state gets in a {@link Gaddag}. The last one is where another state would start. */
  private getFirstArcs(): Int32Array {
    const { states } = this;
    const firstArcs = new Int32Array(states.length + 1);
    let arc = 1;
    let state = 1;

    while (state < states.length) {
      const arcsCount = countBits(states[state]) + countBits(states[state + 1]);
      firstArcs[state] = arc;
      arc += arcsCount;
      state += 2 + arcsCount;
    }

    firstArcs[state] = arc;
    return firstArcs;
  }
}

function isBitmapGaddag(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 * BITMAP_HEADER_LENGTH &&
    new DataView(bytes.buffer, bytes.byteOffset).getInt32(0, true) === BITMAP_MAGIC
  );
}

function countBits(bits: number): number {
  const pairs = bits - ((bits >>> 1) & 0x55555555);
  const nibbles = (pairs & 0x33333333) + ((pairs >>> 2) & 0x33333333);
  return Math.imul((nibbles + (nibbles >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
