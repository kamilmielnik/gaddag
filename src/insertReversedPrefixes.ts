import { type Builder } from './buildGaddag.ts';
import { MAX_ARCS_PER_STATE, MAX_WORD_LENGTH, SEPARATOR } from './constants.ts';
import { MAX_PAIRS_PER_SET, PairSets } from './PairSets.ts';
import { type ArcList } from './types.ts';

/** First arc of the root in an {@link ArcList}. */
const ROOT = 0;

/** Letters a bitwise operation can mark at once. Two such halves hold every letter. */
const LETTERS_PER_HALF = 32;

/** Ref of a word end without arcs. */
const WORD_END_REF = 1;

/**
 * Turns the automaton of the words themselves into their GADDAG: replaces the
 * root of the builder with one that spells every distinct prefix reversed, with
 * a separator arc to the state the prefix leads to. Freezes all but that root.
 */
export function insertReversedPrefixes(builder: Builder): void {
  const arcs = builder.listArcs();
  builder.restart();
  new PrefixInserter(builder, arcs).insert(arcs);
}

/**
 * Reads all the prefixes backwards at once, instead of one after another.
 *
 * Take the last letters of a prefix. They lead through the automaton of the
 * words from some states to others, so they stand for a set of pairs: the state
 * a path spelling them starts at, and the ref it ends at. The next letter back
 * follows the arcs into the starting states, and a pair that starts at the root
 * is a complete prefix, whose separator arc leads to where the pair ends.
 *
 * What may precede those letters depends on their set alone. Moreover, unequal
 * sets make unequal states: the automaton is deterministic, so no string leads
 * to two states, and each pair completes prefixes that no other one does. The
 * only exception is whether the letters are a word themselves, which is not kept
 * in a state but in the refs to it, so {@link insertSet} takes it out of the set.
 * Thus a set met before is a state built before, and everything that would be
 * inserted below it is skipped. In dictionaries, that is most of it.
 */
class PrefixInserter {
  private readonly builder: Builder;
  private readonly sets = new PairSets();

  // Arcs into each state, ascending by letter. Those of the state with its first arc at `index` start at
  // `incomingOffsets[index]`, and end where the next ones start.
  private readonly incomingOffsets: Int32Array;
  private readonly incomingLetters: Uint8Array;
  /** First arc of the state each arc leaves. */
  private readonly incomingSources: Int32Array;

  /**
   * Stack of the sets yet to be inserted. A set makes room for the ones that
   * follow from it, so no two sets here share a prefix, and the stack takes no
   * more pairs than twice the distinct prefixes.
   */
  private pairStates: Int32Array;
  private pairEnds: Int32Array;

  /** Row of counters for each depth, by letter: first the sizes of the sets behind the letters, then their positions. */
  private readonly groups = new Int32Array((MAX_WORD_LENGTH + 1) * MAX_ARCS_PER_STATE);

  constructor(builder: Builder, arcs: ArcList) {
    const { letters, sources, targets } = arcs;
    const arcsCount = letters.length;
    const offsets = new Int32Array(builder.arcsEnd + 1);

    for (let arc = 0; arc < arcsCount; ++arc) {
      ++offsets[targets[arc] >>> 1];
    }

    for (let index = 1; index < offsets.length; ++index) {
      offsets[index] += offsets[index - 1];
    }

    const order = orderByLetter(letters);
    this.incomingLetters = new Uint8Array(arcsCount);
    this.incomingSources = new Int32Array(arcsCount);

    // Goes backwards from the end of each state's arcs, which leaves the offsets at their starts.
    for (let index = arcsCount - 1; index >= 0; --index) {
      const arc = order[index];
      const target = targets[arc] >>> 1;
      --offsets[target];
      this.incomingLetters[offsets[target]] = letters[arc];
      this.incomingSources[offsets[target]] = sources[arc];
    }

    this.builder = builder;
    this.incomingOffsets = offsets;
    this.pairStates = new Int32Array(2 * arcsCount);
    this.pairEnds = new Int32Array(2 * arcsCount);
  }

  /** Every arc is a path that spells one letter, so the arcs themselves make up the sets of one letter. */
  public insert({ letters, sources, targets }: ArcList): void {
    const { groups, pairEnds, pairStates } = this;
    let lowLetters = 0;
    let highLetters = 0;

    for (let arc = 0; arc < letters.length; ++arc) {
      const letter = letters[arc];
      ++groups[letter];
      lowLetters |= letter < LETTERS_PER_HALF ? 1 << letter : 0;
      highLetters |= letter < LETTERS_PER_HALF ? 0 : 1 << letter;
    }

    this.placeGroups(0, lowLetters, highLetters);

    for (let arc = 0; arc < letters.length; ++arc) {
      const position = --groups[letters[arc]];
      pairStates[position] = sources[arc];
      pairEnds[position] = targets[arc];
    }

    this.insertGroups(0, 0, letters.length, lowLetters, highLetters);
  }

  /** Inserts the sets that follow from the set at `low..high`, which `depth` letters lead to, in its place. */
  private insertLonger(depth: number, low: number, high: number): void {
    if (high - low === 1) {
      this.insertLongerThanPair(depth, low);
      return;
    }

    const { groups, incomingLetters, incomingOffsets, incomingSources } = this;
    const row = depth * MAX_ARCS_PER_STATE;
    let count = 0;
    let lowLetters = 0;
    let highLetters = 0;

    for (let index = low; index < high; ++index) {
      const state = this.pairStates[index];

      if (state === ROOT) {
        this.builder.link(depth, SEPARATOR, this.pairEnds[index]);
        continue;
      }

      const incomingEnd = incomingOffsets[state + 1];

      for (let incoming = incomingOffsets[state]; incoming < incomingEnd; ++incoming) {
        const letter = incomingLetters[incoming];
        ++groups[row + letter];
        lowLetters |= letter < LETTERS_PER_HALF ? 1 << letter : 0;
        highLetters |= letter < LETTERS_PER_HALF ? 0 : 1 << letter;
      }

      count += incomingEnd - incomingOffsets[state];
    }

    this.reserve(high + count);
    this.placeGroups(row, lowLetters, highLetters);
    const { pairEnds, pairStates } = this;

    for (let index = low; index < high; ++index) {
      const state = pairStates[index];

      if (state === ROOT) {
        continue;
      }

      const end = pairEnds[index];
      const incomingEnd = incomingOffsets[state + 1];

      for (let incoming = incomingOffsets[state]; incoming < incomingEnd; ++incoming) {
        const position = high + --groups[row + incomingLetters[incoming]];
        pairStates[position] = incomingSources[incoming];
        pairEnds[position] = end;
      }
    }

    pairStates.copyWithin(low, high, high + count);
    pairEnds.copyWithin(low, high, high + count);
    this.insertGroups(depth, low, count, lowLetters, highLetters);
  }

  /** Does the same for a set of one pair, as most are. Its arcs are in groups already. */
  private insertLongerThanPair(depth: number, low: number): void {
    const { incomingLetters, incomingOffsets, incomingSources } = this;
    const state = this.pairStates[low];
    const end = this.pairEnds[low];

    if (state === ROOT) {
      this.builder.link(depth, SEPARATOR, end);
      return;
    }

    const incomingEnd = incomingOffsets[state + 1];

    for (let groupStart = incomingOffsets[state]; groupStart < incomingEnd;) {
      const letter = incomingLetters[groupStart];
      let groupEnd = groupStart + 1;

      while (groupEnd < incomingEnd && incomingLetters[groupEnd] === letter) {
        ++groupEnd;
      }

      const count = groupEnd - groupStart;
      this.reserve(low + count);
      const { pairEnds, pairStates } = this;

      for (let index = 0; index < count; ++index) {
        pairStates[low + index] = incomingSources[groupStart + index];
        pairEnds[low + index] = end;
      }

      this.insertSet(depth, letter, low, low + count);
      groupStart = groupEnd;
    }
  }

  private reserve(length: number): void {
    if (length > this.pairStates.length) {
      this.pairStates = extendTo(this.pairStates, 2 * length);
      this.pairEnds = extendTo(this.pairEnds, 2 * length);
    }
  }

  /**
   * Turns the sizes in a row of groups into their ends. The first letter goes last, on top of the stack.
   * The letters are bits of the two masks, because most sets have but a few, and going through all takes longer.
   */
  private placeGroups(row: number, lowLetters: number, highLetters: number): void {
    const position = this.placeHalf(row + LETTERS_PER_HALF, highLetters, 0);
    this.placeHalf(row, lowLetters, position);
  }

  private placeHalf(row: number, letters: number, start: number): number {
    const { groups } = this;
    let position = start;

    for (let rest = letters; rest !== 0;) {
      const letter = 31 - Math.clz32(rest);
      rest ^= 1 << letter;
      position += groups[row + letter];
      groups[row + letter] = position;
    }

    return position;
  }

  /** Inserts the sets in the `count` pairs from `low` on, from the top of the stack down. */
  private insertGroups(depth: number, low: number, count: number, lowLetters: number, highLetters: number): void {
    const high = this.insertHalf(depth, 0, lowLetters, low, low + count);
    this.insertHalf(depth, LETTERS_PER_HALF, highLetters, low, high);
  }

  /** Inserts the sets behind the letters that are bits of a mask, bit 0 being `firstLetter`. Returns where they start. */
  private insertHalf(depth: number, firstLetter: number, letters: number, low: number, end: number): number {
    const { groups } = this;
    const row = depth * MAX_ARCS_PER_STATE;
    let high = end;

    for (let rest = letters; rest !== 0; rest &= rest - 1) {
      const letter = firstLetter + 31 - Math.clz32(rest & -rest);
      const start = low + groups[row + letter];
      groups[row + letter] = 0;
      this.insertSet(depth, letter, start, high);
      high = start;
    }

    return high;
  }

  /** Adds an arc from the state at `depth` to the state of the set at `low..high`. */
  private insertSet(depth: number, letter: number, low: number, high: number): void {
    const { builder, pairEnds, pairStates, sets } = this;
    let end = high;
    let isWordEnd = 0;

    for (let index = low; index < high; ++index) {
      if (pairStates[index] !== ROOT) {
        continue;
      }

      isWordEnd = pairEnds[index] & 1;

      if (pairEnds[index] === WORD_END_REF) {
        // Nothing follows that word, so there is nothing else to the pair.
        --end;
        pairStates[index] = pairStates[end];
        pairEnds[index] = pairEnds[end];
      } else {
        pairEnds[index] -= isWordEnd;
      }

      // No other pair starts at the root, because the letters lead from there to one state only.
      break;
    }

    if (low === end) {
      builder.link(depth, letter, WORD_END_REF);
      return;
    }

    if (end - low > MAX_PAIRS_PER_SET) {
      this.insertState(depth, letter, low, end, isWordEnd);
      builder.freeze(depth + 1);
      return;
    }

    this.sortPairs(low, end);
    const set = sets.add(pairStates, pairEnds, low, end);
    // The automaton has no cycles, so a set never follows from itself, and any set met again has its ref.
    const knownRef = sets.getRef(set);

    if (knownRef !== 0) {
      builder.link(depth, letter, knownRef | isWordEnd);
      return;
    }

    const isUnique = this.hasSeparatorBelow(low, end);
    this.insertState(depth, letter, low, end, isWordEnd);
    const ref = isUnique ? builder.append(depth + 1) : builder.freeze(depth + 1);
    sets.setRef(set, ref & ~1);
  }

  /** Small sets are sorted, so that the same pairs always come in the same order. */
  private sortPairs(low: number, high: number): void {
    const { pairEnds, pairStates } = this;

    for (let index = low + 1; index < high; ++index) {
      const state = pairStates[index];
      const end = pairEnds[index];
      let position = index - 1;

      while (position >= low && pairStates[position] > state) {
        pairStates[position + 1] = pairStates[position];
        pairEnds[position + 1] = pairEnds[position];
        --position;
      }

      pairStates[position + 1] = state;
      pairEnds[position + 1] = end;
    }
  }

  /**
   * Every pair completes a prefix, and a separator follows it if the pair ends at a state with arcs. The states of the
   * words have no separator below, so a state that has one can only equal the state of the same set.
   */
  private hasSeparatorBelow(low: number, high: number): boolean {
    for (let index = low; index < high; ++index) {
      if (this.pairEnds[index] !== WORD_END_REF) {
        return true;
      }
    }

    return false;
  }

  private insertState(depth: number, letter: number, low: number, high: number, isWordEnd: number): void {
    this.builder.extend(depth, letter);

    if (isWordEnd === 1) {
      this.builder.accept(depth + 1);
    }

    this.insertLonger(depth + 1, low, high);
  }
}

/** Returns the indices of the letters in ascending order of letters. */
function orderByLetter(letters: Uint8Array): Int32Array {
  const positions = new Int32Array(MAX_ARCS_PER_STATE + 1);

  for (let index = 0; index < letters.length; ++index) {
    ++positions[letters[index] + 1];
  }

  for (let letter = 1; letter < positions.length; ++letter) {
    positions[letter] += positions[letter - 1];
  }

  const order = new Int32Array(letters.length);

  for (let index = 0; index < letters.length; ++index) {
    order[positions[letters[index]]++] = index;
  }

  return order;
}

function extendTo(array: Int32Array, length: number): Int32Array {
  const extended = new Int32Array(length);
  extended.set(array);
  return extended;
}
