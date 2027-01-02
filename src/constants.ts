/** Letter index reserved for the GADDAG separator (◇). */
export const SEPARATOR = 0;

/** Letters are stored on 6 bits (1..63); 0 is the separator. */
export const MAX_LETTERS = 63;

/** Longer words are skipped — no board fits them anyway. */
export const MAX_WORD_LENGTH = 63;

/**
 * Maximum number of words (2^25): even if all of them are {@link MAX_WORD_LENGTH}
 * letters long, a position among their letters fits in an Int32.
 * `Gaddag.fromArray` throws a `RangeError` when more words remain after skipping
 * empty and overlong ones.
 */
export const MAX_WORDS = 33_554_432;

/** A state has at most one arc per letter, plus one for the separator. */
export const MAX_ARCS_PER_STATE = MAX_LETTERS + 1;

/** A word contributes one GADDAG sequence per letter, so no word list spells more sequences than this. */
export const MAX_SEQUENCES = MAX_WORDS * MAX_WORD_LENGTH;

/** Arc label bit marking the last arc of a state. */
export const LAST_ARC_FLAG = 128;

/** Mask extracting the letter from an arc label. */
export const LETTER_MASK = 63;

/**
 * "GDG1" magic number opening the binary serialization format. It doubles as the
 * format version — a breaking format change bumps it, which makes
 * `Gaddag.deserialize` reject data written by older versions.
 *
 * The full format, in the platform's native byte order (little-endian on all
 * mainstream engines):
 *
 * | Field        | Type                 | Content                                                             |
 * | ------------ | -------------------- | ------------------------------------------------------------------- |
 * | header       | 4 × Int32            | magic, letter count, arc count, root ref                            |
 * | `charCodes`  | letter count × Int32 | UTF-16 code unit per letter, strictly ascending                     |
 * | `arcTargets` | arc count × Int32    | target state ref per arc                                            |
 * | `arcLabels`  | arc count × Uint8    | letter index per arc, `LAST_ARC_FLAG` on the last arc of each state |
 *
 * The arc count includes the unused sentinel at index 0 of the arc arrays, so
 * it is one greater than `Gaddag.arcsCount`. The sentinel is 0 in both arrays.
 */
export const MAGIC = 0x31474447;

/** Byte size of the serialization header: magic, letter count, arc count, root ref. */
export const HEADER_BYTES = 16;

/**
 * "GDC1" magic number opening the compact format, and its version, like {@link MAGIC}.
 *
 * The format holds the minimal automaton of the words themselves, from which
 * `Gaddag.deserializeCompact` builds the GADDAG. Its multi-byte fields are
 * little-endian on every platform:
 *
 * | Field       | Type                  | Content                                                                          |
 * | ----------- | --------------------- | -------------------------------------------------------------------------------- |
 * | header      | 3 × Uint32            | magic, letter count, arc count                                                   |
 * | `charCodes` | letter count × Uint16 | UTF-16 code unit per letter, strictly ascending                                  |
 * | labels      | arc count × Uint8     | letter index per arc, 64 when it completes a word, 128 on the last of its state  |
 * | targets     | arc count × varint    | 0: nothing follows, 1: a new state, `n` + 1: the `n`th state                     |
 *
 * The arcs start with those of the root. The arcs of a new state come right
 * after the arc that leads to it, and before the next arc of the state that arc
 * belongs to. States are numbered from 1 in the order their last arcs end in. A
 * varint takes 7 bits per byte, lowest first, with 128 on every byte but the last.
 */
export const COMPACT_MAGIC = 0x31434447;

/** Byte size of the compact format's header: magic, letter count, arc count. */
export const COMPACT_HEADER_BYTES = 12;

/**
 * "GDB1" magic number opening the output of `packGaddag`, and its version, like {@link MAGIC}.
 *
 * The format is an array of Int32 in the platform's native byte order, which
 * `BitmapGaddag` reads in place:
 *
 * | Field       | Type                 | Content                                         |
 * | ----------- | -------------------- | ----------------------------------------------- |
 * | header      | 4 × Int32            | magic, letter count, length of states, root ref |
 * | `charCodes` | letter count × Int32 | UTF-16 code unit per letter, strictly ascending |
 * | `states`    | length × Int32       | an unused 0, and then the states                |
 *
 * Each state takes 2 Int32 with the letters of its arcs as bits, 0..31 and then
 * 32..63, followed by the target state ref of each of these arcs, from the lowest
 * letter. Letter 0 is the separator. A state ref is `(index << 1) | isWordEnd`,
 * where `index` is where the state starts in `states`, or 0 when it has no arcs.
 * States are ordered breadth-first from the root.
 */
export const BITMAP_MAGIC = 0x31424447;

/** Length of the bitmap format's header in Int32: magic, letter count, length of states, root ref. */
export const BITMAP_HEADER_LENGTH = 4;

/** Maximum length of the bitmap format's states (2^31 - 1): the header keeps it in an Int32. */
export const MAX_STATES_LENGTH = 2_147_483_647;

/** Char codes are UTF-16 code units, so no alphabet entry can exceed this. */
export const MAX_CHAR_CODE = 0xffff;
