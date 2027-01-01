import { buildArcs } from './buildArcs.ts';
import { encodeWords, mapCharCodesToLetters, scanWords } from './buildGaddag.ts';
import { readCompact, writeCompact } from './compactFormat.ts';
import {
  HEADER_BYTES,
  LAST_ARC_FLAG,
  LETTER_MASK,
  MAGIC,
  MAX_ARCS_PER_STATE,
  MAX_LETTERS,
  MAX_SEQUENCES,
  MAX_WORD_LENGTH,
  MAX_WORDS,
  SEPARATOR,
} from './constants.ts';
import { insertReversedPrefixes } from './insertReversedPrefixes.ts';
import { type GaddagArcs } from './types.ts';
import { assertAlphabet, invalidData } from './validation.ts';

/**
 * Copies of the constants that {@link Gaddag.getArc} reads on every call. On
 * Node.js, `has` is 10 to 25% faster with constants of the same module than with
 * imported ones, and `hasPrefix` even more so.
 */
const LOCAL_LETTER_MASK = LETTER_MASK;
const LOCAL_MAX_ARCS_PER_STATE = MAX_ARCS_PER_STATE;

/**
 * A GADDAG (Gordon, 1994) stored as flat typed arrays for speed and compact serialization.
 *
 * For every word `w` and every split `1 <= s <= |w|` the automaton accepts
 * `reverse(w[0..s)) + ◇ + w[s..)` (the separator is omitted when `s === |w|`).
 *
 * States are identified by "refs": `ref = (firstArcIndex << 1) | isWordEnd`.
 * A `firstArcIndex` of 0 means the state has no outgoing arcs; ref 0 means "no such state".
 * Arcs of a state are contiguous and sorted by letter; the last one is marked with
 * {@link LAST_ARC_FLAG} in its label. An arc label stores the letter index
 * (1..63, 0 = separator) in its low 6 bits.
 *
 * The first {@link Gaddag.has} or {@link Gaddag.hasPrefix} with three letters or
 * more builds a table that takes the later ones through their last three letters
 * at once. Building it takes less than a millisecond on a fast computer. The table
 * takes `4 * (letters + 1) ** 3` bytes: 77 KiB for the 26 letters of English, and
 * 1 MiB for the largest alphabet.
 */
export class Gaddag {
  /** Arc labels: letter index | LAST_ARC_FLAG. Index 0 is an unused sentinel. */
  public readonly arcLabels: Uint8Array;

  /** Arc targets: encoded state refs, parallel to `arcLabels`. */
  public readonly arcTargets: Int32Array;

  /** Ref of the root state. */
  public readonly rootRef: number;

  /** UTF-16 code unit of each letter index (position 0 holds the code unit of letter 1). */
  public readonly charCodes: Int32Array;

  /** Letter index of each code unit, 0 when the code unit is not in the alphabet. */
  private readonly letterByCharCode: Uint8Array;

  /** Targets of the root's arcs, indexed by letter — the root is the hottest state. */
  private readonly rootArcs: Int32Array;

  /**
   * Refs that the last three letters of a word lead to, or null until a lookup needs them. In an
   * object of its own, so that a lookup can fill it in even when the Gaddag itself is frozen.
   */
  private readonly lastLetters: { refs: Int32Array | null } = { refs: null };

  /**
   * Builds a minimal GADDAG from a word list (any order, duplicates allowed).
   * Empty words and words longer than {@link MAX_WORD_LENGTH} are skipped.
   * Throws a `TypeError` on a non-string entry and a `RangeError` past
   * {@link MAX_LETTERS} distinct UTF-16 code units, {@link MAX_WORDS} kept words,
   * or 2^30 arcs, the unused sentinel included. On Bun, which allocates no typed
   * array past 4 GiB, distinct states are limited too, to roughly 270 to 750
   * million of them, depending on the words.
   *
   * Builds the minimal automaton of the words themselves first, and then reads
   * all their prefixes backwards at once through it, which visits hardly more
   * states than the result has.
   */
  public static fromArray(words: readonly string[]): Gaddag {
    const scan = scanWords(words);
    const encoded = encodeWords(words, scan);
    return new Gaddag(buildArcs(encoded), scan.charCodes);
  }

  /**
   * Creates a {@link Gaddag} by deserializing the output of {@link Gaddag.serialize}.
   *
   * Zero-copy: when `bytes` is 4-byte aligned, the returned Gaddag reads from the
   * given buffer directly — do not mutate it afterwards.
   *
   * Throws an `Error` naming the failed check when the magic number, byte
   * length, alphabet, root ref, or final arc is malformed. The arcs themselves
   * are trusted — garbage in, garbage out: on bytes not produced by
   * {@link Gaddag.serialize}, this class's lookups terminate but may answer
   * incorrectly, and a traversal you write on top can loop forever on a cycle,
   * overflow the stack on a deep chain, or run practically forever on a small
   * automaton that spells exponentially many words. Call {@link Gaddag.validate}
   * on data you did not serialize yourself — it bounds every traversal, but does
   * not check that lookups agree with each other.
   */
  public static deserialize(bytes: Uint8Array): Gaddag {
    const aligned = alignTo4Bytes(bytes);

    if (aligned.byteLength < HEADER_BYTES) {
      throw invalidData(`truncated header, ${aligned.byteLength} bytes`);
    }

    const header = new Int32Array(aligned.buffer, aligned.byteOffset, 4);
    const letterCount = header[1];
    const arcCount = header[2];
    const rootRef = header[3];

    if (header[0] !== MAGIC) {
      throw invalidData('unexpected magic number');
    }

    if (letterCount < 0 || letterCount > MAX_LETTERS) {
      throw invalidData(`letter count ${letterCount} outside 0..${MAX_LETTERS}`);
    }

    if (arcCount < 1) {
      throw invalidData(`arc count ${arcCount} below 1`);
    }

    const layout = layoutOf(letterCount, arcCount);

    if (aligned.byteLength !== layout.byteLength) {
      throw invalidData(`expected ${layout.byteLength} bytes, got ${aligned.byteLength}`);
    }

    assertRootRef(rootRef, arcCount);
    const { buffer, byteOffset } = aligned;
    const charCodes = new Int32Array(buffer, byteOffset + layout.charCodesOffset, letterCount);
    assertAlphabet(charCodes);
    const arcTargets = new Int32Array(buffer, byteOffset + layout.arcTargetsOffset, arcCount);
    const arcLabels = new Uint8Array(buffer, byteOffset + layout.arcLabelsOffset, arcCount);
    assertStateBoundaries(arcLabels, rootRef);
    return new Gaddag({ arcLabels, arcTargets, rootRef }, charCodes);
  }

  /**
   * Creates a {@link Gaddag} from the output of {@link Gaddag.serializeCompact},
   * by building it again. This takes somewhat less time than
   * {@link Gaddag.fromArray} — still about a second for the largest dictionaries,
   * and more on a slow device — so keep the result, or its
   * {@link Gaddag.serialize} output, rather than call this often.
   *
   * Checks the bytes in full: throws an `Error` naming the failed check when they
   * are malformed, and otherwise returns a Gaddag that passes
   * {@link Gaddag.validate}. A few hundred bytes can spell billions of words, so
   * it also throws when there are more than `maxWords` of them, or when they have
   * more than `maxLetters` letters in total, before it starts to build. While it
   * builds, it throws a `RangeError` once there are more than `maxArcs` arcs, as
   * {@link Gaddag.arcsCount} counts them. Lower all three limits on bytes you did
   * not write: the letters bound the time it takes, and the arcs the memory. Large
   * dictionaries have fewer arcs than letters, but crafted words can take about 30
   * arcs per letter.
   */
  public static deserializeCompact(
    bytes: Uint8Array,
    maxWords: number = MAX_WORDS,
    maxLetters: number = Infinity,
    maxArcs: number = Infinity,
  ): Gaddag {
    const { builder, charCodes } = readCompact(bytes, Math.min(maxWords, MAX_WORDS), maxLetters, maxArcs);
    insertReversedPrefixes(builder);
    return new Gaddag(builder.finish(), charCodes);
  }

  /**
   * Wraps pre-built arcs without any validation — prefer {@link Gaddag.fromArray}
   * and {@link Gaddag.deserialize}. Lookups on invalid arcs terminate but
   * return incorrect results.
   */
  constructor(arcs: GaddagArcs, charCodes: Int32Array) {
    const { arcLabels, arcTargets, rootRef } = arcs;
    this.arcLabels = arcLabels;
    this.arcTargets = arcTargets;
    this.rootRef = rootRef;
    this.charCodes = charCodes;
    this.letterByCharCode = mapCharCodesToLetters(charCodes);
    this.rootArcs = new Int32Array(MAX_LETTERS + 1);
    copyTargets(arcs, rootRef, this.rootArcs, 0);
  }

  /**
   * Serializes the automaton into the compact binary format read by
   * {@link Gaddag.deserialize}. The returned bytes are freshly allocated
   * and 4-byte aligned.
   *
   * Multi-byte fields use the platform's native byte order — little-endian on
   * all mainstream JavaScript engines. {@link Gaddag.deserialize} rejects
   * opposite-endian data through its magic-number check.
   *
   * Throws a `RangeError` on Bun past about 859 million arcs, whose bytes would
   * exceed the 4 GiB it can allocate.
   */
  public serialize(): Uint8Array<ArrayBuffer> {
    const letterCount = this.charCodes.length;
    const arcCount = this.arcTargets.length;
    const layout = layoutOf(letterCount, arcCount);
    const bytes = new Uint8Array(layout.byteLength);
    const header = new Int32Array(bytes.buffer, 0, 4);
    header[0] = MAGIC;
    header[1] = letterCount;
    header[2] = arcCount;
    header[3] = this.rootRef;
    new Int32Array(bytes.buffer, layout.charCodesOffset, letterCount).set(this.charCodes);
    new Int32Array(bytes.buffer, layout.arcTargetsOffset, arcCount).set(this.arcTargets);
    bytes.set(this.arcLabels, layout.arcLabelsOffset);
    return bytes;
  }

  /**
   * Serializes the dictionary into the smallest format there is here, for sending
   * it over a network. Compressing it is up to the caller: gzipped, real
   * dictionaries take 5 to 13% of what gzipped {@link Gaddag.serialize} output does.
   * {@link Gaddag.deserializeCompact} reads it, but has to build the automaton
   * again, while {@link Gaddag.deserialize} is instant.
   *
   * The same words give the same bytes, on every platform. Expects an automaton
   * from {@link Gaddag.fromArray} or {@link Gaddag.deserializeCompact}, or one
   * read back from its {@link Gaddag.serialize} output. Passing
   * {@link Gaddag.validate} is not enough: it does not check that the splits of a
   * word agree, and this reads only the splits after the first letter, so a word
   * without one would be left out. It also accepts more words than
   * {@link MAX_WORDS}, which {@link Gaddag.deserializeCompact} rejects.
   */
  public serializeCompact(): Uint8Array<ArrayBuffer> {
    return writeCompact(this);
  }

  /**
   * Checks in one pass over the arcs that they describe a well-formed automaton
   * within the limits of {@link Gaddag.fromArray}: the unused sentinel at index 0
   * is zero, no label sets a reserved bit, every letter is in the alphabet, the
   * arcs of each state ascend by letter, every arc leads somewhere, every target
   * points at the start of a state that lies before the state owning the arc —
   * which rules out cycles — no separator arc leads straight to a word end, no
   * path crosses the separator twice or spells more than
   * {@link MAX_WORD_LENGTH} letters, and no state spells more than
   * {@link MAX_WORDS} × {@link MAX_WORD_LENGTH} sequences, the most a word list
   * can. The alphabet and the root ref are checked the way
   * {@link Gaddag.deserialize} checks them, and the root may not have a
   * separator arc. Throws an `Error` naming the first violation. Costs about
   * 10 milliseconds and 5 MB of scratch memory per million arcs.
   *
   * A traversal of a validated automaton terminates and goes at most
   * {@link MAX_WORD_LENGTH} + 1 arcs deep. One that visits every path can
   * still meet as many sequences as the largest dictionary `fromArray`
   * accepts — about 2.1 billion, spelled by a few hundred bytes — so on bytes
   * you did not write, give it a work budget.
   */
  public validate(): void {
    const { arcLabels, arcTargets, charCodes, rootRef } = this;
    const arcCount = arcTargets.length;

    if (arcLabels.length !== arcCount) {
      throw invalidData(`${arcLabels.length} arc labels for ${arcCount} arc targets`);
    }

    if (arcCount < 1) {
      throw invalidData(`arc count ${arcCount} below 1`);
    }

    assertRootRef(rootRef, arcCount);
    assertAlphabet(charCodes);
    assertStateBoundaries(arcLabels, rootRef);
    assertSentinel(arcLabels, arcTargets);
    assertRootHasNoSeparatorArc(arcLabels, rootRef);
    assertArcs(arcLabels, arcTargets, charCodes.length);
  }

  /** Returns whether `word` is in the dictionary. The empty string never is. */
  public has(word: string): boolean {
    if (word.length === 0) {
      return false;
    }

    return (this.findReversedRef(word) & 1) === 1;
  }

  /**
   * Returns whether any word in the dictionary starts with `prefix`.
   * The empty prefix matches exactly when the root state has any arcs — for an
   * automaton built from a word list, when the dictionary is non-empty.
   */
  public hasPrefix(prefix: string): boolean {
    if (prefix.length === 0) {
      return this.rootRef !== 0;
    }

    const ref = this.findReversedRef(prefix);
    return (ref & 1) === 1 || this.getArc(ref, SEPARATOR) !== 0;
  }

  /** Walks `word` right-to-left from the root; returns the reached ref, or 0 when there is no such path. */
  private findReversedRef(word: string): number {
    let ref = this.rootRef;
    let index = word.length - 1;

    if (index >= 2) {
      const size = this.charCodes.length + 1;
      const pair = this.letterAt(word, index) * size + this.letterAt(word, index - 1);
      const refs = this.lastLetters.refs ?? this.buildLastLettersRefs();
      ref = refs[pair * size + this.letterAt(word, index - 2)];
      index -= 3;
    }

    for (; index >= 0 && ref !== 0; --index) {
      const letter = this.letterAt(word, index);
      ref = letter === 0 ? 0 : this.getArc(ref, letter);
    }

    return ref;
  }

  /**
   * Returns the letter index of the code unit at `index`, or 0 when it is not in
   * the alphabet. On Node.js, `hasPrefix` of a few letters takes up to twice as long
   * with this written out in {@link findReversedRef}.
   */
  private letterAt(word: string, index: number): number {
    const letters = this.letterByCharCode;
    const charCode = word.charCodeAt(index);
    return charCode < letters.length ? letters[charCode] : 0;
  }

  /**
   * Builds the table of refs that the last three letters of a word lead to,
   * indexed by `(last * size + second to last) * size + third to last`. Entries of
   * letter 0 stay 0, so letters outside the alphabet need no check.
   */
  private buildLastLettersRefs(): Int32Array {
    // No arc holds a letter past MAX_LETTERS, though the constructor accepts an alphabet with more.
    const size = Math.min(this.charCodes.length, MAX_LETTERS) + 1;
    const refs = new Int32Array(size ** 3);
    const pairRefs = new Int32Array(size);

    for (let last = 1; last < size; ++last) {
      pairRefs.fill(0);
      copyTargets(this, this.rootArcs[last], pairRefs, 0);

      for (let secondToLast = 1; secondToLast < size; ++secondToLast) {
        const offset = (last * size + secondToLast) * size;
        copyTargets(this, pairRefs[secondToLast], refs, offset);
        refs[offset + SEPARATOR] = 0;
      }
    }

    this.lastLetters.refs = refs;
    return refs;
  }

  /**
   * Follows the arc labeled with `letter` from the state `ref` points at.
   * Returns the target ref, or 0 when there is no such arc.
   *
   * The root — the hottest state in move generation — is answered from a
   * per-letter table. Any other state's arcs are sorted by letter, so the scan
   * stops as soon as it passes the wanted letter. The scan also stops after as
   * many arcs as a state can have, so that corrupted data cannot make it crawl
   * through the whole array.
   */
  public getArc(ref: number, letter: number): number {
    if (ref === this.rootRef) {
      // A letter outside 0..63 reads `undefined` from the table.
      return this.rootArcs[letter] ?? 0;
    }

    const labels = this.arcLabels;
    let index = ref >>> 1;

    if (index === 0) {
      return 0;
    }

    const end = Math.min(index + LOCAL_MAX_ARCS_PER_STATE, labels.length);

    for (; index < end; ++index) {
      const label = labels[index];

      // LAST_ARC_FLAG puts the last label above every letter, so this also stops at the end of the state.
      if (label >= letter) {
        return (label & LOCAL_LETTER_MASK) === letter ? this.arcTargets[index] : 0;
      }
    }

    return 0;
  }

  /**
   * Maps a UTF-16 code unit to its letter index, or -1 when `charCode` is not an integer or not in
   * the alphabet — -1 rather than 0, because 0 is the separator, a valid {@link getArc} input.
   */
  public getLetter(charCode: number): number {
    const letters = this.letterByCharCode;
    // A non-integer index reads `undefined` from the typed array.
    const letter = charCode >= 0 && charCode < letters.length ? (letters[charCode] ?? 0) : 0;
    return letter === 0 ? -1 : letter;
  }

  /** Number of arcs in the automaton — the backing arrays additionally hold an unused sentinel at index 0. */
  public get arcsCount(): number {
    return this.arcTargets.length - 1;
  }
}

/**
 * Copies the targets of the arcs of the state `ref` points at to `table`, each to `offset` plus its letter.
 * Capped like the scan in {@link Gaddag.getArc}, for the same reason.
 */
function copyTargets({ arcLabels, arcTargets }: GaddagArcs, ref: number, table: Int32Array, offset: number): void {
  let index = ref >>> 1;

  if (index === 0) {
    return;
  }

  const end = Math.min(index + MAX_ARCS_PER_STATE, arcLabels.length);

  for (; index < end; ++index) {
    const label = arcLabels[index];
    table[offset + (label & LETTER_MASK)] = arcTargets[index];

    if (label >= LAST_ARC_FLAG) {
      return;
    }
  }
}

/**
 * Int32Array views need a 4-byte aligned offset; a view that lacks one is copied into a fresh buffer.
 * Not by `Uint8Array.from`, which on Bun takes hundreds of times longer to copy a Node.js `Buffer`.
 */
function alignTo4Bytes(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset % 4 === 0 ? bytes : new Uint8Array(bytes);
}

/** Byte offsets of the serialized sections — the layout documented on {@link MAGIC}. */
function layoutOf(letterCount: number, arcCount: number) {
  const charCodesOffset = HEADER_BYTES;
  const arcTargetsOffset = charCodesOffset + 4 * letterCount;
  const arcLabelsOffset = arcTargetsOffset + 4 * arcCount;
  const byteLength = arcLabelsOffset + arcCount;
  return { charCodesOffset, arcTargetsOffset, arcLabelsOffset, byteLength };
}

/**
 * The root is never a word end — empty words are skipped — so a set word-end bit on the root ref means corruption.
 * A ref outside Int32 — reachable through the constructor only — would slip past the bit checks below, which
 * coerce it: `NaN`, `0.5` and `2 ** 32` all read as arc index 0.
 */
function assertRootRef(rootRef: number, arcCount: number): void {
  if ((rootRef | 0) !== rootRef) {
    throw invalidData(`root ref ${rootRef} is not a 32-bit integer`);
  }

  if (rootRef < 0) {
    throw invalidData(`negative root ref ${rootRef}`);
  }

  if ((rootRef & 1) === 1) {
    throw invalidData('root ref marks a word end');
  }

  if (rootRef >>> 1 >= arcCount) {
    throw invalidData(`root ref ${rootRef} points past the ${arcCount} arcs`);
  }
}

/**
 * Every arc scan stops at the last arc of its state, so a terminated final
 * arc is what keeps scans from running past the end of the array. An empty
 * dictionary has no arcs at all — only the unused sentinel at index 0.
 *
 * A state starts at index 1 or right after a LAST-flagged arc — a root ref
 * pointing mid-state would silently drop the root arcs in front of it.
 */
function assertStateBoundaries(arcLabels: Uint8Array, rootRef: number): void {
  const arcCount = arcLabels.length;

  if (arcCount > 1 && arcLabels[arcCount - 1] < LAST_ARC_FLAG) {
    throw invalidData('final arc does not terminate its state');
  }

  const rootArcIndex = rootRef >>> 1;

  if (rootArcIndex > 1 && arcLabels[rootArcIndex - 1] < LAST_ARC_FLAG) {
    throw invalidData('root ref points into the middle of a state');
  }
}

/** Nothing reads the sentinel at index 0, so only this check keeps stray data out of it. */
function assertSentinel(arcLabels: Uint8Array, arcTargets: Int32Array): void {
  if (arcLabels[0] !== 0 || arcTargets[0] !== 0) {
    throw invalidData('unused sentinel at index 0 is not zero');
  }
}

/** Bit of a state's shape marking a separator somewhere below it; the height takes the 7 bits under it. */
const SEPARATOR_BELOW_FLAG = 128;

const HEIGHT_MASK = 127;

/** Label bits that are neither the letter nor LAST_ARC_FLAG — the builder never sets them. */
const RESERVED_LABEL_BITS = 0xff & ~(LETTER_MASK | LAST_ARC_FLAG);

/**
 * Labels may set only the letter bits and LAST_ARC_FLAG, because any other bit
 * would put a label above every letter, and so end a `getArc` scan before the
 * arcs behind it. States the root does not reach are accepted. Letters must be
 * in the alphabet and ascend within a state, or `getArc` scans stop at the
 * wrong arc. Every target must lead somewhere — ref 0 is "no such state" — and
 * point at the start of a state that precedes the state owning the arc — the
 * order the builder appends states in — which rules out cycles. A separator
 * stands in front of a non-empty suffix, so its target is never a word end —
 * or `hasPrefix` would answer true for a prefix of no word.
 *
 * That order also lets one pass measure every state from the states below it:
 * its height (the most letters on a path below it, not counting the
 * separator), the sequences it spells, and whether a separator lies below it.
 * Each is capped at what a word list can produce, and every path ends in a
 * final state — the only arcless target is ref 1 — so the caps bound the work
 * of any traversal.
 */
function assertArcs(arcLabels: Uint8Array, arcTargets: Int32Array, letterCount: number): void {
  const arcCount = arcLabels.length;
  /**
   * Measures of each finished state, indexed by its first arc: its shape — its
   * height, with SEPARATOR_BELOW_FLAG packed in to save a random read per arc —
   * and the count of sequences it spells. Every state has a letter or a
   * separator below it, so its shape is never 0. Index 0 is the arcless leaf,
   * which measures 0 on both.
   */
  const shapes = new Uint8Array(arcCount);
  const sequenceCounts = new Uint32Array(arcCount);
  let stateStart = 1;
  let previousLetter = -1;
  let height = 0;
  let sequenceCount = 0;
  let separatorBelow = 0;

  for (let index = 1; index < arcCount; ++index) {
    const label = arcLabels[index];
    const letter = label & LETTER_MASK;
    const target = arcTargets[index];

    if ((label & RESERVED_LABEL_BITS) !== 0) {
      throw invalidData(`arc ${index} sets reserved label bits`);
    }

    if (letter > letterCount) {
      throw invalidData(`arc ${index} has letter ${letter}, outside the ${letterCount}-letter alphabet`);
    }

    if (letter <= previousLetter) {
      throw invalidData(`arc ${index} breaks the letter order of its state`);
    }

    if (target === 0) {
      throw invalidData(`arc ${index} leads nowhere`);
    }

    const targetIndex = target >>> 1;

    if (targetIndex >= stateStart) {
      throw invalidData(`arc ${index} targets ref ${target}, which does not precede its own state`);
    }

    const targetShape = shapes[targetIndex];

    // Every index before stateStart belongs to a finished state, so a 0 shape there is mid-state.
    if (targetIndex !== 0 && targetShape === 0) {
      throw invalidData(`arc ${index} targets the middle of a state`);
    }

    const targetSeparatorBelow = targetShape & SEPARATOR_BELOW_FLAG;

    if (letter === SEPARATOR) {
      if ((target & 1) === 1) {
        throw invalidData(`arc ${index} is a separator leading straight to a word end`);
      }

      if (targetSeparatorBelow !== 0) {
        throw invalidData(`arc ${index} is a separator on a path that crosses another separator`);
      }

      separatorBelow = SEPARATOR_BELOW_FLAG;
    }

    separatorBelow |= targetSeparatorBelow;
    height = Math.max(height, (targetShape & HEIGHT_MASK) + (letter === SEPARATOR ? 0 : 1));
    // At most 64 arcs of at most MAX_SEQUENCES + 1 each, so the sum stays exact.
    sequenceCount += (target & 1) + sequenceCounts[targetIndex];

    if (label >= LAST_ARC_FLAG) {
      if (height > MAX_WORD_LENGTH) {
        throw invalidData(
          `state at arc ${stateStart} spells ${height} letters on one path, more than the ${MAX_WORD_LENGTH} of the longest word`,
        );
      }

      if (sequenceCount > MAX_SEQUENCES) {
        throw invalidData(
          `state at arc ${stateStart} spells ${sequenceCount} sequences, more than the ${MAX_SEQUENCES} of the largest word list`,
        );
      }

      shapes[stateStart] = height | separatorBelow;
      sequenceCounts[stateStart] = sequenceCount;
      stateStart = index + 1;
      previousLetter = -1;
      height = 0;
      sequenceCount = 0;
      separatorBelow = 0;
    } else {
      previousLetter = letter;
    }
  }
}

/**
 * A separator right after the root would spell an empty prefix. Arcs ascend by
 * letter and the separator is letter 0, so it can only be the root's first arc.
 */
function assertRootHasNoSeparatorArc(arcLabels: Uint8Array, rootRef: number): void {
  const rootArcIndex = rootRef >>> 1;

  if (rootArcIndex !== 0 && (arcLabels[rootArcIndex] & LETTER_MASK) === SEPARATOR) {
    throw invalidData('root state has a separator arc');
  }
}
