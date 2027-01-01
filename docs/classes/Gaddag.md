# Class: Gaddag

A GADDAG (Gordon, 1994) stored as flat typed arrays for speed and compact serialization.

For every word `w` and every split `1 <= s <= |w|` the automaton accepts
`reverse(w[0..s)) + ◇ + w[s..)` (the separator is omitted when `s === |w|`).

States are identified by "refs": `ref = (firstArcIndex << 1) | isWordEnd`.
A `firstArcIndex` of 0 means the state has no outgoing arcs; ref 0 means "no such state".
Arcs of a state are contiguous and sorted by letter; the last one is marked with
[LAST\_ARC\_FLAG](../variables/LAST_ARC_FLAG.md) in its label. An arc label stores the letter index
(1..63, 0 = separator) in its low 6 bits.

The first [Gaddag.has](#has) or [Gaddag.hasPrefix](#hasprefix) with three letters or
more builds a table that takes the later ones through their last three letters
at once. Building it takes less than a millisecond on a fast computer. The table
takes `4 * (letters + 1) ** 3` bytes: 77 KiB for the 26 letters of English, and
1 MiB for the largest alphabet.

## Constructors

### Constructor

> **new Gaddag**(`arcs`, `charCodes`): `Gaddag`

Wraps pre-built arcs without any validation — prefer [Gaddag.fromArray](#fromarray)
and [Gaddag.deserialize](#deserialize). Lookups on invalid arcs terminate but
return incorrect results.

#### Parameters

##### arcs

[`GaddagArcs`](../interfaces/GaddagArcs.md)

##### charCodes

`Int32Array`

#### Returns

`Gaddag`

## Properties

### arcLabels

> `readonly` **arcLabels**: `Uint8Array`

Arc labels: letter index | LAST_ARC_FLAG. Index 0 is an unused sentinel.

***

### arcTargets

> `readonly` **arcTargets**: `Int32Array`

Arc targets: encoded state refs, parallel to `arcLabels`.

***

### charCodes

> `readonly` **charCodes**: `Int32Array`

UTF-16 code unit of each letter index (position 0 holds the code unit of letter 1).

***

### rootRef

> `readonly` **rootRef**: `number`

Ref of the root state.

## Accessors

### arcsCount

#### Get Signature

> **get** **arcsCount**(): `number`

Number of arcs in the automaton — the backing arrays additionally hold an unused sentinel at index 0.

##### Returns

`number`

## Methods

### getArc()

> **getArc**(`ref`, `letter`): `number`

Follows the arc labeled with `letter` from the state `ref` points at.
Returns the target ref, or 0 when there is no such arc.

The root — the hottest state in move generation — is answered from a
per-letter table. Any other state's arcs are sorted by letter, so the scan
stops as soon as it passes the wanted letter. The scan also stops after as
many arcs as a state can have, so that corrupted data cannot make it crawl
through the whole array.

#### Parameters

##### ref

`number`

##### letter

`number`

#### Returns

`number`

***

### getLetter()

> **getLetter**(`charCode`): `number`

Maps a UTF-16 code unit to its letter index, or -1 when `charCode` is not an integer or not in
the alphabet — -1 rather than 0, because 0 is the separator, a valid [getArc](#getarc) input.

#### Parameters

##### charCode

`number`

#### Returns

`number`

***

### has()

> **has**(`word`): `boolean`

Returns whether `word` is in the dictionary. The empty string never is.

#### Parameters

##### word

`string`

#### Returns

`boolean`

***

### hasPrefix()

> **hasPrefix**(`prefix`): `boolean`

Returns whether any word in the dictionary starts with `prefix`.
The empty prefix matches exactly when the root state has any arcs — for an
automaton built from a word list, when the dictionary is non-empty.

#### Parameters

##### prefix

`string`

#### Returns

`boolean`

***

### serialize()

> **serialize**(): `Uint8Array`\<`ArrayBuffer`\>

Serializes the automaton into the compact binary format read by
[Gaddag.deserialize](#deserialize). The returned bytes are freshly allocated
and 4-byte aligned.

Multi-byte fields use the platform's native byte order — little-endian on
all mainstream JavaScript engines. [Gaddag.deserialize](#deserialize) rejects
opposite-endian data through its magic-number check.

Throws a `RangeError` on Bun past about 859 million arcs, whose bytes would
exceed the 4 GiB it can allocate.

#### Returns

`Uint8Array`\<`ArrayBuffer`\>

***

### serializeCompact()

> **serializeCompact**(): `Uint8Array`\<`ArrayBuffer`\>

Serializes the dictionary into the smallest format there is here, for sending
it over a network. Compressing it is up to the caller: gzipped, real
dictionaries take 5 to 13% of what gzipped [Gaddag.serialize](#serialize) output does.
[Gaddag.deserializeCompact](#deserializecompact) reads it, but has to build the automaton
again, while [Gaddag.deserialize](#deserialize) is instant.

The same words give the same bytes, on every platform. Expects an automaton
from [Gaddag.fromArray](#fromarray) or [Gaddag.deserializeCompact](#deserializecompact), or one
read back from its [Gaddag.serialize](#serialize) output. Passing
[Gaddag.validate](#validate) is not enough: it does not check that the splits of a
word agree, and this reads only the splits after the first letter, so a word
without one would be left out. It also accepts more words than
[MAX\_WORDS](../variables/MAX_WORDS.md), which [Gaddag.deserializeCompact](#deserializecompact) rejects.

#### Returns

`Uint8Array`\<`ArrayBuffer`\>

***

### validate()

> **validate**(): `void`

Checks in one pass over the arcs that they describe a well-formed automaton
within the limits of [Gaddag.fromArray](#fromarray): the unused sentinel at index 0
is zero, no label sets a reserved bit, every letter is in the alphabet, the
arcs of each state ascend by letter, every arc leads somewhere, every target
points at the start of a state that lies before the state owning the arc —
which rules out cycles — no separator arc leads straight to a word end, no
path crosses the separator twice or spells more than
[MAX\_WORD\_LENGTH](../variables/MAX_WORD_LENGTH.md) letters, and no state spells more than
[MAX\_WORDS](../variables/MAX_WORDS.md) × [MAX\_WORD\_LENGTH](../variables/MAX_WORD_LENGTH.md) sequences, the most a word list
can. The alphabet and the root ref are checked the way
[Gaddag.deserialize](#deserialize) checks them, and the root may not have a
separator arc. Throws an `Error` naming the first violation. Costs about
10 milliseconds and 5 MB of scratch memory per million arcs.

A traversal of a validated automaton terminates and goes at most
[MAX\_WORD\_LENGTH](../variables/MAX_WORD_LENGTH.md) + 1 arcs deep. One that visits every path can
still meet as many sequences as the largest dictionary `fromArray`
accepts — about 2.1 billion, spelled by a few hundred bytes — so on bytes
you did not write, give it a work budget.

#### Returns

`void`

***

### deserialize()

> `static` **deserialize**(`bytes`): `Gaddag`

Creates a Gaddag by deserializing the output of [Gaddag.serialize](#serialize).

Zero-copy: when `bytes` is 4-byte aligned, the returned Gaddag reads from the
given buffer directly — do not mutate it afterwards.

Throws an `Error` naming the failed check when the magic number, byte
length, alphabet, root ref, or final arc is malformed. The arcs themselves
are trusted — garbage in, garbage out: on bytes not produced by
[Gaddag.serialize](#serialize), this class's lookups terminate but may answer
incorrectly, and a traversal you write on top can loop forever on a cycle,
overflow the stack on a deep chain, or run practically forever on a small
automaton that spells exponentially many words. Call [Gaddag.validate](#validate)
on data you did not serialize yourself — it bounds every traversal, but does
not check that lookups agree with each other.

#### Parameters

##### bytes

`Uint8Array`

#### Returns

`Gaddag`

***

### deserializeCompact()

> `static` **deserializeCompact**(`bytes`, `maxWords?`, `maxLetters?`, `maxArcs?`): `Gaddag`

Creates a Gaddag from the output of [Gaddag.serializeCompact](#serializecompact),
by building it again. This takes somewhat less time than
[Gaddag.fromArray](#fromarray) — still about a second for the largest dictionaries,
and more on a slow device — so keep the result, or its
[Gaddag.serialize](#serialize) output, rather than call this often.

Checks the bytes in full: throws an `Error` naming the failed check when they
are malformed, and otherwise returns a Gaddag that passes
[Gaddag.validate](#validate). A few hundred bytes can spell billions of words, so
it also throws when there are more than `maxWords` of them, or when they have
more than `maxLetters` letters in total, before it starts to build. While it
builds, it throws a `RangeError` once there are more than `maxArcs` arcs, as
[Gaddag.arcsCount](#arcscount) counts them. Lower all three limits on bytes you did
not write: the letters bound the time it takes, and the arcs the memory. Large
dictionaries have fewer arcs than letters, but crafted words can take about 30
arcs per letter.

#### Parameters

##### bytes

`Uint8Array`

##### maxWords?

`number` = `MAX_WORDS`

##### maxLetters?

`number` = `Infinity`

##### maxArcs?

`number` = `Infinity`

#### Returns

`Gaddag`

***

### fromArray()

> `static` **fromArray**(`words`): `Gaddag`

Builds a minimal GADDAG from a word list (any order, duplicates allowed).
Empty words and words longer than [MAX\_WORD\_LENGTH](../variables/MAX_WORD_LENGTH.md) are skipped.
Throws a `TypeError` on a non-string entry and a `RangeError` past
[MAX\_LETTERS](../variables/MAX_LETTERS.md) distinct UTF-16 code units, [MAX\_WORDS](../variables/MAX_WORDS.md) kept words,
or 2^30 arcs, the unused sentinel included. On Bun, which allocates no typed
array past 4 GiB, distinct states are limited too, to roughly 270 to 750
million of them, depending on the words.

Builds the minimal automaton of the words themselves first, and then reads
all their prefixes backwards at once through it, which visits hardly more
states than the result has.

#### Parameters

##### words

readonly `string`[]

#### Returns

`Gaddag`
