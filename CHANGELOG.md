# Changelog

## [Unreleased]

## [5.1.0] - 2027-01-02

### Added

- `BitmapGaddag` and `packGaddag`, a format made for move generators, moved here from Scrabble Solver. The letters of each state are 64 bits, so one bitwise AND finds the arcs that a move can follow, and it can be read in place from the memory of a WebAssembly instance. It takes about 1.5 times the memory of a `Gaddag` with real dictionaries, and up to 2.4 times with words that share little. The format is documented on the new `BITMAP_MAGIC`.

### Changed

- `gaddag.has` takes about 15 to 30% less time for words in the dictionary and 40 to 45% less for others, and `gaddag.hasPrefix` 60 to 65% less for 3 letters and 40% less for 5, on both Node.js and Bun. The first lookup of three letters or more builds a table of where the last three letters of a word lead. That takes less than a millisecond on a fast computer and `4 * (letters + 1) ** 3` bytes: 77 KiB for the 26 letters of English, and 1 MiB for the largest alphabet. `Gaddag.deserialize`, the constructor, and `gaddag.getArc` do not build it.
- `gaddag.getArc` does less work on every arc it scans, which makes up a smaller part of these gains. It answers the same on everything `Gaddag.validate` accepts. On bytes `validate` would reject, an arc label with a reserved bit now ends the scan, so the arcs behind it are not found.

## [5.0.0] - 2026-12-22

### Added

- `gaddag.serializeCompact` and `Gaddag.deserializeCompact`, a format for sending a dictionary over a network. Gzipped, it takes 0.21 MB instead of 2.54 MB for TWL06, and 0.69 MB instead of 13.69 MB for SJP.PL. `deserializeCompact` builds the automaton again, in somewhat less time than `fromArray` takes, because the bytes already hold the automaton of the words themselves. It checks the bytes in full and takes limits on the number of words, on their letters in total, and on the arcs it builds. The format is documented on the new `COMPACT_MAGIC`.

### Changed

- **Breaking:** `Gaddag.validate` rejects an unused sentinel at index 0 of the arc arrays that is not zero, so stray data there no longer passes. Everything `Gaddag.serialize` has written from `Gaddag.fromArray` still passes.
- **Breaking:** `Gaddag.validate` rejects a path that spells more than `MAX_WORD_LENGTH` letters. It capped the arcs of a path at `MAX_WORD_LENGTH` + 1 with or without a separator among them, so a 64-letter word passed. Everything `Gaddag.fromArray` builds still passes.
- **Breaking:** the type declarations need TypeScript 5.7 or later. `gaddag.serialize` returns a `Uint8Array<ArrayBuffer>` instead of a plain `Uint8Array`, so its output can go straight to `fetch`, `Response`, `Blob`, and `crypto.subtle`, whose types reject bytes that might be in a `SharedArrayBuffer`.
- `Gaddag.fromArray` is about 2.5 to 6 times faster on English, German, and Polish dictionaries. The larger ones gain the most. It reads all prefixes of the words backwards at once through the automaton of the words themselves, and so builds nearly every state just once, instead of inserting every split of every word. The automaton and the binary format are unchanged, and data serialized by earlier versions still loads, but the states are stored in another order: `Gaddag.serialize` returns other bytes than before for the same words, so checksums and ETags of them change.
- On Node.js, `gaddag.has` is about 10 to 25% faster and `gaddag.hasPrefix` about 40 to 60%. ES modules gain more than CommonJS.

### Removed

- **Breaking:** the exported build pipeline: `scanWords`, `encodeWords`, `generateItems`, `sortItems`, and `insertItems`, along with the `Alphabet`, `EncodedWords`, and `WordListScan` types. Use `Gaddag.fromArray`, which builds the same automaton faster.

### Fixed

- `Gaddag.deserialize` docs: `validate` is no longer said to rule out incorrect answers. It bounds traversals, but cannot check that the splits of a word agree.
- README: the dictionary-loading example normalizes the file to NFC. Its letter filter silently dropped words spelled with combining accents. The filter also accepts combining marks, because not every letter has a composed form, and it dropped many words in scripts such as Devanagari and Thai.
- `Gaddag.getArc`, and so `has` and `hasPrefix`, scan at most the 64 arcs a state can have. On bytes `validate` would reject, a state without a last arc made every step scan the rest of the array.
- `Gaddag.deserialize` copies an unaligned `Buffer` as fast as an unaligned `Uint8Array`. On Bun it took over 100 times longer: about 50 milliseconds for a 4 MB dictionary.
- The `Gaddag` constructor, and so `Gaddag.deserialize`, reads at most the 64 arcs a root can have. On bytes `validate` would reject, a root without a last arc made it read the rest of the array.
- Docs: a traversal of a validated automaton is said to go at most `MAX_WORD_LENGTH` + 1 arcs deep, not to recurse as many frames deep. One that also recurses into states without arcs takes a frame more.
- README: the list of what `Gaddag.deserialize` rejects names a root ref that marks a word end.
- Docs: `Gaddag.fromArray` is said to throw a `RangeError` past 2^30 arcs, and the README lists the limit.
- Docs: `Gaddag.fromArray` is said to throw a `RangeError` past roughly 270 to 750 million distinct states on Bun, depending on the words, and the README lists the limit.
- Docs: `Gaddag.serialize` is said to throw a `RangeError` past about 859 million arcs on Bun, and the README lists the limit.

### Security

- `Gaddag.fromArray` could be slowed down by a crafted word list: states were hashed with a fixed function, so words could be chosen to make them all collide, and 1.4 MB of them took half a minute to build. Each build now hashes under random keys of its own. The automaton built is unchanged.

## [4.0.0] - 2026-12-21

### Changed

- **Breaking:** the Bun engine requirement is `>=1.5`.
- **Breaking:** `Gaddag.validate` rejects more: a path that crosses the separator twice, a separator arc that leads straight to a word end, a path longer than `MAX_WORD_LENGTH` + 1 arcs, and a state that spells more than `MAX_WORDS` × `MAX_WORD_LENGTH` sequences. Everything `Gaddag.fromArray` builds still passes. It takes nearly twice as long as before, plus 5 bytes of scratch memory per arc.
- **Breaking:** `Gaddag.validate` rejects an arc label that sets a bit other than the letter and `LAST_ARC_FLAG`.
- **Breaking:** `generateItems` throws when `wordOffsets` could not have come from `encodeWords` — more than `MAX_WORDS` words, a word longer than `MAX_WORD_LENGTH` or of negative length, or a first offset other than 0 — instead of packing items that alias each other.
- **Breaking:** `sortItems` and `insertItems` throw a `RangeError` when `wordBytes` holds anything but letter indices 1..`MAX_LETTERS`, the only values `encodeWords` writes. `sortItems` looped forever on a larger one, and `insertItems` wrote it into the reserved bits of an arc label.

### Added

- README: the word-collecting example takes a `limit`, the work budget a traversal of bytes you did not write needs.
- README: the type declarations need TypeScript 5.0 or later.

### Fixed

- `Gaddag.validate` rejects a root ref that is not a 32-bit integer. The constructor could pass one such as `NaN`, `0.5`, or `2 ** 32`, which read as arc index 0 and passed `validate`, after which an empty dictionary answered `hasPrefix('')` with `true`.
- README: a validated automaton is no longer said to answer lookups consistently. `validate` cannot check that the splits of a word agree, so `has('ab')` can be `true` while `hasPrefix('a')` is `false`.
- README: `Gaddag.deserialize` is no longer said to read at most two arc labels and walk nothing else. The constructor it calls also reads the root's arcs into a lookup table.
- `Gaddag.validate` bounds traversals, as the 3.0.0 docs claimed it did. It only ruled out cycles, so bytes it accepted could still overflow the stack of a recursive traversal, or spell exponentially many words in a few hundred bytes. A traversal of a validated automaton now recurses at most `MAX_WORD_LENGTH` + 1 frames deep and meets at most as many sequences as the largest word list.
- Tests cover the builder's arc limit and the radix-sort stack growth, which went untested while Bun 1.4.0 over-reported line coverage. CI runs on Bun 1.5.0.

## [3.0.0] - 2026-10-02

### Changed

- **Breaking:** the `Gaddag` constructor derives its letter table from `charCodes` and no longer accepts one — a caller-provided table could disagree with the alphabet without `validate` noticing.
- **Breaking:** `Alphabet.letterByCharCode` is a `Uint8Array` instead of an `Int32Array`, and its length ends at the alphabet's largest code unit — a read past it yields `undefined`, so compare against the length first.
- **Breaking:** `encodeWords` throws when the words differ from the scanned list in letters or in size, instead of encoding garbage.
- **Breaking:** the Bun engine requirement is `>=1.4`.
- `Gaddag.fromArray`, `scanWords`, and `encodeWords` accept `readonly string[]`.
- `Gaddag.deserialize` errors name the failed check — "Invalid Gaddag data: unexpected magic number" instead of a bare "Invalid Gaddag data".
- The alphabet limit error counts UTF-16 code units, not characters.

### Added

- `Gaddag.validate`, a one-pass proof that the arcs form a well-formed automaton: every letter is in the alphabet, the arcs of each state ascend by letter, every arc leads somewhere, the root has no separator arc, and every target points at the start of an earlier state, which rules out cycles.
- README: benchmark tables next to the charts, with the date, runtime, and CPU behind the numbers; `validate` and unaligned `Gaddag.deserialize` are benchmarked alongside `serialize`.
- `SECURITY.md`.

### Fixed

- The README's word-collecting example skips a separator arc met after the separator, which validated foreign bytes may hold.

## [2.0.0] - 2026-08-06

### Changed

- **Breaking:** the `Gaddag` constructor takes a `GaddagArcs` object — `new Gaddag({ arcLabels, arcTargets, rootRef }, charCodes)` — instead of four positional arguments.
- **Breaking:** `Gaddag.arcsCount` excludes the unused sentinel at index 0 of the backing arrays, so it reports one less than in 1.0.0.
- **Breaking:** `Alphabet.letterByCharCode` is an `Int32Array` indexed by UTF-16 code unit (0 when absent) instead of a `Map<number, number>`.
- **Breaking:** `EncodedWords` carries only `wordBytes` and `wordOffsets` — `itemsCount` and `wordsCount` moved to the new `WordListScan`.
- **Breaking:** limit violations throw `RangeError` instead of `Error`, and `MAX_WORDS` counts kept words (after skipping empty and overlong entries) with an inclusive 2^25 bound — 1.0.0 rejected input arrays of 2^25 entries or more.
- **Breaking:** `Gaddag.deserialize` requires the exact serialized byte length and rejects malformed alphabets and root refs (see Fixed and Security). The binary format is unchanged — data serialized by 1.0.0 still loads.
- `Gaddag.fromArray` is substantially faster: single-pass word scan over a per-code-unit flag table, direct-index letter lookup instead of a `Map`, an in-place American flag radix scatter (4x less scratch memory), borrowed sequence buffers, and cached state-registry hashes.
- `Gaddag.getArc` answers root-state lookups from a per-letter table, about 2x faster.

### Added

- The build pipeline behind `Gaddag.fromArray` is exported: `scanWords`, `encodeWords`, `generateItems`, `sortItems`, and `insertItems`, along with the `WordListScan` and `GaddagArcs` types.
- `insertItems` throws when sequences arrive out of order instead of silently corrupting frozen states.
- The builder throws a `RangeError` past 2^30 arcs instead of silently overflowing state refs.
- `sideEffects: false`, so bundlers can tree-shake unused exports.
- `./package.json` in the package `exports`.
- `CHANGELOG.md` ships in the npm tarball.
- README: a "Garbage in, garbage out" section on the `Gaddag.deserialize` trust model, a Unicode normalization caveat, and the full binary format documented on `MAGIC`.

### Fixed

- TypeScript CJS consumers under `node16`/`nodenext` resolved ESM declarations ("Masquerading as ESM") — `exports` now nests per-condition `types`, and the top-level `types` points at the CJS declarations.
- `Gaddag.getLetter` returned `undefined` for non-integer input; it now returns -1 as documented.
- Crafted bytes with the word-end bit set on the root ref made an empty dictionary answer `hasPrefix('')` with `true` — `Gaddag.deserialize` now rejects them, along with root refs pointing into the middle of a state.
- README links and benchmark charts now resolve on npmjs.com via absolute GitHub URLs.

### Security

- `Gaddag.deserialize` could be forced into a multi-hundred-MB allocation by a crafted 25-byte input — char codes must now be strictly ascending UTF-16 code units.

## [1.0.0] - 2026-08-04

Initial release.

[Unreleased]: https://github.com/kamilmielnik/gaddag/compare/5.1.0...HEAD
[5.1.0]: https://github.com/kamilmielnik/gaddag/compare/5.0.0...5.1.0
[5.0.0]: https://github.com/kamilmielnik/gaddag/compare/4.0.0...5.0.0
[4.0.0]: https://github.com/kamilmielnik/gaddag/compare/3.0.0...4.0.0
[3.0.0]: https://github.com/kamilmielnik/gaddag/compare/2.0.0...3.0.0
[2.0.0]: https://github.com/kamilmielnik/gaddag/compare/1.0.0...2.0.0
[1.0.0]: https://github.com/kamilmielnik/gaddag/releases/tag/1.0.0
