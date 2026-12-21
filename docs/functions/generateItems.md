# Function: generateItems()

> **generateItems**(`wordOffsets`): `Int32Array`

Enumerates every `(word, split)` pair as a packed integer — one per GADDAG
sequence. Throws when `wordOffsets` could not have come from
[encodeWords](encodeWords.md): a word index or split position too large for its bits
would silently alias another item. Also throws a `RangeError` on Bun past 2^30
letters, because it allocates no typed array past 4 GiB.

## Parameters

### wordOffsets

`Int32Array`

## Returns

`Int32Array`
