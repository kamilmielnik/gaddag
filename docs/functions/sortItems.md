# Function: sortItems()

> **sortItems**(`items`, `wordBytes`, `wordOffsets`): `void`

Orders the sequences with an in-place MSD radix sort. Expects the `items`
[generateItems](generateItems.md) made from the same `wordOffsets`. Throws when
`wordOffsets` could not have come from [encodeWords](encodeWords.md), and a `RangeError`
when an item points outside the words of `wordOffsets`, or when `wordBytes`
ends before the last word does or holds anything but letter indices
1..[MAX\_LETTERS](../variables/MAX_LETTERS.md) — a larger one has no radix bucket, and the scatter
would never finish.

## Parameters

### items

`Int32Array`

### wordBytes

`Uint8Array`

### wordOffsets

`Int32Array`

## Returns

`void`
