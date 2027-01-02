import { type Gaddag } from '../src/index.ts';

export interface Chart {
  /** Name of the README comments that the chart goes between. */
  marker: string;
  file: string;
  title: string;
  operations: string[];
}

export interface DictionarySource {
  flag: string;
  lang: string;
  name: string;
  nameUrl: string;
  sourceUrl: string;
  local: string;
}

export interface Dictionary extends DictionarySource {
  words: string[];
  gaddag: Gaddag;
  /** Output of `serialize`. */
  serialized: Uint8Array;
  /** Output of `serializeCompact`. */
  compact: Uint8Array;
  /** Output of `packGaddag`. */
  packed: Uint8Array;
}
