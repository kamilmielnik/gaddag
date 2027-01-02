# Function: packGaddag()

> **packGaddag**(`gaddag`): `Uint8Array`\<`ArrayBuffer`\>

Turns a [Gaddag](../classes/Gaddag.md) into the format that `BitmapGaddag` reads, documented
on [BITMAP\_MAGIC](../variables/BITMAP_MAGIC.md). It takes up to about 0.2 s for the largest dictionaries,
and several times longer on slow phones, so keep the result. The returned bytes are
freshly allocated and 4-byte aligned.

Throws a `RangeError` when the states take more than 2^31 - 1 Int32, which takes over
715 million arcs, or on Bun when the bytes would exceed the 4 GiB it can allocate, which
takes over 357 million.

Expects a well-formed automaton: on bytes you did not serialize yourself, call
[Gaddag.validate](../classes/Gaddag.md#validate) first.

## Parameters

### gaddag

[`Gaddag`](../classes/Gaddag.md)

## Returns

`Uint8Array`\<`ArrayBuffer`\>
