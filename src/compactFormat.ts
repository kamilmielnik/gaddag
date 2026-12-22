import {
  COMPACT_HEADER_BYTES,
  COMPACT_MAGIC,
  LAST_ARC_FLAG,
  LETTER_MASK,
  MAX_LETTERS,
  MAX_WORD_LENGTH,
  SEPARATOR,
} from './constants.ts';
import { type Gaddag } from './Gaddag.ts';
import { type EncodedWords } from './types.ts';
import { assertAlphabet, invalidData } from './validation.ts';

/** Label bit marking an arc that completes a word. The arcs of a Gaddag keep it in their target refs instead. */
const WORD_END_FLAG = 64;

/** Target of an arc that no letter follows. */
const NO_STATE = 0;

/** Target of an arc to a state not met before, whose own arcs come next. */
const NEW_STATE = 1;

/** Added to the number of a state met before. States are numbered from 1, so these targets start past NEW_STATE. */
const KNOWN_STATE_OFFSET = 1;

/** Targets are split into groups of 7 bits, lowest first. This bit says that another group follows. */
const MORE_BITS_FLAG = 128;

const TARGET_BITS_MASK = 127;

const TARGET_BITS = 7;

/** Five groups hold every number a state can have. */
const MAX_TARGET_BYTES = 5;

const INITIAL_LIST_CAPACITY = 1024;

/** Writes the format documented on {@link COMPACT_MAGIC}. */
export function writeCompact(gaddag: Gaddag): Uint8Array {
  return new CompactWriter(gaddag).write();
}

/**
 * Reads the format documented on {@link COMPACT_MAGIC}. The words come out
 * sorted and without repeats. Throws an `Error` naming the failed check on
 * malformed bytes, and on ones that spell more than `maxWords` words or
 * `maxLetters` letters in total — before it allocates the memory to spell them.
 */
export function readCompact(
  bytes: Uint8Array,
  maxWords: number,
  maxLetters: number,
): { charCodes: Int32Array; encoded: EncodedWords } {
  return new CompactReader(bytes, maxWords, maxLetters).read();
}

/**
 * The automaton of the words themselves is a part of their GADDAG: the state
 * behind `reverse(prefix) + ◇` accepts whatever completes the prefix to a word.
 * One-letter prefixes lead to all of it but its root.
 */
class CompactWriter {
  private readonly gaddag: Gaddag;
  private readonly labels = new ByteList();
  private readonly targets = new ByteList();

  /** Number of each state written so far, indexed by its first arc. 0 for the others. */
  private readonly stateNumbers: Int32Array;
  private statesCount = 0;

  constructor(gaddag: Gaddag) {
    this.gaddag = gaddag;
    this.stateNumbers = new Int32Array(gaddag.arcLabels.length);
  }

  public write(): Uint8Array {
    this.writeRoot();
    const labels = this.labels.toBytes();
    const targets = this.targets.toBytes();
    const { charCodes } = this.gaddag;
    const labelsOffset = COMPACT_HEADER_BYTES + 2 * charCodes.length;
    const bytes = new Uint8Array(labelsOffset + labels.length + targets.length);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, COMPACT_MAGIC, true);
    view.setUint32(4, charCodes.length, true);
    view.setUint32(8, labels.length, true);

    for (let index = 0; index < charCodes.length; ++index) {
      view.setUint16(COMPACT_HEADER_BYTES + 2 * index, charCodes[index], true);
    }

    bytes.set(labels, labelsOffset);
    bytes.set(targets, labelsOffset + labels.length);
    return bytes;
  }

  private writeRoot(): void {
    const { gaddag } = this;
    const firstLetters: { letter: number; ref: number }[] = [];

    for (let letter = 1; letter <= gaddag.charCodes.length; ++letter) {
      const reversedRef = gaddag.getArc(gaddag.rootRef, letter);
      // The state behind the separator is never a word end, so the bit is free to say whether the letter is a word.
      const ref = gaddag.getArc(reversedRef, SEPARATOR) | (reversedRef & 1);

      // A letter that no word starts with leads nowhere from here.
      if (ref !== 0) {
        firstLetters.push({ letter, ref });
      }
    }

    for (const [index, { letter, ref }] of firstLetters.entries()) {
      this.writeArc(letter, ref, index === firstLetters.length - 1);
    }
  }

  private writeArc(letter: number, ref: number, isLast: boolean): void {
    this.labels.push(letter | ((ref & 1) === 1 ? WORD_END_FLAG : 0) | (isLast ? LAST_ARC_FLAG : 0));
    const firstArc = ref >>> 1;

    if (firstArc === 0) {
      this.writeTarget(NO_STATE);
    } else if (this.stateNumbers[firstArc] !== 0) {
      this.writeTarget(this.stateNumbers[firstArc] + KNOWN_STATE_OFFSET);
    } else {
      this.writeTarget(NEW_STATE);
      this.writeState(firstArc);
    }
  }

  private writeTarget(target: number): void {
    let rest = target;

    while (rest > TARGET_BITS_MASK) {
      this.targets.push((rest & TARGET_BITS_MASK) | MORE_BITS_FLAG);
      rest >>>= TARGET_BITS;
    }

    this.targets.push(rest);
  }

  /** Recurses as deep as the words are long. */
  private writeState(firstArc: number): void {
    const { arcLabels, arcTargets } = this.gaddag;

    for (let arc = firstArc; ; ++arc) {
      const isLast = arcLabels[arc] >= LAST_ARC_FLAG;
      this.writeArc(arcLabels[arc] & LETTER_MASK, arcTargets[arc], isLast);

      if (isLast) {
        break;
      }
    }

    ++this.statesCount;
    this.stateNumbers[firstArc] = this.statesCount;
  }
}

/** A list of bytes that grows as they are added. Node.js limits a plain array to 2^27 elements, and those take 8 bytes each. */
class ByteList {
  private bytes = new Uint8Array(INITIAL_LIST_CAPACITY);
  private length = 0;

  public push(byte: number): void {
    if (this.length === this.bytes.length) {
      const bytes = new Uint8Array(2 * this.bytes.length);
      bytes.set(this.bytes);
      this.bytes = bytes;
    }

    this.bytes[this.length] = byte;
    ++this.length;
  }

  /** The bytes added so far, not copied. */
  public toBytes(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }
}

class CompactReader {
  private readonly bytes: Uint8Array;
  private readonly maxWords: number;
  private readonly maxLetters: number;
  private readonly charCodes: Int32Array;

  private readonly labels: Uint8Array;
  /** Position of the next target. */
  private targetOffset: number;

  // Arcs in the order they are stored in, which puts the arcs of a new state among those of the state leading to it.
  /** Number of the state each arc leads to, 0 for none. */
  private readonly arcStates: Int32Array;
  /** Next arc of the same state, 0 on the last one — the first arc overall is never the next one. */
  private readonly nextArcs: Int32Array;
  private arcsRead = 0;

  // States, indexed by their number.
  private readonly firstArcs: Int32Array;
  /** Letters on the longest path below each state. */
  private readonly heights: Uint8Array;
  /** How many words each state completes, and how many letters they take below it. */
  private readonly wordCounts: Float64Array;
  private readonly letterCounts: Float64Array;
  private statesCount = 0;

  constructor(bytes: Uint8Array, maxWords: number, maxLetters: number) {
    if (bytes.length < COMPACT_HEADER_BYTES) {
      throw invalidData(`truncated header, ${bytes.length} bytes`);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    if (view.getUint32(0, true) !== COMPACT_MAGIC) {
      throw invalidData('unexpected magic number');
    }

    const letterCount = view.getUint32(4, true);
    const arcCount = view.getUint32(8, true);

    if (letterCount > MAX_LETTERS) {
      throw invalidData(`letter count ${letterCount} outside 0..${MAX_LETTERS}`);
    }

    const labelsOffset = COMPACT_HEADER_BYTES + 2 * letterCount;
    const targetsOffset = labelsOffset + arcCount;

    // Every target takes a byte at least, so this bounds the allocations below by the size of the input.
    if (bytes.length < targetsOffset + arcCount) {
      throw invalidData(`${bytes.length} bytes are too few for ${letterCount} letters and ${arcCount} arcs`);
    }

    this.bytes = bytes;
    this.maxWords = maxWords;
    this.maxLetters = maxLetters;
    this.charCodes = Int32Array.from({ length: letterCount }, (_, index) =>
      view.getUint16(COMPACT_HEADER_BYTES + 2 * index, true),
    );
    assertAlphabet(this.charCodes);
    this.labels = bytes.subarray(labelsOffset, targetsOffset);
    this.targetOffset = targetsOffset;
    this.arcStates = new Int32Array(arcCount);
    this.nextArcs = new Int32Array(arcCount);
    // A state has an arc at least, and number 0 stands for no state.
    this.firstArcs = new Int32Array(arcCount + 1);
    this.heights = new Uint8Array(arcCount + 1);
    this.wordCounts = new Float64Array(arcCount + 1);
    this.letterCounts = new Float64Array(arcCount + 1);
  }

  public read(): { charCodes: Int32Array; encoded: EncodedWords } {
    const { bytes, charCodes, labels } = this;
    // An empty dictionary has no arcs, and so no root either.
    const root = labels.length === 0 ? NO_STATE : this.readState(0);

    if (this.arcsRead !== labels.length) {
      throw invalidData(`${labels.length - this.arcsRead} arcs past the last state`);
    }

    if (this.targetOffset !== bytes.length) {
      throw invalidData(`${bytes.length - this.targetOffset} bytes past the last target`);
    }

    return { charCodes, encoded: this.spellWords(root) };
  }

  /**
   * Reads the state that `depth` letters lead to, and the new states below it.
   * Returns its number: states are numbered in the order they end in, so a state
   * can only lead to ones that are complete, which rules out cycles.
   */
  private readState(depth: number): number {
    const { arcStates, heights, labels, letterCounts, nextArcs, wordCounts } = this;

    if (depth >= MAX_WORD_LENGTH) {
      throw invalidData(`a word is longer than ${MAX_WORD_LENGTH} letters`);
    }

    const firstArc = this.arcsRead;
    let previousArc = -1;
    let previousLetter = 0;
    let height = 0;
    let wordCount = 0;
    let letterCount = 0;

    for (;;) {
      const arc = this.arcsRead;

      if (arc >= labels.length) {
        throw invalidData('final arc does not terminate its state');
      }

      ++this.arcsRead;
      const label = labels[arc];
      const letter = label & LETTER_MASK;
      const isWordEnd = (label & WORD_END_FLAG) !== 0;

      if (letter > this.charCodes.length) {
        throw invalidData(`arc ${arc} has letter ${letter}, outside the ${this.charCodes.length}-letter alphabet`);
      }

      if (letter <= previousLetter) {
        throw invalidData(`arc ${arc} breaks the letter order of its state`);
      }

      const target = this.readTarget();

      if (target === NO_STATE && !isWordEnd) {
        throw invalidData(`arc ${arc} leads nowhere`);
      }

      const state = target === NEW_STATE ? this.readState(depth + 1) : Math.max(target - KNOWN_STATE_OFFSET, NO_STATE);

      if (state > this.statesCount) {
        throw invalidData(`arc ${arc} targets state ${state} of ${this.statesCount}`);
      }

      if (previousArc !== -1) {
        nextArcs[previousArc] = arc;
      }

      arcStates[arc] = state;
      const arcWordCount = (isWordEnd ? 1 : 0) + wordCounts[state];
      wordCount += arcWordCount;
      letterCount += arcWordCount + letterCounts[state];
      height = Math.max(height, 1 + heights[state]);
      previousArc = arc;
      previousLetter = letter;

      if (label >= LAST_ARC_FLAG) {
        break;
      }
    }

    // Checked on every state, so that neither the counts nor the heights can outgrow their arrays.
    if (height > MAX_WORD_LENGTH) {
      throw invalidData(`a word is longer than ${MAX_WORD_LENGTH} letters`);
    }

    // Negated, so that a limit of NaN lets nothing through instead of everything.
    if (!(wordCount <= this.maxWords)) {
      throw invalidData(`more than ${this.maxWords} words`);
    }

    if (!(letterCount <= this.maxLetters)) {
      throw invalidData(`more than ${this.maxLetters} letters in all the words`);
    }

    ++this.statesCount;
    this.firstArcs[this.statesCount] = firstArc;
    heights[this.statesCount] = height;
    wordCounts[this.statesCount] = wordCount;
    letterCounts[this.statesCount] = letterCount;
    return this.statesCount;
  }

  private readTarget(): number {
    const { bytes } = this;
    let target = 0;

    for (let index = 0; index < MAX_TARGET_BYTES; ++index) {
      if (this.targetOffset >= bytes.length) {
        throw invalidData('targets end too early');
      }

      const byte = bytes[this.targetOffset];
      ++this.targetOffset;
      // Not a shift, which would turn the fifth group negative.
      target += (byte & TARGET_BITS_MASK) * 2 ** (TARGET_BITS * index);

      if (byte < MORE_BITS_FLAG) {
        return target;
      }
    }

    throw invalidData(`a target takes more than ${MAX_TARGET_BYTES} bytes`);
  }

  /** Lists the words of the automaton in ascending order. */
  private spellWords(root: number): EncodedWords {
    const { arcStates, firstArcs, labels, letterCounts, nextArcs, wordCounts } = this;
    const wordBytes = new Uint8Array(letterCounts[root]);
    const wordOffsets = new Int32Array(wordCounts[root] + 1);
    const path = new Uint8Array(MAX_WORD_LENGTH);
    let offset = 0;
    let wordIndex = 0;

    function spellState(state: number, depth: number): void {
      let arc = firstArcs[state];

      do {
        path[depth] = labels[arc] & LETTER_MASK;

        if ((labels[arc] & WORD_END_FLAG) !== 0) {
          for (let position = 0; position <= depth; ++position) {
            wordBytes[offset + position] = path[position];
          }

          offset += depth + 1;
          ++wordIndex;
          wordOffsets[wordIndex] = offset;
        }

        if (arcStates[arc] !== NO_STATE) {
          spellState(arcStates[arc], depth + 1);
        }

        arc = nextArcs[arc];
      } while (arc !== 0);
    }

    if (root !== NO_STATE) {
      spellState(root, 0);
    }

    return { wordBytes, wordOffsets };
  }
}
