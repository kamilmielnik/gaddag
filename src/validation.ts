import { MAX_CHAR_CODE, MAX_LETTERS, MAX_STATES_LENGTH } from './constants.ts';

/**
 * Char codes must be ascending UTF-16 code units — an unchecked huge value
 * would make the constructor allocate a code-unit table of that size.
 */
export function assertAlphabet(charCodes: Int32Array): void {
  if (charCodes.length > MAX_LETTERS) {
    throw invalidData(`letter count ${charCodes.length} outside 0..${MAX_LETTERS}`);
  }

  let previousCharCode = -1;

  for (let index = 0; index < charCodes.length; ++index) {
    const charCode = charCodes[index];

    if (charCode <= previousCharCode || charCode > MAX_CHAR_CODE) {
      throw invalidData(`char code ${charCode} at ${index} is not an ascending UTF-16 code unit`);
    }

    previousCharCode = charCode;
  }
}

/** Past this, the indices of states and their length wrap around in the Int32 that hold them. */
export function assertStatesLength(length: number): void {
  if (length > MAX_STATES_LENGTH) {
    throw new RangeError(`BitmapGaddag supports states of up to ${MAX_STATES_LENGTH} Int32, got ${length}`);
  }
}

export function invalidData(reason: string): Error {
  return new Error(`Invalid Gaddag data: ${reason}`);
}
