/** Letters of a word list, indexed 1..63 in ascending code-unit order (0 is the separator). */
export interface Alphabet {
  charCodes: Int32Array;
  /**
   * Letter index of each UTF-16 code unit, 0 when the code unit is not in the alphabet. The table
   * ends at the alphabet's largest code unit, so a read past its length yields `undefined` rather
   * than 0 — compare against the length first. 0 is also the separator's letter index, so do not
   * pass misses on to `Gaddag.getArc` — `Gaddag.getLetter` answers -1 for them instead.
   */
  letterByCharCode: Uint8Array;
}

/** {@link Alphabet} of a word list plus the sizes of the words a Gaddag keeps (non-empty, within length limits). */
export interface WordListScan extends Alphabet {
  /** Total letters across kept words — one GADDAG sequence per letter. */
  itemsCount: number;
  /** Number of kept words. */
  wordsCount: number;
}

/** A word list flattened into letter indices: word `i` spans `wordBytes[wordOffsets[i]..wordOffsets[i + 1])`. */
export interface EncodedWords {
  wordBytes: Uint8Array;
  /** One offset per word plus a final entry holding the total letter count. */
  wordOffsets: Int32Array;
}

/** Arcs of an automaton under construction, parallel arrays in no particular order. */
export interface ArcList {
  letters: Uint8Array;
  /** First arc of the state each arc leaves. */
  sources: Int32Array;
  /** Ref of the state each arc leads to. */
  targets: Int32Array;
}

/** Arcs of a built automaton, as consumed by the `Gaddag` constructor. */
export interface GaddagArcs {
  arcLabels: Uint8Array;
  arcTargets: Int32Array;
  rootRef: number;
}
