# Class: BitmapGaddag

A GADDAG in a format made for move generators, also those in WebAssembly. Finding
the arcs that a move can follow takes one bitwise AND with the letters of a state,
while in a [Gaddag](Gaddag.md) it takes looking at every arc. In exchange, it takes about
1.5 times the memory with real dictionaries, and up to 2.4 times with words that share
little. [BITMAP\_MAGIC](../variables/BITMAP_MAGIC.md) documents the format.

As in [Gaddag](Gaddag.md), letter 0 is the separator, `ref & 1` tells whether the path
spells a complete word, and ref 0 means "no such state". Other than that, refs are
different: `ref = (index of the state in states << 1) | isWordEnd`.

## Constructors

### Constructor

> **new BitmapGaddag**(`bytes`): `BitmapGaddag`

Reads the output of `packGaddag` in place, without copying it, so `bytes`
can be a view of the memory of a WebAssembly instance, and `states.byteOffset`
is then the address of the states there. Do not mutate the bytes afterwards.
Growing that memory detaches them, so grow it first.

Throws a `RangeError` when `bytes` is not 4-byte aligned, and an `Error` when the
magic number or the byte length is wrong. Everything else is trusted.

#### Parameters

##### bytes

`Uint8Array`

#### Returns

`BitmapGaddag`

## Properties

### rootRef

> `readonly` **rootRef**: `number`

Ref of the root state.

***

### states

> `readonly` **states**: `Int32Array`

Letters and targets of the arcs of each state. Index 0 is unused.

## Methods

### getArc()

> **getArc**(`ref`, `letter`): `number`

Follows the arc labeled with `letter` from the state `ref` points at.
Returns the target ref, or 0 when there is no such arc.

Unlike in [Gaddag.getArc](Gaddag.md#getarc), `letter` has to be in 0..63: this does not
check it, and -1 from [BitmapGaddag.getLetter](#getletter) reads as another letter.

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

Maps a UTF-16 code unit to its letter index, or -1 when it is not in the alphabet, like [Gaddag.getLetter](Gaddag.md#getletter).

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

### toGaddag()

> **toGaddag**(): [`Gaddag`](Gaddag.md)

Creates a [Gaddag](Gaddag.md) of the same words, for code that reads arcs. It takes a
moment with large dictionaries. States stay in the order of this dictionary,
which every lookup supports, but not [Gaddag.validate](Gaddag.md#validate) or
[Gaddag.serializeCompact](Gaddag.md#serializecompact).

#### Returns

[`Gaddag`](Gaddag.md)
